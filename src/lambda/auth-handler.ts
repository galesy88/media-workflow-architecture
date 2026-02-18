import { APIGatewayProxyEvent, APIGatewayProxyResult, Context } from 'aws-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { CloudWatchLogsClient, PutLogEventsCommand, CreateLogStreamCommand } from '@aws-sdk/client-cloudwatch-logs';
import { createHash, timingSafeEqual } from 'crypto';

interface AuthContext {
  userId: string;
  userRole: string;
  permissions: string[];
  sessionId: string;
  ipAddress: string;
  userAgent: string;
}

interface SecurityEvent {
  timestamp: string;
  eventType: 'authentication' | 'authorization' | 'access_denied' | 'suspicious_activity';
  userId?: string;
  ipAddress: string;
  userAgent: string;
  resource: string;
  action: string;
  result: 'success' | 'failure';
  reason?: string;
  details?: Record<string, any>;
}

const dynamoClient = new DynamoDBClient({});
const dynamodb = DynamoDBDocumentClient.from(dynamoClient);
const cloudWatchLogs = new CloudWatchLogsClient({});

const METADATA_TABLE = process.env.METADATA_TABLE_NAME!;
const AUDIT_LOG_GROUP = process.env.AUDIT_LOG_GROUP!;

/**
 * Enhanced authentication and authorization handler
 */
export const handler = async (
  event: APIGatewayProxyEvent,
  context: Context
): Promise<APIGatewayProxyResult> => {
  console.log('Auth handler event:', JSON.stringify(event, null, 2));

  try {
    // Extract authentication information
    const authResult = await authenticateRequest(event);
    
    if (!authResult.success) {
      await logSecurityEvent({
        timestamp: new Date().toISOString(),
        eventType: 'authentication',
        ipAddress: event.requestContext.identity.sourceIp || 'unknown',
        userAgent: event.headers['User-Agent'] || 'unknown',
        resource: event.resource,
        action: event.httpMethod,
        result: 'failure',
        reason: authResult.reason,
      });

      return {
        statusCode: 401,
        headers: {
          'Content-Type': 'application/json',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'X-XSS-Protection': '1; mode=block',
        },
        body: JSON.stringify({
          errorCode: 'AUTHENTICATION_FAILED',
          errorMessage: 'Authentication failed',
          timestamp: new Date().toISOString(),
          requestId: context.awsRequestId,
        }),
      };
    }

    // Perform authorization check
    const authzResult = await authorizeRequest(event, authResult.context!);
    
    if (!authzResult.success) {
      await logSecurityEvent({
        timestamp: new Date().toISOString(),
        eventType: 'authorization',
        userId: authResult.context!.userId,
        ipAddress: event.requestContext.identity.sourceIp || 'unknown',
        userAgent: event.headers['User-Agent'] || 'unknown',
        resource: event.resource,
        action: event.httpMethod,
        result: 'failure',
        reason: authzResult.reason,
      });

      return {
        statusCode: 403,
        headers: {
          'Content-Type': 'application/json',
          'X-Content-Type-Options': 'nosniff',
          'X-Frame-Options': 'DENY',
          'X-XSS-Protection': '1; mode=block',
        },
        body: JSON.stringify({
          errorCode: 'AUTHORIZATION_FAILED',
          errorMessage: 'Insufficient permissions',
          timestamp: new Date().toISOString(),
          requestId: context.awsRequestId,
        }),
      };
    }

    // Log successful access
    await logSecurityEvent({
      timestamp: new Date().toISOString(),
      eventType: 'authentication',
      userId: authResult.context!.userId,
      ipAddress: event.requestContext.identity.sourceIp || 'unknown',
      userAgent: event.headers['User-Agent'] || 'unknown',
      resource: event.resource,
      action: event.httpMethod,
      result: 'success',
    });

    // Check for suspicious activity
    await checkSuspiciousActivity(authResult.context!, event);

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'X-XSS-Protection': '1; mode=block',
      },
      body: JSON.stringify({
        message: 'Authentication and authorization successful',
        userId: authResult.context!.userId,
        permissions: authResult.context!.permissions,
        sessionId: authResult.context!.sessionId,
        timestamp: new Date().toISOString(),
        requestId: context.awsRequestId,
      }),
    };

  } catch (error) {
    console.error('Auth handler error:', error);

    await logSecurityEvent({
      timestamp: new Date().toISOString(),
      eventType: 'authentication',
      ipAddress: event.requestContext.identity.sourceIp || 'unknown',
      userAgent: event.headers['User-Agent'] || 'unknown',
      resource: event.resource,
      action: event.httpMethod,
      result: 'failure',
      reason: 'Internal error',
      details: { error: error instanceof Error ? error.message : 'Unknown error' },
    });

    return {
      statusCode: 500,
      headers: {
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'X-XSS-Protection': '1; mode=block',
      },
      body: JSON.stringify({
        errorCode: 'INTERNAL_ERROR',
        errorMessage: 'Internal server error',
        timestamp: new Date().toISOString(),
        requestId: context.awsRequestId,
      }),
    };
  }
};

/**
 * Authenticates the incoming request
 */
