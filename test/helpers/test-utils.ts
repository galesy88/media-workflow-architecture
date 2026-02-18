/**
 * Test Utilities and Helpers for Integration Tests
 * Common functions and utilities used across integration tests
 */

import { randomUUID } from 'crypto';
import { APIGatewayProxyEvent, SQSEvent, Context } from 'aws-lambda';

// Mock X-Ray for test environment
vi.mock('aws-xray-sdk-core', () => ({
  getSegment: vi.fn(() => null),
  setSegment: vi.fn(),
  captureAWS: vi.fn((aws) => aws),
  captureHTTPs: vi.fn(),
  capturePromise: vi.fn(),
  captureAsyncFunc: vi.fn((name, fn) => fn),
  captureFunc: vi.fn((name, fn) => fn),
  Segment: vi.fn(),
  Subsegment: vi.fn(),
}));

export interface TestFileMetadata {
  fileId: string;
  fileName: string;
  contentType: string;
  fileSize: number;
  s3Key: string;
  s3Bucket: string;
}

export interface MockAWSClients {
  s3Client: any;
  dynamoClient: any;
  eventBridgeClient: any;
  sqsClient: any;
  snsClient: any;
}

/**
 * Creates a mock Lambda context for testing
 */
export function createMockContext(overrides: Partial<Context> = {}): Context {
  return {
    callbackWaitsForEmptyEventLoop: false,
    functionName: 'test-function',
    functionVersion: '1',
    invokedFunctionArn: 'arn:aws:lambda:us-east-1:123456789012:function:test',
    memoryLimitInMB: '128',
    awsRequestId: randomUUID(),
    logGroupName: '/aws/lambda/test',
    logStreamName: '2024/01/01/[$LATEST]test',
    getRemainingTimeInMillis: () => 30000,
    done: vi.fn(),
    fail: vi.fn(),
    succeed: vi.fn(),
    ...overrides,
  };
}

/**
 * Creates a mock readable stream for S3 responses
 */
export function createMockStream(data: string = 'test-file-data'): NodeJS.ReadableStream {
  const stream = {
    on: vi.fn((event, callback) => {
      if (event === 'data') {
        callback(Buffer.from(data));
      } else if (event === 'end') {
        callback();
      }
    }),
  };
  return stream as any;
}

/**
 * Creates test file metadata with consistent IDs for integration tests
 */
export function createTestFileMetadata(overrides: Partial<TestFileMetadata> = {}): TestFileMetadata {
  const fileId = overrides.fileId || randomUUID();
  const fileName = overrides.fileName || 'test-file.jpg';
  
  return {
    fileId,
    fileName,
    contentType: overrides.contentType || 'image/jpeg',
    fileSize: overrides.fileSize || 1024 * 1024, // 1MB
    s3Key: overrides.s3Key || `uploads/${fileId}/${fileName}`,
    s3Bucket: overrides.s3Bucket || process.env.MEDIA_BUCKET_NAME || 'test-media-bucket',
  };
}

/**
 * Creates an API Gateway event for file upload with consistent data
 */
export function createUploadEvent(
  fileName: string = 'test-file.jpg',
  overrides: Partial<APIGatewayProxyEvent> = {}
): APIGatewayProxyEvent {
  const fileId = randomUUID();
  
  return {
    httpMethod: 'POST',
    resource: '/upload',
    headers: { 'Content-Type': 'application/json' },
    pathParameters: null,
    queryStringParameters: null,
    body: JSON.stringify({
      fileName,
      fileSize: 1024 * 1024,
      contentType: 'image/jpeg',
      metadata: { description: 'Test file', fileId }, // Include fileId in metadata
    }),
    requestContext: {
      requestId: randomUUID(),
      identity: { sourceIp: '127.0.0.1' },
    } as any,
    ...overrides,
  } as APIGatewayProxyEvent;
}

/**
 * Creates an SQS event for file classification with consistent file IDs
 */
