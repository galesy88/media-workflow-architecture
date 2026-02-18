import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand, PutCommand, UpdateCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { CloudWatchLogsClient, PutLogEventsCommand, CreateLogStreamCommand } from '@aws-sdk/client-cloudwatch-logs';
import { createHash, timingSafeEqual } from 'crypto';

export interface User {
  userId: string;
  email: string;
  role: UserRole;
  permissions: Permission[];
  isActive: boolean;
  createdAt: string;
  lastLoginAt?: string;
  failedLoginAttempts: number;
  isLocked: boolean;
  lockoutUntil?: string;
}

export interface Session {
  sessionId: string;
  userId: string;
  createdAt: string;
  expiresAt: string;
  ipAddress: string;
  userAgent: string;
  isActive: boolean;
}

export interface AccessLog {
  logId: string;
  timestamp: string;
  userId?: string;
  sessionId?: string;
  ipAddress: string;
  userAgent: string;
  resource: string;
  action: string;
  result: 'success' | 'failure' | 'denied';
  reason?: string;
  metadata?: Record<string, any>;
}

export enum UserRole {
  ADMIN = 'admin',
  USER = 'user',
  READONLY = 'readonly',
  SERVICE = 'service',
}

export enum Permission {
  // File operations
  FILE_UPLOAD = 'file:upload',
  FILE_READ = 'file:read',
  FILE_UPDATE = 'file:update',
  FILE_DELETE = 'file:delete',
  FILE_PROCESS = 'file:process',
  
  // Admin operations
  USER_MANAGE = 'user:manage',
  SYSTEM_CONFIG = 'system:config',
  AUDIT_READ = 'audit:read',
  
  // Workflow operations
  WORKFLOW_START = 'workflow:start',
  WORKFLOW_STOP = 'workflow:stop',
  WORKFLOW_READ = 'workflow:read',
  
  // Archive operations
  ARCHIVE_READ = 'archive:read',
  ARCHIVE_RESTORE = 'archive:restore',
  ARCHIVE_DELETE = 'archive:delete',
}

export class AccessControlService {
  private dynamodb: DynamoDBDocumentClient;
  private cloudWatchLogs: CloudWatchLogsClient;
  private usersTable: string;
  private sessionsTable: string;
  private auditLogGroup: string;

  constructor(dynamoClient?: DynamoDBDocumentClient, cloudWatchClient?: CloudWatchLogsClient) {
    if (dynamoClient) {
      this.dynamodb = dynamoClient;
    } else {
      const client = new DynamoDBClient({});
      this.dynamodb = DynamoDBDocumentClient.from(client);
    }
    
    this.cloudWatchLogs = cloudWatchClient || new CloudWatchLogsClient({});
    this.usersTable = process.env.USERS_TABLE_NAME || 'MediaWorkflow-Users';
    this.sessionsTable = process.env.SESSIONS_TABLE_NAME || 'MediaWorkflow-Sessions';
    this.auditLogGroup = process.env.AUDIT_LOG_GROUP || '/aws/mediaworkflow/audit';
  }

  /**
   * Authenticates a user with email and password
   */
  async authenticateUser(email: string, password: string, ipAddress: string, userAgent: string): Promise<{
    success: boolean;
    user?: User;
    session?: Session;
    reason?: string;
  }> {
    try {
      // Get user by email
      const user = await this.getUserByEmail(email);
      
      if (!user) {
        await this.logAccess({
          timestamp: new Date().toISOString(),
          ipAddress,
          userAgent,
          resource: 'authentication',
          action: 'login',
          result: 'failure',
          reason: 'User not found',
          metadata: { email },
        });
        
        return {
          success: false,
          reason: 'Invalid credentials',
        };
      }

      // Check if user is locked
      if (user.isLocked && user.lockoutUntil && new Date(user.lockoutUntil) > new Date()) {
        await this.logAccess({
          timestamp: new Date().toISOString(),
          userId: user.userId,
          ipAddress,
          userAgent,
          resource: 'authentication',
          action: 'login',
          result: 'denied',
          reason: 'Account locked',
        });
        
        return {
          success: false,
          reason: 'Account is locked',
        };
      }

      // Check if user is active
      if (!user.isActive) {
        await this.logAccess({
          timestamp: new Date().toISOString(),
          userId: user.userId,
          ipAddress,
          userAgent,
          resource: 'authentication',
          action: 'login',
          result: 'denied',
          reason: 'Account inactive',
        });
        
        return {
          success: false,
          reason: 'Account is inactive',
        };
      }

      // Verify password
      const isValidPassword = await this.verifyPassword(password, user.userId);
      
      if (!isValidPassword) {
        // Increment failed login attempts
        await this.incrementFailedLoginAttempts(user.userId);
        
        await this.logAccess({
          timestamp: new Date().toISOString(),
          userId: user.userId,
          ipAddress,
          userAgent,
          resource: 'authentication',
          action: 'login',
          result: 'failure',
          reason: 'Invalid password',
        });
        
        return {
          success: false,
          reason: 'Invalid credentials',
        };
      }

      // Reset failed login attempts and create session
      await this.resetFailedLoginAttempts(user.userId);
      const session = await this.createSession(user.userId, ipAddress, userAgent);
      
      await this.logAccess({
        timestamp: new Date().toISOString(),
        userId: user.userId,
        sessionId: session.sessionId,
        ipAddress,
        userAgent,
        resource: 'authentication',
        action: 'login',
        result: 'success',
      });

      return {
        success: true,
        user,
        session,
      };

    } catch (error) {
      console.error('Authentication error:', error);
      
      await this.logAccess({
        timestamp: new Date().toISOString(),
        ipAddress,
        userAgent,
        resource: 'authentication',
        action: 'login',
        result: 'failure',
        reason: 'System error',
        metadata: { error: error instanceof Error ? error.message : 'Unknown error' },
      });
      
      return {
        success: false,
        reason: 'Authentication system error',
      };
    }
  }