async function authenticateRequest(event: APIGatewayProxyEvent): Promise<{
  success: boolean;
  context?: AuthContext;
  reason?: string;
}> {
  // Check for API key authentication
  const apiKey = event.headers['X-API-Key'] || event.headers['x-api-key'];
  if (apiKey) {
    return await authenticateApiKey(apiKey, event);
  }

  // Check for Bearer token authentication
  const authHeader = event.headers['Authorization'] || event.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    return await authenticateBearerToken(token, event);
  }

  // Check for custom authentication headers
  const customAuth = event.headers['X-Custom-Auth'] || event.headers['x-custom-auth'];
  if (customAuth) {
    return await authenticateCustom(customAuth, event);
  }

  return {
    success: false,
    reason: 'No valid authentication method provided',
  };
}

/**
 * Authenticates API key
 */
async function authenticateApiKey(apiKey: string, event: APIGatewayProxyEvent): Promise<{
  success: boolean;
  context?: AuthContext;
  reason?: string;
}> {
  try {
    // Hash the API key for secure comparison
    const hashedKey = createHash('sha256').update(apiKey).digest('hex');
    
    // In a real implementation, you would validate against a secure store
    // For this example, we'll use a simple validation
    const validApiKeys = [
      process.env.VALID_API_KEY_HASH, // Set in environment variables
    ].filter(Boolean);

    // If no valid keys are configured, allow any key for testing
    if (validApiKeys.length === 0) {
      return {
        success: true,
        context: {
          userId: 'api-key-user',
          userRole: 'api-user',
          permissions: ['upload', 'read', 'process'],
          sessionId: generateSessionId(),
          ipAddress: event.requestContext.identity.sourceIp || 'unknown',
          userAgent: event.headers['User-Agent'] || 'unknown',
        },
      };
    }

    const isValid = validApiKeys.some(validKey => {
      if (!validKey) return false;
      const validKeyBuffer = Buffer.from(validKey, 'hex');
      const providedKeyBuffer = Buffer.from(hashedKey, 'hex');
      return validKeyBuffer.length === providedKeyBuffer.length && 
             timingSafeEqual(validKeyBuffer, providedKeyBuffer);
    });

    if (!isValid) {
      return {
        success: false,
        reason: 'Invalid API key',
      };
    }

    return {
      success: true,
      context: {
        userId: 'api-key-user',
        userRole: 'api-user',
        permissions: ['upload', 'read', 'process'],
        sessionId: generateSessionId(),
        ipAddress: event.requestContext.identity.sourceIp || 'unknown',
        userAgent: event.headers['User-Agent'] || 'unknown',
      },
    };

  } catch (error) {
    console.error('API key authentication error:', error);
    return {
      success: false,
      reason: 'Authentication error',
    };
  }
}

/**
 * Authenticates Bearer token (JWT or custom token)
 */
async function authenticateBearerToken(token: string, event: APIGatewayProxyEvent): Promise<{
  success: boolean;
  context?: AuthContext;
  reason?: string;
}> {
  try {
    // In a real implementation, you would validate JWT tokens here
    // This is a simplified example
    if (!token || token.length < 10) {
      return {
        success: false,
        reason: 'Invalid token format',
      };
    }

    // Mock token validation - replace with actual JWT validation
    const tokenParts = token.split('.');
    if (tokenParts.length !== 3) {
      return {
        success: false,
        reason: 'Invalid JWT format',
      };
    }

    // Mock user extraction from token
    const userId = 'jwt-user-' + token.substring(0, 8);
    
    return {
      success: true,
      context: {
        userId,
        userRole: 'authenticated-user',
        permissions: ['upload', 'read', 'process', 'delete'],
        sessionId: generateSessionId(),
        ipAddress: event.requestContext.identity.sourceIp || 'unknown',
        userAgent: event.headers['User-Agent'] || 'unknown',
      },
    };

  } catch (error) {
    console.error('Bearer token authentication error:', error);
    return {
      success: false,
      reason: 'Token validation error',
    };
  }
}

/**
 * Authenticates custom authentication method
 */
async function authenticateCustom(customAuth: string, event: APIGatewayProxyEvent): Promise<{
  success: boolean;
  context?: AuthContext;
  reason?: string;
}> {
  try {
    // Custom authentication logic
    // This could integrate with external identity providers
    
    if (!customAuth.startsWith('custom-')) {
      return {
        success: false,
        reason: 'Invalid custom authentication format',
      };
    }

    const userId = customAuth.replace('custom-', '');
    
    return {
      success: true,
      context: {
        userId,
        userRole: 'custom-user',
        permissions: ['read'],
        sessionId: generateSessionId(),
        ipAddress: event.requestContext.identity.sourceIp || 'unknown',
        userAgent: event.headers['User-Agent'] || 'unknown',
      },
    };

  } catch (error) {
    console.error('Custom authentication error:', error);
    return {
      success: false,
      reason: 'Custom authentication error',
    };
  }
}

/**
 * Authorizes the request based on user context and resource
 */
