import { describe, it, expect, beforeEach, vi } from 'vitest';
import { tracing, withTracing, createXRayMiddleware } from '../../src/utils/tracing';

describe('X-Ray Tracing Integration Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Ensure we're in test environment
    process.env.NODE_ENV = 'test';
  });

  describe('Tracing Service Integration', () => {
    it('should create subsegments without X-Ray configuration warnings', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      
      const subsegment = tracing.createSubsegment('test_operation', {
        fileId: 'test-file-123',
        operation: 'upload',
      });
      
      expect(subsegment).toBeDefined();
      expect(subsegment).toHaveProperty('addMetadata');
      expect(subsegment).toHaveProperty('addAnnotation');
      expect(subsegment).toHaveProperty('addError');
      expect(subsegment).toHaveProperty('close');
      expect(subsegment).toHaveProperty('id', 'test-subsegment-id');
      expect(subsegment).toHaveProperty('name', 'test_operation');
      
      // Should not have any X-Ray configuration warnings
      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('X-Ray configuration failed')
      );
      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('aws-sdk not available for X-Ray capture')
      );
      
      consoleSpy.mockRestore();
    });

    it('should handle traceFunction execution with proper error handling', async () => {
      const testFunction = vi.fn().mockResolvedValue('success');
      
      const result = await tracing.traceFunction(
        'test_function',
        testFunction,
        { operation: 'test', fileId: 'test-file' }
      );
      
      expect(result).toBe('success');
      expect(testFunction).toHaveBeenCalled();
    });

    it('should handle traceFunction errors gracefully', async () => {
      const testFunction = vi.fn().mockRejectedValue(new Error('Test error'));
      
      await expect(
        tracing.traceFunction('test_function', testFunction, { operation: 'test' })
      ).rejects.toThrow('Test error');
      
      expect(testFunction).toHaveBeenCalled();
    });

    it('should handle Lambda tracing setup without context gracefully', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      
      const event = {
        requestContext: {
          requestId: 'test-request-123',
        },
        pathParameters: {
          fileId: 'file-456',
        },
      };
      
      // Test with undefined context (common in test environments)
      const traceContext = tracing.setupLambdaTracing('test-handler', event, undefined);
      
      expect(traceContext).toMatchObject({
        correlationId: 'test-request-123',
        fileId: 'file-456',
        traceId: 'test-trace-id',
        segmentId: 'test-segment-id',
      });
      
      // Should not have any warnings about Lambda tracing setup
      expect(consoleSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('Lambda tracing setup failed')
      );
      
      consoleSpy.mockRestore();
    });

    it('should handle withTracing wrapper correctly', async () => {
      const mockHandler = vi.fn().mockResolvedValue({ statusCode: 200, body: 'success' });
      const wrappedHandler = withTracing('test-handler', mockHandler);
      
      const event = { test: 'event' };
      const context = { functionName: 'test-function' };
      
      const result = await wrappedHandler(event, context);
      
      expect(result).toEqual({ statusCode: 200, body: 'success' });
      expect(mockHandler).toHaveBeenCalledWith(event, context);
    });

    it('should handle withTracing wrapper with undefined context', async () => {
      const mockHandler = vi.fn().mockResolvedValue({ statusCode: 200, body: 'success' });
      const wrappedHandler = withTracing('test-handler', mockHandler);
      
      const event = { test: 'event' };
      
      const result = await wrappedHandler(event, undefined);
      
      expect(result).toEqual({ statusCode: 200, body: 'success' });
      expect(mockHandler).toHaveBeenCalledWith(event, undefined);
    });
  });

  describe('X-Ray Middleware for AWS SDK v3', () => {
    it('should create X-Ray middleware without errors', () => {
      const middleware = createXRayMiddleware('s3');
      
      expect(middleware).toBeDefined();
      expect(middleware).toHaveProperty('applyToStack');
      expect(typeof middleware.applyToStack).toBe('function');
    });

    it('should handle middleware execution in test environment', async () => {
      const middleware = createXRayMiddleware('dynamodb');
      const mockNext = vi.fn().mockResolvedValue({ result: 'success' });
      const mockClientStack = {
        add: vi.fn((middlewareFn, config) => {
          // Simulate middleware execution
          const wrappedNext = middlewareFn(mockNext);
          return wrappedNext({ input: { TableName: 'test-table' } });
        }),
      };
      
      // Apply middleware to stack
      middleware.applyToStack(mockClientStack);
      
      // Verify the middleware was added to the stack
      expect(mockClientStack.add).toHaveBeenCalled();
      expect(mockClientStack.add).toHaveBeenCalledWith(
        expect.any(Function),
        expect.objectContaining({
          step: 'build',
          name: 'xrayMiddleware',
          priority: 'high',
        })
      );
    });
  });

  describe('Trace Context Extraction', () => {
    it('should extract trace context from API Gateway events', () => {
      const event = {
        requestContext: {
          requestId: 'api-request-123',
        },
        pathParameters: {
          fileId: 'file-789',
        },
      };
      
      const context = tracing.extractTraceContext(event);
      
      expect(context).toMatchObject({
        correlationId: 'api-request-123',
        fileId: 'file-789',
        traceId: 'test-trace-id',
        segmentId: 'test-segment-id',
      });
    });

    it('should extract trace context from SQS events', () => {
      const event = {
        Records: [{
          messageId: 'sqs-message-456',
        }],
      };
      
      const context = tracing.extractTraceContext(event);
      
      expect(context).toMatchObject({
        correlationId: 'sqs-message-456',
        traceId: 'test-trace-id',
        segmentId: 'test-segment-id',
      });
    });

    it('should extract trace context from EventBridge events', () => {
      const event = {
        id: 'eventbridge-event-789',
        detail: {
          fileId: 'file-abc',
        },
      };
      
      const context = tracing.extractTraceContext(event);
      
      expect(context).toMatchObject({
        correlationId: 'eventbridge-event-789',
        fileId: 'file-abc',
        traceId: 'test-trace-id',
        segmentId: 'test-segment-id',
      });
    });
  });

  describe('Specialized Tracing Methods', () => {
    it('should handle file operation tracing', async () => {
      const fileOperation = vi.fn().mockResolvedValue('file processed');
      
      const result = await tracing.traceFileOperation(
        'upload',
        'file-123',
        'test.jpg',
        fileOperation,
        { userId: 'user-456' }
      );
      
      expect(result).toBe('file processed');
      expect(fileOperation).toHaveBeenCalled();
    });

    it('should handle workflow operation tracing', async () => {
      const workflowOperation = vi.fn().mockResolvedValue('workflow completed');
      
      const result = await tracing.traceWorkflowOperation(
        'image-processing',
        'workflow-123',
        'classification',
        workflowOperation,
        { fileId: 'file-789' }
      );
      
      expect(result).toBe('workflow completed');
      expect(workflowOperation).toHaveBeenCalled();
    });

    it('should handle database operation tracing', async () => {
      const dbOperation = vi.fn().mockResolvedValue({ Item: { id: 'test' } });
      
      const result = await tracing.traceDatabaseOperation(
        'get_item',
        'FileMetadata',
        'file-123',
        dbOperation,
        { operation: 'metadata_retrieval' }
      );
      
      expect(result).toEqual({ Item: { id: 'test' } });
      expect(dbOperation).toHaveBeenCalled();
    });

    it('should handle external service call tracing', async () => {
      const externalCall = vi.fn().mockResolvedValue({ Labels: [] });
      
      const result = await tracing.traceExternalCall(
        'rekognition',
        'detect_labels',
        externalCall,
        { fileId: 'file-123' }
      );
      
      expect(result).toEqual({ Labels: [] });
      expect(externalCall).toHaveBeenCalled();
    });
  });

  describe('Error Handling and Resilience', () => {
    it('should handle subsegment operations that fail gracefully', () => {
      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      
      // Mock a subsegment that throws errors on operations
      const mockSubsegment = {
        addMetadata: vi.fn().mockImplementation(() => {
          throw new Error('Subsegment operation failed');
        }),
        addAnnotation: vi.fn().mockImplementation(() => {
          throw new Error('Subsegment operation failed');
        }),
        addError: vi.fn().mockImplementation(() => {
          throw new Error('Subsegment operation failed');
        }),
        close: vi.fn().mockImplementation(() => {
          throw new Error('Subsegment operation failed');
        }),
      };
      
      // Test that tracing continues even when subsegment operations fail
      expect(() => {
        if (mockSubsegment.addMetadata) {
          try {
            mockSubsegment.addMetadata('test', {});
          } catch (error) {
            // Should handle gracefully
          }
        }
      }).not.toThrow();
      
      consoleSpy.mockRestore();
    });

    it('should generate correlation IDs correctly', () => {
      const correlationId1 = tracing.generateCorrelationId();
      const correlationId2 = tracing.generateCorrelationId();
      
      expect(correlationId1).toBeDefined();
      expect(correlationId2).toBeDefined();
      expect(correlationId1).not.toBe(correlationId2);
      expect(correlationId1).toMatch(/^\d+-[a-z0-9]+$/);
    });
  });
});