  /**
   * Validates a session token
   */
  async validateSession(sessionId: string, ipAddress: string, userAgent: string): Promise<{
    valid: boolean;
    user?: User;
    session?: Session;
    reason?: string;
  }> {
    try {
      const session = await this.getSession(sessionId);
      
      if (!session) {
        return {
          valid: false,
          reason: 'Session not found',
        };
      }

      if (!session.isActive) {
        return {
          valid: false,
          reason: 'Session inactive',
        };
      }

      if (new Date(session.expiresAt) < new Date()) {
        await this.deactivateSession(sessionId);
        return {
          valid: false,
          reason: 'Session expired',
        };
      }

      // Optional: Validate IP address and user agent for additional security
      if (session.ipAddress !== ipAddress) {
        await this.logAccess({
          timestamp: new Date().toISOString(),
          userId: session.userId,
          sessionId: session.sessionId,
          ipAddress,
          userAgent,
          resource: 'session',
          action: 'validate',
          result: 'denied',
          reason: 'IP address mismatch',
          metadata: { 
            sessionIp: session.ipAddress,
            requestIp: ipAddress,
          },
        });
        
        // Optionally deactivate session for security
        await this.deactivateSession(sessionId);
        
        return {
          valid: false,
          reason: 'Session security violation',
        };
      }

      const user = await this.getUser(session.userId);
      
      if (!user || !user.isActive) {
        await this.deactivateSession(sessionId);
        return {
          valid: false,
          reason: 'User inactive',
        };
      }

      return {
        valid: true,
        user,
        session,
      };

    } catch (error) {
      console.error('Session validation error:', error);
      return {
        valid: false,
        reason: 'Session validation error',
      };
    }
  }

  /**
   * Checks if user has required permissions for a resource and action
   */
  async checkPermission(userId: string, resource: string, action: string, resourceId?: string): Promise<{
    allowed: boolean;
    reason?: string;
  }> {
    try {
      const user = await this.getUser(userId);
      
      if (!user || !user.isActive) {
        return {
          allowed: false,
          reason: 'User not found or inactive',
        };
      }

      // Map resource and action to required permission
      const requiredPermission = this.mapToPermission(resource, action);
      
      if (!requiredPermission) {
        return {
          allowed: false,
          reason: 'Unknown resource or action',
        };
      }

      // Check if user has the required permission
      const hasPermission = user.permissions.includes(requiredPermission);
      
      if (!hasPermission) {
        return {
          allowed: false,
          reason: `Missing permission: ${requiredPermission}`,
        };
      }

      // Additional resource-specific checks
      if (resourceId) {
        const resourceCheck = await this.checkResourceAccess(userId, resource, resourceId);
        if (!resourceCheck.allowed) {
          return resourceCheck;
        }
      }

      return { allowed: true };

    } catch (error) {
      console.error('Permission check error:', error);
      return {
        allowed: false,
        reason: 'Permission check error',
      };
    }
  }

