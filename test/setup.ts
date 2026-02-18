/**
 * Global test setup for Vitest
 * Handles mocking of AWS services and X-Ray tracing
 */

import { vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';

// Mock X-Ray globally for all tests
vi.mock('aws-xray-sdk-core', () => ({
  getSegment: vi.fn(() => ({
    addNewSubsegment: vi.fn(() => ({
      addMetadata: vi.fn(),
      addAnnotation: vi.fn(),
      addError: vi.fn(),
      close: vi.fn(),
      start_time: Date.now()
    })),
    addMetadata: vi.fn(),
    addAnnotation: vi.fn(),
    addError: vi.fn(),
    close: vi.fn(),
    trace_id: 'test-trace-id',
    id: 'test-segment-id'
  })),
  setSegment: vi.fn(),
  captureAWS: vi.fn((aws) => aws),
  captureHTTPs: vi.fn(),
  capturePromise: vi.fn(),
  captureAsyncFunc: vi.fn((name, fn) => fn),
  captureFunc: vi.fn((name, fn) => fn),
  config: vi.fn(),
  plugins: {
    ECSPlugin: {},
    EC2Plugin: {}
  },
  Segment: vi.fn().mockImplementation(() => ({
    addNewSubsegment: vi.fn().mockReturnValue({
      addMetadata: vi.fn(),
      addAnnotation: vi.fn(),
      addError: vi.fn(),
      close: vi.fn(),
      start_time: Date.now()
    }),
    addMetadata: vi.fn(),
    addAnnotation: vi.fn(),
    addError: vi.fn(),
    close: vi.fn(),
    trace_id: 'test-trace-id',
    id: 'test-segment-id'
  })),
  Subsegment: vi.fn().mockImplementation(() => ({
    addMetadata: vi.fn(),
    addAnnotation: vi.fn(),
    addError: vi.fn(),
    close: vi.fn(),
    start_time: Date.now()
  })),
}));

// Mock CloudWatch Logs to prevent real AWS calls
vi.mock('@aws-sdk/client-cloudwatch-logs', () => ({
  CloudWatchLogsClient: vi.fn().mockImplementation(() => ({
    send: vi.fn().mockResolvedValue({})
  })),
  PutLogEventsCommand: vi.fn(),
  CreateLogGroupCommand: vi.fn(),
  CreateLogStreamCommand: vi.fn()
}));

// Global test environment setup
beforeAll(() => {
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
  
  // Disable CloudWatch logging in tests
  process.env.DISABLE_CLOUDWATCH_LOGS = 'true';
});

beforeEach(() => {
  // Clear all mocks before each test
  vi.clearAllMocks();
});

afterEach(() => {
  // Reset all mocks after each test
  vi.resetAllMocks();
});

afterAll(() => {
  // Cleanup environment variables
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
  delete process.env.DISABLE_CLOUDWATCH_LOGS;
});