export function createClassificationEvent(
  fileMetadata: Partial<TestFileMetadata> = {},
  overrides: Partial<SQSEvent> = {}
): SQSEvent {
  const metadata = createTestFileMetadata(fileMetadata);
  
  return {
    Records: [{
      messageId: randomUUID(),
      receiptHandle: 'test-receipt-handle',
      body: JSON.stringify({
        fileId: metadata.fileId,
        s3Bucket: metadata.s3Bucket,
        s3Key: metadata.s3Key,
        contentType: metadata.contentType,
      }),
      attributes: {
        ApproximateReceiveCount: '1',
        SentTimestamp: Date.now().toString(),
        SenderId: 'test-sender',
        ApproximateFirstReceiveTimestamp: Date.now().toString(),
      },
      messageAttributes: {},
      md5OfBody: 'test-md5',
      eventSource: 'aws:sqs',
      eventSourceARN: 'arn:aws:sqs:us-east-1:123456789012:test-queue',
      awsRegion: 'us-east-1',
    }],
    ...overrides,
  };
}

/**
 * Creates an SQS event for media processing with consistent file IDs
 */
export function createProcessingEvent(
  fileId: string = randomUUID(),
  jobType: string = 'resize',
  parameters: any = { width: 800, height: 600 },
  overrides: Partial<SQSEvent> = {}
): SQSEvent {
  return {
    Records: [{
      messageId: randomUUID(),
      receiptHandle: 'test-receipt-handle',
      body: JSON.stringify({
        fileId,
        jobType,
        parameters,
        s3Bucket: process.env.MEDIA_BUCKET_NAME || 'test-media-bucket',
        s3Key: `uploads/${fileId}/file.jpg`,
        contentType: 'image/jpeg',
      }),
      attributes: {
        ApproximateReceiveCount: '1',
        SentTimestamp: Date.now().toString(),
        SenderId: 'test-sender',
        ApproximateFirstReceiveTimestamp: Date.now().toString(),
      },
      messageAttributes: {},
      md5OfBody: 'test-md5',
      eventSource: 'aws:sqs',
      eventSourceARN: 'arn:aws:sqs:us-east-1:123456789012:test-queue',
      awsRegion: 'us-east-1',
    }],
    ...overrides,
  };
}

/**
 * Sets up mock AWS clients for testing with improved error handling and data generation
 */