  /**
   * Creates a new user
   */
  async createUser(userData: Partial<User>, createdBy: string): Promise<User> {
    const user: User = {
      userId: this.generateUserId(),
      email: userData.email!,
      role: userData.role || UserRole.USER,
      permissions: this.getRolePermissions(userData.role || UserRole.USER),
      isActive: true,
      createdAt: new Date().toISOString(),
      failedLoginAttempts: 0,
      isLocked: false,
    };

    await this.dynamodb.send(new PutCommand({
      TableName: this.usersTable,
      Item: user,
    }));

    await this.logAccess({
      timestamp: new Date().toISOString(),
      userId: createdBy,
      resource: 'user',
      action: 'create',
      result: 'success',
      ipAddress: 'system',
      userAgent: 'system',
      metadata: { 
        createdUserId: user.userId,
        createdUserEmail: user.email,
      },
    });

    return user;
  }

  /**
   * Gets user by ID
   */
  private async getUser(userId: string): Promise<User | null> {
    try {
      const result = await this.dynamodb.send(new GetCommand({
        TableName: this.usersTable,
        Key: { userId },
      }));

      return result.Item as User || null;
    } catch (error) {
      console.error('Get user error:', error);
      throw error; // Re-throw to let caller handle the error
    }
  }

  /**
   * Gets user by email
   */
  private async getUserByEmail(email: string): Promise<User | null> {
    try {
      const result = await this.dynamodb.send(new QueryCommand({
        TableName: this.usersTable,
        IndexName: 'EmailIndex',
        KeyConditionExpression: 'email = :email',
        ExpressionAttributeValues: {
          ':email': email,
        },
      }));

      return result.Items?.[0] as User || null;
    } catch (error) {
      console.error('Get user by email error:', error);
      throw error; // Re-throw to let caller handle the error
    }
  }

  /**
   * Verifies password (simplified - use proper password hashing in production)
   */
  private async verifyPassword(password: string, userId: string): Promise<boolean> {
    // In production, retrieve and verify hashed password
    // This is a simplified implementation
    const hashedPassword = createHash('sha256').update(password + userId).digest('hex');
    
    // Compare with stored hash (mock implementation)
    return hashedPassword.length > 0;
  }

  /**
   * Creates a new session
   */
  private async createSession(userId: string, ipAddress: string, userAgent: string): Promise<Session> {
    const session: Session = {
      sessionId: this.generateSessionId(),
      userId,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(), // 24 hours
      ipAddress,
      userAgent,
      isActive: true,
    };

    await this.dynamodb.send(new PutCommand({
      TableName: this.sessionsTable,
      Item: session,
    }));

    return session;
  }

  /**
   * Gets session by ID
   */
  private async getSession(sessionId: string): Promise<Session | null> {
    try {
      const result = await this.dynamodb.send(new GetCommand({
        TableName: this.sessionsTable,
        Key: { sessionId },
      }));

      return result.Item as Session || null;
    } catch (error) {
      console.error('Get session error:', error);
      throw error; // Re-throw to let caller handle the error
    }
  }

  /**
   * Deactivates a session
   */
  private async deactivateSession(sessionId: string): Promise<void> {
    try {
      await this.dynamodb.send(new UpdateCommand({
        TableName: this.sessionsTable,
        Key: { sessionId },
        UpdateExpression: 'SET isActive = :false',
        ExpressionAttributeValues: {
          ':false': false,
        },
      }));
    } catch (error) {
      console.error('Deactivate session error:', error);
    }
  }

  /**
   * Increments failed login attempts
   */
  private async incrementFailedLoginAttempts(userId: string): Promise<void> {
    try {
      const result = await this.dynamodb.send(new UpdateCommand({
        TableName: this.usersTable,
        Key: { userId },
        UpdateExpression: 'ADD failedLoginAttempts :inc SET #lockout = :lockout, isLocked = :locked',
        ExpressionAttributeNames: {
          '#lockout': 'lockoutUntil',
        },
        ExpressionAttributeValues: {
          ':inc': 1,
          ':lockout': new Date(Date.now() + 15 * 60 * 1000).toISOString(), // 15 minutes
          ':locked': true,
          ':maxAttempts': 4, // Lock after 5 failed attempts
        },
        ConditionExpression: 'failedLoginAttempts >= :maxAttempts',
        ReturnValues: 'ALL_NEW',
      }));
    } catch (error) {
      if ((error as any).name !== 'ConditionalCheckFailedException') {
        // Just increment without locking
        await this.dynamodb.send(new UpdateCommand({
          TableName: this.usersTable,
          Key: { userId },
          UpdateExpression: 'ADD failedLoginAttempts :inc',
          ExpressionAttributeValues: {
            ':inc': 1,
          },
        }));
      }
    }
  }

