import { describe, it, expect, vi, beforeEach } from 'vitest';
import { logger } from './logger';
import { tracing } from './tracing';

// Mock AWS SDK
vi.mock('aws-sdk', () => ({
  CloudWatchLogs: vi.fn().mockImplementation(() => ({
    createLogStream: vi.fn().mockReturnValue({ promise: () => Promise.resolve() }),
    putLogEvents: vi.fn().mockReturnValue({ 
      promise: () => Promise.resolve({ nextSequenceToken: 'test-token' }) 
    }),
    describeLogStreams: vi.fn().mockReturnValue({
      promise: () => Promise.resolve({ logStreams: [] })
    }),
  })),
}));

describe('Monitoring and Logging', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Set environment variables for testing
    process.env.NODE_ENV = 'test';
    process.env.AWS_REGION = 'us-east-1';
    process.env.LOG_GROUP_NAME = '/test/logs';
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'test-function';
    process.env.ENVIRONMENT = 'test';
    
    // Reset the logger singleton to pick up new environment variables
    (logger as any).service = process.env.AWS_LAMBDA_FUNCTION_NAME || 'unknown-service';
    (logger as any).environment = process.env.ENVIRONMENT || process.env.NODE_ENV || 'development';
  });

  describe('Logger', () => {
    it('should create log entries with proper structure', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      
      logger.info('Test message', { fileId: 'test-file-123' });
      
      expect(consoleSpy).toHaveBeenCalled();
      const logEntry = JSON.parse(consoleSpy.mock.calls[0][0]);
      
      expect(logEntry).toMatchObject({
        level: 'INFO',
        message: 'Test message',
        service: 'test-function', // Should use AWS_LAMBDA_FUNCTION_NAME from env
        environment: 'test', // Should use NODE_ENV from env
        context: {
          fileId: 'test-file-123',
        },
      });
      
      consoleSpy.mockRestore();
    });

    it('should log performance metrics', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      
      logger.performance('test_operation', 150, { fileId: 'test-file' });
      
      expect(consoleSpy).toHaveBeenCalled();
      const logEntry = JSON.parse(consoleSpy.mock.calls[0][0]);
      
      expect(logEntry.metrics).toMatchObject({
        operation: 'test_operation',
        duration: 150,
      });
      
      consoleSpy.mockRestore();
    });

    it('should log audit events', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      
      logger.audit('file_upload', 'file:test-123', 'success', { userId: 'user-456' });
      
      expect(consoleSpy).toHaveBeenCalled();
      const logEntry = JSON.parse(consoleSpy.mock.calls[0][0]);
      
      expect(logEntry.audit).toMatchObject({
        action: 'file_upload',
        resource: 'file:test-123',
        result: 'success',
      });
      
      consoleSpy.mockRestore();
    });

    it('should log business metrics', () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      
      logger.logBusinessMetric('FilesUploaded', 1, { mediaType: 'image' });
      
      expect(consoleSpy).toHaveBeenCalled();
      const logEntry = JSON.parse(consoleSpy.mock.calls[0][0]);
      
      expect(logEntry.metrics).toMatchObject({
        metricName: 'FilesUploaded',
        value: 1,
        unit: 'Count',
      });
      
      consoleSpy.mockRestore();
    });
  });

  describe('Tracing', () => {
    it('should create subsegments for operations', () => {
      const subsegment = tracing.createSubsegment('test_operation', {
        fileId: 'test-file-123',
        operation: 'upload',
      });
      
      expect(subsegment).toBeDefined();
    });

    it('should trace function execution successfully', async () => {
      const testFunction = vi.fn().mockResolvedValue('success');
      
      const result = await tracing.traceFunction(
        'test_function',
        testFunction,
        { operation: 'test' }
      );
      
      expect(result).toBe('success');
      expect(testFunction).toHaveBeenCalled();
    });

    it('should trace function execution with errors', async () => {
      const testFunction = vi.fn().mockRejectedValue(new Error('Test error'));
      
      await expect(
        tracing.traceFunction('test_function', testFunction, { operation: 'test' })
      ).rejects.toThrow('Test error');
      
      expect(testFunction).toHaveBeenCalled();
    });

    it('should trace file operations', async () => {
      const fileOperation = vi.fn().mockResolvedValue('file processed');
      
      const result = await tracing.traceFileOperation(
        'upload',
        'file-123',
        'test.jpg',
        fileOperation
      );
      
      expect(result).toBe('file processed');
      expect(fileOperation).toHaveBeenCalled();
    });

    it('should extract trace context from API Gateway event', () => {
      const event = {
        requestContext: {
          requestId: 'test-request-123',
        },
        pathParameters: {
          fileId: 'file-456',
        },
      };
      
      const context = tracing.extractTraceContext(event);
      
      expect(context).toMatchObject({
        correlationId: 'test-request-123',
        fileId: 'file-456',
      });
    });

    it('should extract trace context from SQS event', () => {
      const event = {
        Records: [{
          messageId: 'sqs-message-123',
        }],
      };
      
      const context = tracing.extractTraceContext(event);
      
      expect(context).toMatchObject({
        correlationId: 'sqs-message-123',
      });
    });
  });

  describe('Integration', () => {
    it('should work together for comprehensive monitoring', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      
      const testOperation = async () => {
        logger.info('Starting operation', { fileId: 'test-file' });
        
        // Simulate some work
        await new Promise(resolve => setTimeout(resolve, 10));
        
        logger.performance('test_operation', 10, { fileId: 'test-file' });
        logger.audit('operation_complete', 'file:test-file', 'success');
        
        return 'completed';
      };
      
      const result = await tracing.traceFunction(
        'integrated_test',
        testOperation,
        { operation: 'integration_test' }
      );
      
      expect(result).toBe('completed');
      expect(consoleSpy).toHaveBeenCalledTimes(3); // info, performance, audit
      
      consoleSpy.mockRestore();
    });
  });
});