export async function setupMockAWSClients(): Promise<MockAWSClients> {
  // Create a shared data store for test consistency
  const testDataStore = new Map<string, any>();
  
  // Setup S3 Client Mock - ensure Body is always present with proper stream
  const { S3Client } = await import('@aws-sdk/client-s3');
  const s3Client = {
    send: vi.fn().mockImplementation((command) => {
      const commandName = command.constructor.name;
      
      if (commandName === 'GetObjectCommand') {
        // Always return valid file data for any S3 key
        return Promise.resolve({ 
          Body: createMockStream('test-file-data'),
          ContentType: 'image/jpeg',
          ContentLength: 1024,
          Metadata: {
            'file-id': 'test-file-id',
            'original-name': 'test-file.jpg'
          }
        });
      } else if (commandName === 'PutObjectCommand') {
        return Promise.resolve({
          ETag: '"test-etag"',
          VersionId: 'test-version-id'
        });
      } else if (commandName === 'HeadObjectCommand') {
        return Promise.resolve({
          ContentType: 'image/jpeg',
          ContentLength: 1024,
          LastModified: new Date(),
          Metadata: {
            'file-id': 'test-file-id'
          }
        });
      }
      
      return Promise.resolve({});
    })
  };
  vi.mocked(S3Client).mockImplementation(() => s3Client);
  
  // Setup DynamoDB Client Mock - ensure proper response structure with better data handling
  const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
  const { marshall } = await import('@aws-sdk/util-dynamodb');
  
  const dynamoClient = {
    send: vi.fn().mockImplementation((command) => {
      const commandName = command.constructor.name;
      
      if (commandName === 'GetItemCommand') {
        // Extract fileId from the command input
        const fileId = command.input?.Key?.fileId?.S || 'default-file-id';
        
        // Create file metadata for any requested fileId
        const metadata = createMockFileMetadataRecord({ fileId });
        testDataStore.set(fileId, metadata);
        
        return Promise.resolve({ 
          Item: marshall(metadata)
        });
      } else if (commandName === 'PutItemCommand') {
        // Store the item being put
        const item = command.input?.Item;
        if (item?.fileId?.S) {
          const fileId = item.fileId.S;
          const metadata = createMockFileMetadataRecord({ fileId });
          testDataStore.set(fileId, metadata);
        }
        
        return Promise.resolve({
          Attributes: command.input?.ReturnValues === 'ALL_OLD' ? marshall(createMockFileMetadataRecord()) : undefined
        });
      } else if (commandName === 'UpdateItemCommand') {
        // Handle updates
        const fileId = command.input?.Key?.fileId?.S;
        if (fileId) {
          const existing = testDataStore.get(fileId) || createMockFileMetadataRecord({ fileId });
          testDataStore.set(fileId, existing);
          
          return Promise.resolve({
            Attributes: command.input?.ReturnValues === 'ALL_NEW' ? marshall(existing) : undefined
          });
        }
        
        return Promise.resolve({
          Attributes: command.input?.ReturnValues === 'ALL_NEW' ? marshall(createMockFileMetadataRecord()) : undefined
        });
      } else if (commandName === 'QueryCommand' || commandName === 'ScanCommand') {
        return Promise.resolve({
          Items: [marshall(createMockFileMetadataRecord())],
          Count: 1,
          ScannedCount: 1
        });
      }
      
      return Promise.resolve({});
    })
  };
  vi.mocked(DynamoDBClient).mockImplementation(() => dynamoClient);
  
  // Setup EventBridge Client Mock
  const { EventBridgeClient } = await import('@aws-sdk/client-eventbridge');
  const eventBridgeClient = {
    send: vi.fn().mockResolvedValue({
      Entries: [{
        EventId: randomUUID()
      }]
    })
  };
  vi.mocked(EventBridgeClient).mockImplementation(() => eventBridgeClient);
  
  // Setup SQS Client Mock
  const { SQSClient } = await import('@aws-sdk/client-sqs');
  const sqsClient = {
    send: vi.fn().mockImplementation((command) => {
      const commandName = command.constructor.name;
      
      if (commandName === 'SendMessageCommand') {
        return Promise.resolve({
          MessageId: randomUUID(),
          MD5OfBody: 'test-md5'
        });
      } else if (commandName === 'ReceiveMessageCommand') {
        return Promise.resolve({
          Messages: []
        });
      }
      
      return Promise.resolve({});
    })
  };
  vi.mocked(SQSClient).mockImplementation(() => sqsClient);
  
  // Setup SNS Client Mock
  const { SNSClient } = await import('@aws-sdk/client-sns');
  const snsClient = {
    send: vi.fn().mockImplementation((command) => {
      const commandName = command.constructor.name;
      
      if (commandName === 'PublishCommand') {
        return Promise.resolve({
          MessageId: randomUUID()
        });
      }
      
      return Promise.resolve({});
    })
  };
  vi.mocked(SNSClient).mockImplementation(() => snsClient);
  
  return {
    s3Client,
    dynamoClient,
    eventBridgeClient,
    sqsClient,
    snsClient,
  };
}

/**
 * Sets up mock Sharp for image processing tests
 */
export async function setupMockSharp() {
  const sharp = await import('sharp');
  const mockSharpInstance = {
    resize: vi.fn().mockReturnThis(),
    jpeg: vi.fn().mockReturnThis(),
    png: vi.fn().mockReturnThis(),
    webp: vi.fn().mockReturnThis(),
    extract: vi.fn().mockReturnThis(),
    toBuffer: vi.fn().mockResolvedValue(Buffer.from('processed-image-data')),
    metadata: vi.fn().mockResolvedValue({
      width: 1920,
      height: 1080,
      format: 'jpeg',
    }),
  };
  vi.mocked(sharp.default).mockReturnValue(mockSharpInstance as any);
  return mockSharpInstance;
}

/**
 * Sets up mock presigned URL generation
 */
export async function setupMockPresignedUrl() {
  const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
  vi.mocked(getSignedUrl).mockResolvedValue('https://test-bucket.s3.amazonaws.com/test-presigned-url');
}

/**
 * Waits for a specified amount of time
 */
export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Creates a performance measurement utility
 */
export function createPerformanceMeasurement() {
  const measurements: Array<{ name: string; duration: number; timestamp: number }> = [];
  
  return {
    start: (name: string) => {
      const startTime = Date.now();
      return {
        end: () => {
          const duration = Date.now() - startTime;
          measurements.push({ name, duration, timestamp: startTime });
          return duration;
        }
      };
    },
    getMeasurements: () => [...measurements],
    getAverageDuration: (name: string) => {
      const filtered = measurements.filter(m => m.name === name);
      if (filtered.length === 0) return 0;
      return filtered.reduce((sum, m) => sum + m.duration, 0) / filtered.length;
    },
    getTotalDuration: (name: string) => {
      return measurements
        .filter(m => m.name === name)
        .reduce((sum, m) => sum + m.duration, 0);
    },
    clear: () => {
      measurements.length = 0;
    }
  };
}

