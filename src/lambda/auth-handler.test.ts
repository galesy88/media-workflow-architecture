import { describe, it, expect, beforeEach, vi } from 'vitest';
import { handler } from './auth-handler';
import { APIGatewayProxyEvent, Context } from 'aws-lambda';

// Mock AWS SDK
vi.mock('aws-sdk', () => ({
  DynamoDB: {
    DocumentClient: vi.fn(() => ({
      get: vi.fn().mockReturnValue({
        promise: vi.fn().mockResolvedValue({ Item: null }),
      }),
      put: vi.fn().mockReturnValue({
        promise: vi.fn().mockResolvedValue({}),
      }),
      update: vi.fn().mockReturnValue({
        promise: vi.fn().mockResolvedValue({}),
      }),
      query: vi.fn().mockReturnValue({
        promise: vi.fn().mockResolvedValue({ Items: [] }),
      }),
    })),
  },
  CloudWatchLogs: vi.fn(() => ({
    putLogEvents: vi.fn().mockReturnValue({
      promise: vi.fn().mockResolvedValue({}),
    }),
    createLogStream: vi.fn().mockReturnValue({
      promise: vi.fn().mockResolvedValue({}),
    }),
  })),
}));

describe('Auth Handler', () => {
  let mockEvent: APIGatewayProxyEvent;
  let mockContext: Context;

  beforeEach(() => {
    vi.clearAllMocks();
    
    mockEvent = {
      resource: '/upload',
      path: '/upload',
      httpMethod: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'test-agent',
      },
      multiValueHeaders: {},
      queryStringParameters: null,
      multiValueQueryStringParameters: null,
      pathParameters: null,
      stageVariables: null,
      requestContext: {
        resourceId: 'test',
        resourcePath: '/upload',
        httpMethod: 'POST',
        extendedRequestId: 'test',
        requestTime: '2024-01-01T00:00:00Z',
        path: '/upload',
        accountId: '123456789012',
        protocol: 'HTTP/1.1',
        stage: 'test',
        domainPrefix: 'test',
        requestTimeEpoch: 1640995200000,
        requestId: 'test-request-id',
        identity: {
          cognitoIdentityPoolId: null,
          accountId: null,
          cognitoIdentityId: null,
          caller: null,
          sourceIp: '192.168.1.1',
          principalOrgId: null,
          accessKey: null,
          cognitoAuthenticationType: null,
          cognitoAuthenticationProvider: null,
          userArn: null,
          userAgent: 'test-agent',
          user: null,
          apiKey: null,
          apiKeyId: null,
          clientCert: null,
        },
        domainName: 'test.execute-api.us-east-1.amazonaws.com',
        apiId: 'test-api-id',
        authorizer: {},
      },
      body: null,
      isBase64Encoded: false,
    };

    mockContext = {
      callbackWaitsForEmptyEventLoop: false,
      functionName: 'auth-handler',
      functionVersion: '$LATEST',
      invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:auth-handler',
      memoryLimitInMB: '256',
      awsRequestId: 'test-request-id',
      logGroupName: '/aws/lambda/auth-handler',
      logStreamName: '2024/01/01/[$LATEST]test',
      getRemainingTimeInMillis: () => 30000,
      done: vi.fn(),
      fail: vi.fn(),
      succeed: vi.fn(),
    };

    // Set environment variables
    process.env.METADATA_TABLE_NAME = 'test-metadata-table';
    process.env.AUDIT_LOG_GROUP = '/test/audit';
  });

  describe('API Key Authentication', () => {
    it('should authenticate with valid API key', async () => {
      mockEvent.headers['X-API-Key'] = 'valid-api-key';
      process.env.VALID_API_KEY_HASH = 'some-hash-value';

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(200);
      expect(JSON.parse(result.body)).toMatchObject({
        message: 'Authentication and authorization successful',
        userId: 'api-key-user',
        permissions: ['upload', 'read', 'process'],
      });
    });

    it('should reject invalid API key', async () => {
      mockEvent.headers['X-API-Key'] = 'invalid-api-key';

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(401);
      expect(JSON.parse(result.body)).toMatchObject({
        errorCode: 'AUTHENTICATION_FAILED',
        errorMessage: 'Authentication failed',
      });
    });
  });

  describe('Bearer Token Authentication', () => {
    it('should authenticate with valid JWT token', async () => {
      mockEvent.headers['Authorization'] = 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4gRG9lIiwiaWF0IjoxNTE2MjM5MDIyfQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(200);
      expect(JSON.parse(result.body)).toMatchObject({
        message: 'Authentication and authorization successful',
        permissions: ['upload', 'read', 'process', 'delete'],
      });
    });

    it('should reject invalid JWT token', async () => {
      mockEvent.headers['Authorization'] = 'Bearer invalid-token';

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(401);
      expect(JSON.parse(result.body)).toMatchObject({
        errorCode: 'AUTHENTICATION_FAILED',
        errorMessage: 'Authentication failed',
      });
    });
  });

  describe('Custom Authentication', () => {
    it('should authenticate with custom auth header', async () => {
      mockEvent.headers['X-Custom-Auth'] = 'custom-user123';

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(200);
      expect(JSON.parse(result.body)).toMatchObject({
        message: 'Authentication and authorization successful',
        userId: 'user123',
        permissions: ['read'],
      });
    });

    it('should reject invalid custom auth', async () => {
      mockEvent.headers['X-Custom-Auth'] = 'invalid-format';

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(401);
      expect(JSON.parse(result.body)).toMatchObject({
        errorCode: 'AUTHENTICATION_FAILED',
        errorMessage: 'Authentication failed',
      });
    });
  });

  describe('Authorization', () => {
    it('should authorize user with sufficient permissions', async () => {
      mockEvent.headers['X-API-Key'] = 'valid-api-key';
      mockEvent.resource = '/upload';
      mockEvent.httpMethod = 'POST';
      process.env.VALID_API_KEY_HASH = 'some-hash-value';

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(200);
    });

    it('should deny user without sufficient permissions', async () => {
      mockEvent.headers['X-Custom-Auth'] = 'custom-user123'; // Only has 'read' permission
      mockEvent.resource = '/upload';
      mockEvent.httpMethod = 'DELETE'; // Requires 'delete' permission

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(403);
      expect(JSON.parse(result.body)).toMatchObject({
        errorCode: 'AUTHORIZATION_FAILED',
        errorMessage: 'Insufficient permissions',
      });
    });
  });

  describe('Error Handling', () => {
    it('should handle missing authentication', async () => {
      // No authentication headers

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(401);
      expect(JSON.parse(result.body)).toMatchObject({
        errorCode: 'AUTHENTICATION_FAILED',
        errorMessage: 'Authentication failed',
      });
    });

    it('should handle system errors gracefully', async () => {
      mockEvent.headers['X-API-Key'] = 'valid-api-key';
      // Simulate system error by not setting environment variable
      delete process.env.VALID_API_KEY_HASH;

      const result = await handler(mockEvent, mockContext);

      expect(result.statusCode).toBe(500);
      expect(JSON.parse(result.body)).toMatchObject({
        errorCode: 'INTERNAL_ERROR',
        errorMessage: 'Internal server error',
      });
    });
  });

  describe('Security Headers', () => {
    it('should include security headers in response', async () => {
      mockEvent.headers['X-API-Key'] = 'valid-api-key';
      process.env.VALID_API_KEY_HASH = 'some-hash-value';

      const result = await handler(mockEvent, mockContext);

      expect(result.headers).toMatchObject({
        'Content-Type': 'application/json',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'X-XSS-Protection': '1; mode=block',
      });
    });
  });
});