  /**
   * Resets failed login attempts
   */
  private async resetFailedLoginAttempts(userId: string): Promise<void> {
    try {
      await this.dynamodb.send(new UpdateCommand({
        TableName: this.usersTable,
        Key: { userId },
        UpdateExpression: 'SET failedLoginAttempts = :zero, isLocked = :false REMOVE lockoutUntil',
        ExpressionAttributeValues: {
          ':zero': 0,
          ':false': false,
        },
      }));
    } catch (error) {
      console.error('Reset failed login attempts error:', error);
    }
  }

  /**
   * Maps resource and action to permission
   */
  private mapToPermission(resource: string, action: string): Permission | null {
    const mapping: Record<string, Permission> = {
      'file:upload': Permission.FILE_UPLOAD,
      'file:read': Permission.FILE_READ,
      'file:update': Permission.FILE_UPDATE,
      'file:delete': Permission.FILE_DELETE,
      'file:process': Permission.FILE_PROCESS,
      'user:manage': Permission.USER_MANAGE,
      'system:config': Permission.SYSTEM_CONFIG,
      'audit:read': Permission.AUDIT_READ,
      'workflow:start': Permission.WORKFLOW_START,
      'workflow:stop': Permission.WORKFLOW_STOP,
      'workflow:read': Permission.WORKFLOW_READ,
      'archive:read': Permission.ARCHIVE_READ,
      'archive:restore': Permission.ARCHIVE_RESTORE,
      'archive:delete': Permission.ARCHIVE_DELETE,
    };

    return mapping[`${resource}:${action}`] || null;
  }

  /**
   * Checks resource-specific access
   */
  private async checkResourceAccess(userId: string, resource: string, resourceId: string): Promise<{
    allowed: boolean;
    reason?: string;
  }> {
    // Implement resource-specific access checks
    // For example, check if user owns a file
    if (resource === 'file') {
      // Check file ownership or shared access
      // This would query the metadata table
      return { allowed: true }; // Simplified
    }

    return { allowed: true };
  }

  /**
   * Gets permissions for a role
   */
  private getRolePermissions(role: UserRole): Permission[] {
    const rolePermissions: Record<UserRole, Permission[]> = {
      [UserRole.ADMIN]: Object.values(Permission),
      [UserRole.USER]: [
        Permission.FILE_UPLOAD,
        Permission.FILE_READ,
        Permission.FILE_UPDATE,
        Permission.FILE_DELETE,
        Permission.FILE_PROCESS,
        Permission.WORKFLOW_READ,
        Permission.ARCHIVE_READ,
      ],
      [UserRole.READONLY]: [
        Permission.FILE_READ,
        Permission.WORKFLOW_READ,
        Permission.ARCHIVE_READ,
      ],
      [UserRole.SERVICE]: [
        Permission.FILE_UPLOAD,
        Permission.FILE_READ,
        Permission.FILE_PROCESS,
        Permission.WORKFLOW_START,
        Permission.WORKFLOW_STOP,
      ],
    };

    return rolePermissions[role] || [];
  }

  /**
   * Logs access events
   */
  private async logAccess(log: Omit<AccessLog, 'logId'>): Promise<void> {
    try {
      const accessLog: AccessLog = {
        ...log,
        logId: this.generateLogId(),
      };

      const logStreamName = `access-logs-${new Date().toISOString().split('T')[0]}`;
      
      await this.cloudWatchLogs.send(new PutLogEventsCommand({
        logGroupName: this.auditLogGroup,
        logStreamName,
        logEvents: [
          {
            timestamp: Date.now(),
            message: JSON.stringify(accessLog),
          },
        ],
      }));

    } catch (error) {
      if ((error as any).name === 'ResourceNotFoundException') {
        try {
          // Create log stream if it doesn't exist
          await this.cloudWatchLogs.send(new CreateLogStreamCommand({
            logGroupName: this.auditLogGroup,
            logStreamName: `access-logs-${new Date().toISOString().split('T')[0]}`,
          }));
          
          // Retry logging
          await this.logAccess(log);
        } catch (createError) {
          console.error('Failed to create log stream:', createError);
        }
      } else {
        console.error('Access logging error:', error);
      }
    }
  }

  /**
   * Generates unique user ID
   */
  private generateUserId(): string {
    return 'user-' + createHash('sha256')
      .update(`${Date.now()}-${Math.random()}`)
      .digest('hex')
      .substring(0, 16);
  }

  /**
   * Generates unique session ID
   */
  private generateSessionId(): string {
    return createHash('sha256')
      .update(`${Date.now()}-${Math.random()}-${process.hrtime.bigint()}`)
      .digest('hex')
      .substring(0, 32);
  }

  /**
   * Generates unique log ID
   */
  private generateLogId(): string {
    return 'log-' + createHash('sha256')
      .update(`${Date.now()}-${Math.random()}`)
      .digest('hex')
      .substring(0, 16);
  }
}