/**
 * Creates a concurrency tracker for testing parallel operations
 */
export function createConcurrencyTracker() {
  let activeOperations = 0;
  let maxConcurrentOperations = 0;
  const operationHistory: Array<{ timestamp: number; active: number; operation: string }> = [];
  
  return {
    start: (operationName: string) => {
      activeOperations++;
      maxConcurrentOperations = Math.max(maxConcurrentOperations, activeOperations);
      operationHistory.push({
        timestamp: Date.now(),
        active: activeOperations,
        operation: `start:${operationName}`
      });
      
      return {
        end: () => {
          activeOperations--;
          operationHistory.push({
            timestamp: Date.now(),
            active: activeOperations,
            operation: `end:${operationName}`
          });
        }
      };
    },
    getMaxConcurrency: () => maxConcurrentOperations,
    getCurrentActive: () => activeOperations,
    getHistory: () => [...operationHistory],
    reset: () => {
      activeOperations = 0;
      maxConcurrentOperations = 0;
      operationHistory.length = 0;
    }
  };
}

/**
 * Validates that all required environment variables are set for tests
 */
export function validateTestEnvironment() {
  const requiredEnvVars = [
    'MEDIA_BUCKET_NAME',
    'PROCESSED_BUCKET_NAME',
    'METADATA_TABLE_NAME',
    'PROCESSING_TABLE_NAME',
    'EVENT_BUS_NAME',
    'PROCESSING_QUEUE_URL',
    'NOTIFICATION_TOPIC_ARN',
  ];
  
  const missing = requiredEnvVars.filter(envVar => !process.env[envVar]);
  
  if (missing.length > 0) {
    throw new Error(`Missing required environment variables for tests: ${missing.join(', ')}`);
  }
}

/**
 * Creates a mock error with specific properties for testing error scenarios
 */
export function createMockError(
  message: string,
  name: string = 'Error',
  code?: string,
  statusCode?: number
): Error {
  const error = new Error(message);
  error.name = name;
  
  if (code) {
    (error as any).code = code;
  }
  
  if (statusCode) {
    (error as any).statusCode = statusCode;
  }
  
  return error;
}

/**
 * Creates a mock DynamoDB response with proper structure
 */
export function createMockDynamoResponse(item?: any) {
  if (item) {
    const { marshall } = require('@aws-sdk/util-dynamodb');
    return { Item: marshall(item) };
  }
  return { Item: null };
}

/**
 * Creates a mock file metadata record for DynamoDB with comprehensive data
 */
export function createMockFileMetadataRecord(overrides: any = {}) {
  const fileId = overrides.fileId || randomUUID();
  const fileName = overrides.fileName || 'test-file.jpg';
  
  return {
    fileId,
    fileName,
    originalFileName: fileName,
    fileSize: overrides.fileSize || 1024 * 1024,
    contentType: overrides.contentType || 'image/jpeg',
    s3Bucket: overrides.s3Bucket || process.env.MEDIA_BUCKET_NAME || 'test-bucket',
    s3Key: overrides.s3Key || `uploads/${fileId}/${fileName}`,
    storageClass: overrides.storageClass || 'STANDARD',
    uploadedAt: overrides.uploadedAt || new Date().toISOString(),
    uploadedBy: overrides.uploadedBy || 'test-user',
    mediaType: overrides.mediaType || 'image',
    status: overrides.status || 'uploaded',
    checksum: overrides.checksum || 'test-checksum-sha256',
    version: overrides.version || 1,
    // Add classification data for tests
    classification: overrides.classification || {
      confidence: 0.95,
      tags: ['test', 'image', 'sample'],
      technicalMetadata: {
        width: 1920,
        height: 1080,
        format: 'jpeg',
        colorSpace: 'sRGB'
      }
    },
    // Add processing history for tests
    processingHistory: overrides.processingHistory || [],
    // Add lifecycle information
    lastAccessedAt: overrides.lastAccessedAt || new Date().toISOString(),
    ...overrides,
  };
}

/**
 * Asserts that a promise resolves within a specified timeout
 */
