import { describe, it, expect, beforeEach, vi } from 'vitest';
import { AccessControlService, UserRole, Permission } from './access-control';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';
import { CloudWatchLogsClient } from '@aws-sdk/client-cloudwatch-logs';

// Mock AWS SDK v3
vi.mock('@aws-sdk/client-dynamodb');
vi.mock('@aws-sdk/lib-dynamodb');
vi.mock('@aws-sdk/client-cloudwatch-logs');

const mockDynamoDBDocumentClient = {
  send: vi.fn(),
};

const mockCloudWatchLogsClient = {
  send: vi.fn(),
};

(DynamoDBClient as any).mockImplementation(() => ({}));
(DynamoDBDocumentClient.from as any).mockImplementation(() => mockDynamoDBDocumentClient);
(CloudWatchLogsClient as any).mockImplementation(() => mockCloudWatchLogsClient);

describe('AccessControlService', () => {
  let accessControlService: AccessControlService;

  beforeEach(() => {
    vi.clearAllMocks();
    
    // Mock environment variables
    process.env.USERS_TABLE_NAME = 'test-users';
    process.env.SESSIONS_TABLE_NAME = 'test-sessions';
    process.env.AUDIT_LOG_GROUP = '/test/audit';
    
    // Create service with mocked clients
    accessControlService = new AccessControlService(
      mockDynamoDBDocumentClient as any,
      mockCloudWatchLogsClient as any
    );
  });

  describe('authenticateUser', () => {
    it('should successfully authenticate valid user', async () => {
      const mockUser = {
        userId: 'user-123',
        email: 'test@example.com',
        role: UserRole.USER,
        permissions: [Permission.FILE_READ, Permission.FILE_UPLOAD],
        isActive: true,
        createdAt: '2024-01-01T00:00:00Z',
        failedLoginAttempts: 0,
        isLocked: false,
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'QueryCommand') {
          return Promise.resolve({ Items: [mockUser] });
        }
        return Promise.resolve();
      });

      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const result = await accessControlService.authenticateUser(
        'test@example.com',
        'password123',
        '192.168.1.1',
        'Mozilla/5.0'
      );

      expect(result.success).toBe(true);
      expect(result.user).toEqual(mockUser);
      expect(result.session).toBeDefined();
      expect(result.session?.userId).toBe('user-123');
    });

    it('should fail authentication for non-existent user', async () => {
      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'QueryCommand') {
          return Promise.resolve({ Items: [] });
        }
        return Promise.resolve();
      });

      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const result = await accessControlService.authenticateUser(
        'nonexistent@example.com',
        'password123',
        '192.168.1.1',
        'Mozilla/5.0'
      );

      expect(result.success).toBe(false);
      expect(result.reason).toBe('Invalid credentials');
    });

    it('should fail authentication for locked user', async () => {
      const mockUser = {
        userId: 'user-123',
        email: 'test@example.com',
        role: UserRole.USER,
        permissions: [Permission.FILE_READ],
        isActive: true,
        createdAt: '2024-01-01T00:00:00Z',
        failedLoginAttempts: 5,
        isLocked: true,
        lockoutUntil: new Date(Date.now() + 60000).toISOString(), // 1 minute from now
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'QueryCommand') {
          return Promise.resolve({ Items: [mockUser] });
        }
        return Promise.resolve();
      });

      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const result = await accessControlService.authenticateUser(
        'test@example.com',
        'password123',
        '192.168.1.1',
        'Mozilla/5.0'
      );

      expect(result.success).toBe(false);
      expect(result.reason).toBe('Account is locked');
    });

    it('should fail authentication for inactive user', async () => {
      const mockUser = {
        userId: 'user-123',
        email: 'test@example.com',
        role: UserRole.USER,
        permissions: [Permission.FILE_READ],
        isActive: false,
        createdAt: '2024-01-01T00:00:00Z',
        failedLoginAttempts: 0,
        isLocked: false,
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'QueryCommand') {
          return Promise.resolve({ Items: [mockUser] });
        }
        return Promise.resolve();
      });

      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const result = await accessControlService.authenticateUser(
        'test@example.com',
        'password123',
        '192.168.1.1',
        'Mozilla/5.0'
      );

      expect(result.success).toBe(false);
      expect(result.reason).toBe('Account is inactive');
    });
  });

  describe('validateSession', () => {
    it('should validate active session successfully', async () => {
      const mockSession = {
        sessionId: 'session-123',
        userId: 'user-123',
        createdAt: '2024-01-01T00:00:00Z',
        expiresAt: new Date(Date.now() + 60000).toISOString(), // 1 minute from now
        ipAddress: '192.168.1.1',
        userAgent: 'Mozilla/5.0',
        isActive: true,
      };

      const mockUser = {
        userId: 'user-123',
        email: 'test@example.com',
        role: UserRole.USER,
        permissions: [Permission.FILE_READ],
        isActive: true,
        createdAt: '2024-01-01T00:00:00Z',
        failedLoginAttempts: 0,
        isLocked: false,
      };

      let callCount = 0;
      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'GetCommand') {
          callCount++;
          if (callCount === 1) {
            return Promise.resolve({ Item: mockSession });
          } else {
            return Promise.resolve({ Item: mockUser });
          }
        }
        return Promise.resolve();
      });

      const result = await accessControlService.validateSession(
        'session-123',
        '192.168.1.1',
        'Mozilla/5.0'
      );

      expect(result.valid).toBe(true);
      expect(result.user).toEqual(mockUser);
      expect(result.session).toEqual(mockSession);
    });

    it('should invalidate non-existent session', async () => {
      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'GetCommand') {
          return Promise.resolve({ Item: null });
        }
        return Promise.resolve();
      });

      const result = await accessControlService.validateSession(
        'nonexistent-session',
        '192.168.1.1',
        'Mozilla/5.0'
      );

      expect(result.valid).toBe(false);
      expect(result.reason).toBe('Session not found');
    });

    it('should invalidate expired session', async () => {
      const mockSession = {
        sessionId: 'session-123',
        userId: 'user-123',
        createdAt: '2024-01-01T00:00:00Z',
        expiresAt: new Date(Date.now() - 60000).toISOString(), // 1 minute ago
        ipAddress: '192.168.1.1',
        userAgent: 'Mozilla/5.0',
        isActive: true,
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'GetCommand') {
          return Promise.resolve({ Item: mockSession });
        }
        return Promise.resolve();
      });

      const result = await accessControlService.validateSession(
        'session-123',
        '192.168.1.1',
        'Mozilla/5.0'
      );

      expect(result.valid).toBe(false);
      expect(result.reason).toBe('Session expired');
    });

    it('should invalidate session with IP address mismatch', async () => {
      const mockSession = {
        sessionId: 'session-123',
        userId: 'user-123',
        createdAt: '2024-01-01T00:00:00Z',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        ipAddress: '192.168.1.1',
        userAgent: 'Mozilla/5.0',
        isActive: true,
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'GetCommand') {
          return Promise.resolve({ Item: mockSession });
        }
        return Promise.resolve();
      });

      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const result = await accessControlService.validateSession(
        'session-123',
        '192.168.1.2', // Different IP
        'Mozilla/5.0'
      );

      expect(result.valid).toBe(false);
      expect(result.reason).toBe('Session security violation');
    });
  });

  describe('checkPermission', () => {
    it('should allow access with valid permission', async () => {
      const mockUser = {
        userId: 'user-123',
        email: 'test@example.com',
        role: UserRole.USER,
        permissions: [Permission.FILE_READ, Permission.FILE_UPLOAD],
        isActive: true,
        createdAt: '2024-01-01T00:00:00Z',
        failedLoginAttempts: 0,
        isLocked: false,
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'GetCommand') {
          return Promise.resolve({ Item: mockUser });
        }
        return Promise.resolve();
      });

      const result = await accessControlService.checkPermission(
        'user-123',
        'file',
        'read'
      );

      expect(result.allowed).toBe(true);
    });

    it('should deny access without required permission', async () => {
      const mockUser = {
        userId: 'user-123',
        email: 'test@example.com',
        role: UserRole.READONLY,
        permissions: [Permission.FILE_READ],
        isActive: true,
        createdAt: '2024-01-01T00:00:00Z',
        failedLoginAttempts: 0,
        isLocked: false,
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'GetCommand') {
          return Promise.resolve({ Item: mockUser });
        }
        return Promise.resolve();
      });

      const result = await accessControlService.checkPermission(
        'user-123',
        'file',
        'delete'
      );

      expect(result.allowed).toBe(false);
      expect(result.reason).toBe('Missing permission: file:delete');
    });

    it('should deny access for inactive user', async () => {
      const mockUser = {
        userId: 'user-123',
        email: 'test@example.com',
        role: UserRole.USER,
        permissions: [Permission.FILE_READ],
        isActive: false,
        createdAt: '2024-01-01T00:00:00Z',
        failedLoginAttempts: 0,
        isLocked: false,
      };

      mockDynamoDBDocumentClient.send.mockImplementation((command) => {
        if (command.constructor.name === 'GetCommand') {
          return Promise.resolve({ Item: mockUser });
        }
        return Promise.resolve();
      });

      const result = await accessControlService.checkPermission(
        'user-123',
        'file',
        'read'
      );

      expect(result.allowed).toBe(false);
      expect(result.reason).toBe('User not found or inactive');
    });
  });

  describe('createUser', () => {
    it('should create user successfully', async () => {
      mockDynamoDBDocumentClient.send.mockResolvedValue({});
      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const userData = {
        email: 'newuser@example.com',
        role: UserRole.USER,
      };

      const result = await accessControlService.createUser(userData, 'admin-123');

      expect(result.email).toBe('newuser@example.com');
      expect(result.role).toBe(UserRole.USER);
      expect(result.isActive).toBe(true);
      expect(result.permissions).toContain(Permission.FILE_READ);
      expect(result.permissions).toContain(Permission.FILE_UPLOAD);
    });
  });

  describe('Role permissions', () => {
    it('should assign correct permissions for ADMIN role', async () => {
      mockDynamoDBDocumentClient.send.mockResolvedValue({});
      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const userData = {
        email: 'admin@example.com',
        role: UserRole.ADMIN,
      };

      const result = await accessControlService.createUser(userData, 'system');

      expect(result.permissions).toContain(Permission.USER_MANAGE);
      expect(result.permissions).toContain(Permission.SYSTEM_CONFIG);
      expect(result.permissions).toContain(Permission.AUDIT_READ);
      expect(result.permissions.length).toBeGreaterThan(10); // Admin has all permissions
    });

    it('should assign correct permissions for READONLY role', async () => {
      mockDynamoDBDocumentClient.send.mockResolvedValue({});
      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const userData = {
        email: 'readonly@example.com',
        role: UserRole.READONLY,
      };

      const result = await accessControlService.createUser(userData, 'admin-123');

      expect(result.permissions).toContain(Permission.FILE_READ);
      expect(result.permissions).toContain(Permission.WORKFLOW_READ);
      expect(result.permissions).toContain(Permission.ARCHIVE_READ);
      expect(result.permissions).not.toContain(Permission.FILE_DELETE);
      expect(result.permissions).not.toContain(Permission.USER_MANAGE);
    });

    it('should assign correct permissions for SERVICE role', async () => {
      mockDynamoDBDocumentClient.send.mockResolvedValue({});
      mockCloudWatchLogsClient.send.mockResolvedValue({});

      const userData = {
        email: 'service@example.com',
        role: UserRole.SERVICE,
      };

      const result = await accessControlService.createUser(userData, 'admin-123');

      expect(result.permissions).toContain(Permission.FILE_UPLOAD);
      expect(result.permissions).toContain(Permission.FILE_READ);
      expect(result.permissions).toContain(Permission.FILE_PROCESS);
      expect(result.permissions).toContain(Permission.WORKFLOW_START);
      expect(result.permissions).toContain(Permission.WORKFLOW_STOP);
      expect(result.permissions).not.toContain(Permission.USER_MANAGE);
    });
  });
});