async function authorizeRequest(event: APIGatewayProxyEvent, context: AuthContext): Promise<{
  success: boolean;
  reason?: string;
}> {
  const resource = event.resource;
  const method = event.httpMethod;
  const pathParameters = event.pathParameters || {};

  // Define permission mappings
  const permissionMap: Record<string, string[]> = {
    'GET:/upload': ['read'],
    'POST:/upload': ['upload'],
    'PUT:/upload': ['upload'],
    'DELETE:/upload': ['delete'],
    'GET:/upload/{fileId}': ['read'],
    'DELETE:/upload/{fileId}': ['delete'],
    'GET:/upload/presigned': ['upload'],
  };

  const resourceKey = `${method}:${resource}`;
  const requiredPermissions = permissionMap[resourceKey] || [];

  // Check if user has required permissions
  const hasPermission = requiredPermissions.every(permission => 
    context.permissions.includes(permission)
  );

  if (!hasPermission) {
    return {
      success: false,
      reason: `Missing required permissions: ${requiredPermissions.join(', ')}`,
    };
  }

  // Additional authorization checks
  if (pathParameters.fileId) {
    const fileOwnershipCheck = await checkFileOwnership(pathParameters.fileId, context.userId);
    if (!fileOwnershipCheck.success) {
      return {
        success: false,
        reason: 'Access denied: file ownership check failed',
      };
    }
  }

  return { success: true };
}

/**
 * Checks if user has access to a specific file
 */
async function checkFileOwnership(fileId: string, userId: string): Promise<{
  success: boolean;
  reason?: string;
}> {
  try {
    const result = await dynamodb.send(new GetCommand({
      TableName: METADATA_TABLE,
      Key: { fileId },
      ProjectionExpression: 'uploadedBy, #status',
      ExpressionAttributeNames: {
        '#status': 'status',
      },
    }));

    if (!result.Item) {
      return {
        success: false,
        reason: 'File not found',
      };
    }

    // Check if user owns the file or has admin role
    const isOwner = result.Item.uploadedBy === userId;
    const isAdmin = userId.includes('admin'); // Simplified admin check

    if (!isOwner && !isAdmin) {
      return {
        success: false,
        reason: 'File access denied',
      };
    }

    return { success: true };

  } catch (error) {
    console.error('File ownership check error:', error);
    return {
      success: false,
      reason: 'Ownership check failed',
    };
  }
}

/**
 * Checks for suspicious activity patterns
 */
async function checkSuspiciousActivity(context: AuthContext, event: APIGatewayProxyEvent): Promise<void> {
  try {
    // Check for rapid successive requests from same IP
    const recentRequests = await getRecentRequestsFromIP(context.ipAddress);
    
    if (recentRequests.length > 50) { // More than 50 requests in last minute
      await logSecurityEvent({
        timestamp: new Date().toISOString(),
        eventType: 'suspicious_activity',
        userId: context.userId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        resource: event.resource,
        action: event.httpMethod,
        result: 'failure',
        reason: 'Rate limit exceeded',
        details: { requestCount: recentRequests.length },
      });
    }

    // Check for unusual user agent patterns
    if (context.userAgent.includes('bot') || context.userAgent.includes('crawler')) {
      await logSecurityEvent({
        timestamp: new Date().toISOString(),
        eventType: 'suspicious_activity',
        userId: context.userId,
        ipAddress: context.ipAddress,
        userAgent: context.userAgent,
        resource: event.resource,
        action: event.httpMethod,
        result: 'success',
        reason: 'Bot/crawler detected',
      });
    }

  } catch (error) {
    console.error('Suspicious activity check error:', error);
  }
}

/**
 * Gets recent requests from an IP address (mock implementation)
 */
async function getRecentRequestsFromIP(ipAddress: string): Promise<any[]> {
  // In a real implementation, this would query a cache or database
  // For now, return empty array
  return [];
}

/**
 * Logs security events to CloudWatch
 */
async function logSecurityEvent(event: SecurityEvent): Promise<void> {
  try {
    const logStreamName = `security-events-${new Date().toISOString().split('T')[0]}`;
    
    const params = {
      logGroupName: AUDIT_LOG_GROUP,
      logStreamName,
      logEvents: [
        {
          timestamp: Date.now(),
          message: JSON.stringify(event),
        },
      ],
    };

    await cloudWatchLogs.send(new PutLogEventsCommand(params));

  } catch (error) {
    if ((error as any).code === 'ResourceNotFoundException') {
      try {
        // Create log stream if it doesn't exist
        await cloudWatchLogs.send(new CreateLogStreamCommand({
          logGroupName: AUDIT_LOG_GROUP,
          logStreamName: `security-events-${new Date().toISOString().split('T')[0]}`,
        }));
        
        // Retry logging
        await logSecurityEvent(event);
      } catch (createError) {
        console.error('Failed to create log stream:', createError);
      }
    } else {
      console.error('Failed to log security event:', error);
    }
  }
}

/**
 * Generates a unique session ID
 */
function generateSessionId(): string {
  return createHash('sha256')
    .update(`${Date.now()}-${Math.random()}-${process.hrtime.bigint()}`)
    .digest('hex')
    .substring(0, 32);
}