export async function assertResolveWithin<T>(
  promise: Promise<T>,
  timeoutMs: number,
  errorMessage?: string
): Promise<T> {
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(new Error(errorMessage || `Promise did not resolve within ${timeoutMs}ms`));
    }, timeoutMs);
  });
  
  return Promise.race([promise, timeoutPromise]);
}

/**
 * Asserts that a promise rejects within a specified timeout
 */
export async function assertRejectWithin(
  promise: Promise<any>,
  timeoutMs: number,
  errorMessage?: string
): Promise<Error> {
  const timeoutPromise = new Promise<never>((_, reject) => {
    setTimeout(() => {
      reject(new Error(errorMessage || `Promise did not reject within ${timeoutMs}ms`));
    }, timeoutMs);
  });
  
  try {
    await Promise.race([promise, timeoutPromise]);
    throw new Error('Expected promise to reject, but it resolved');
  } catch (error) {
    if (error instanceof Error && error.message.includes('did not reject within')) {
      throw error;
    }
    return error as Error;
  }
}

/**
 * Property-based test data generators using fast-check
 */
export const generators = {
  /**
   * Generate valid file IDs (UUIDs)
   */
  fileId: () => {
    const fc = require('fast-check');
    return fc.uuid();
  },

  /**
   * Generate valid file names with proper extensions
   */
  fileName: () => {
    const fc = require('fast-check');
    const extensions = ['jpg', 'jpeg', 'png', 'gif', 'pdf', 'mp4', 'mov', 'avi', 'txt', 'doc', 'docx'];
    return fc.tuple(
      fc.stringOf(fc.char().filter(c => /[a-zA-Z0-9_-]/.test(c)), { minLength: 1, maxLength: 50 }),
      fc.constantFrom(...extensions)
    ).map(([name, ext]) => `${name}.${ext}`);
  },

  /**
   * Generate valid content types
   */
  contentType: () => {
    const fc = require('fast-check');
    const contentTypes = [
      'image/jpeg', 'image/png', 'image/gif', 'image/webp',
      'video/mp4', 'video/quicktime', 'video/avi',
      'application/pdf', 'text/plain',
      'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    ];
    return fc.constantFrom(...contentTypes);
  },

  /**
   * Generate valid file sizes (1KB to 50MB)
   */
  fileSize: () => {
    const fc = require('fast-check');
    return fc.integer({ min: 1024, max: 50 * 1024 * 1024 });
  },

  /**
   * Generate valid media types
   */
  mediaType: () => {
    const fc = require('fast-check');
    return fc.constantFrom('image', 'video', 'document', 'audio', 'unknown');
  },

  /**
   * Generate valid file status values
   */
  fileStatus: () => {
    const fc = require('fast-check');
    return fc.constantFrom('uploaded', 'classified', 'processed', 'archived', 'deleted');
  },

  /**
   * Generate valid S3 storage classes
   */
  storageClass: () => {
    const fc = require('fast-check');
    return fc.constantFrom('STANDARD', 'STANDARD_IA', 'GLACIER', 'DEEP_ARCHIVE');
  },

  /**
   * Generate valid processing operations
   */
  processingOperation: () => {
    const fc = require('fast-check');
    return fc.constantFrom('resize', 'crop', 'convert', 'thumbnail', 'trim', 'extract');
  },

  /**
   * Generate valid processing parameters for image operations
   */
  imageProcessingParameters: () => {
    const fc = require('fast-check');
    return fc.record({
      width: fc.option(fc.integer({ min: 100, max: 4000 })),
      height: fc.option(fc.integer({ min: 100, max: 4000 })),
      quality: fc.option(fc.integer({ min: 1, max: 100 })),
      format: fc.option(fc.constantFrom('jpeg', 'png', 'webp')),
      maintainAspectRatio: fc.option(fc.boolean())
    });
  },

  /**
   * Generate complete file metadata records
   */
  fileMetadata: () => {
    const fc = require('fast-check');
    return fc.record({
      fileId: generators.fileId(),
      fileName: generators.fileName(),
      fileSize: generators.fileSize(),
      contentType: generators.contentType(),
      mediaType: generators.mediaType(),
      status: generators.fileStatus(),
      storageClass: generators.storageClass(),
      uploadedAt: fc.date().map(d => d.toISOString()),
      uploadedBy: fc.string({ minLength: 1, maxLength: 50 }),
      checksum: fc.hexaString({ minLength: 64, maxLength: 64 }),
      version: fc.integer({ min: 1, max: 10 })
    });
  },

  /**
   * Generate API Gateway events with valid structure
   */
  apiGatewayEvent: () => {
    const fc = require('fast-check');
    return fc.record({
      httpMethod: fc.constantFrom('GET', 'POST', 'PUT', 'DELETE'),
      resource: fc.string({ minLength: 1, maxLength: 100 }),
      pathParameters: fc.option(fc.dictionary(fc.string(), fc.string())),
      queryStringParameters: fc.option(fc.dictionary(fc.string(), fc.string())),
      headers: fc.dictionary(fc.string(), fc.string()),
      body: fc.option(fc.string()),
      requestContext: fc.record({
        requestId: generators.fileId(),
        identity: fc.record({
          sourceIp: fc.ipV4()
        })
      })
    });
  },

  /**
   * Generate SQS events with valid message structure
   */
  sqsEvent: () => {
    const fc = require('fast-check');
    return fc.record({
      Records: fc.array(fc.record({
        messageId: generators.fileId(),
        receiptHandle: fc.string({ minLength: 10, maxLength: 100 }),
        body: fc.string(),
        attributes: fc.dictionary(fc.string(), fc.string()),
        messageAttributes: fc.dictionary(fc.string(), fc.anything()),
        md5OfBody: fc.hexaString({ minLength: 32, maxLength: 32 }),
        eventSource: fc.constant('aws:sqs'),
        eventSourceARN: fc.string(),
        awsRegion: fc.constantFrom('us-east-1', 'us-west-2', 'eu-west-1')
      }), { minLength: 1, maxLength: 10 })
    });
  }
};

/**
 * Test environment setup and cleanup utilities
 */
export const testEnvironment = {
  /**
   * Setup test environment with proper isolation
   */
  setup: async () => {
    // Set test environment variables
    process.env.NODE_ENV = 'test';
    process.env.AWS_REGION = 'us-east-1';
    process.env.MEDIA_BUCKET_NAME = 'test-media-bucket';
    process.env.PROCESSED_BUCKET_NAME = 'test-processed-bucket';
    process.env.METADATA_TABLE_NAME = 'test-metadata-table';
    process.env.PROCESSING_TABLE_NAME = 'test-processing-table';
    process.env.EVENT_BUS_NAME = 'test-event-bus';
    process.env.PROCESSING_QUEUE_URL = 'test-processing-queue';
    process.env.NOTIFICATION_TOPIC_ARN = 'test-notification-topic';
    process.env.DLQ_URL = 'test-dlq';
    process.env.ALERT_TOPIC_ARN = 'test-alert-topic';
    process.env.ESCALATION_TOPIC_ARN = 'test-escalation-topic';
    
    // Disable X-Ray tracing in tests
    process.env._X_AMZN_TRACE_ID = undefined;
    process.env.AWS_XRAY_TRACING_NAME = undefined;
    process.env.AWS_XRAY_CONTEXT_MISSING = 'LOG_ERROR';
    
    // Setup AWS SDK mocks
    return await setupMockAWSClients();
  },

  /**
   * Cleanup test environment
   */
  cleanup: () => {
    // Clear all mocks
    vi.clearAllMocks();
    vi.resetAllMocks();
    
    // Reset environment variables
    delete process.env.NODE_ENV;
    delete process.env.AWS_REGION;
    delete process.env.MEDIA_BUCKET_NAME;
    delete process.env.PROCESSED_BUCKET_NAME;
    delete process.env.METADATA_TABLE_NAME;
    delete process.env.PROCESSING_TABLE_NAME;
    delete process.env.EVENT_BUS_NAME;
    delete process.env.PROCESSING_QUEUE_URL;
    delete process.env.NOTIFICATION_TOPIC_ARN;
    delete process.env.DLQ_URL;
    delete process.env.ALERT_TOPIC_ARN;
    delete process.env.ESCALATION_TOPIC_ARN;
  },

  /**
   * Create isolated test context for concurrent tests
   */
  createIsolatedContext: () => {
    const context = {
      fileId: randomUUID(),
      testId: randomUUID(),
      startTime: Date.now(),
      cleanup: [] as Array<() => void>
    };

    return {
      ...context,
      addCleanup: (fn: () => void) => context.cleanup.push(fn),
      dispose: () => context.cleanup.forEach(fn => fn())
    };
  }
};