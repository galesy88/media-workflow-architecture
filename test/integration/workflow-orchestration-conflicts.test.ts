/**
 * Focused tests for workflow orchestration conflicts
 * Tests the specific fixes for concurrent workflow execution without state conflicts
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';

// Mock AWS SDK clients with proper initialization
const mockSFNClient = {
  send: vi.fn()
};

const mockDynamoClient = {
  send: vi.fn()
};

const mockEventBridgeClient = {
  send: vi.fn()
};

// Mock the AWS SDK modules before importing the classes
vi.mock('@aws-sdk/client-sfn', () => ({
  SFNClient: vi.fn(() => mockSFNClient),
  StartExecutionCommand: vi.fn((params) => ({ constructor: { name: 'StartExecutionCommand' }, ...params })),
  DescribeExecutionCommand: vi.fn((params) => ({ constructor: { name: 'DescribeExecutionCommand' }, ...params })),
  StopExecutionCommand: vi.fn((params) => ({ constructor: { name: 'StopExecutionCommand' }, ...params })),
  ListExecutionsCommand: vi.fn((params) => ({ constructor: { name: 'ListExecutionsCommand' }, ...params })),
  ExecutionStatus: {
    RUNNING: 'RUNNING',
    SUCCEEDED: 'SUCCEEDED',
    FAILED: 'FAILED',
    TIMED_OUT: 'TIMED_OUT',
    ABORTED: 'ABORTED'
  }
}));

vi.mock('@aws-sdk/client-dynamodb', () => ({
  DynamoDBClient: vi.fn(() => mockDynamoClient)
}));

vi.mock('@aws-sdk/lib-dynamodb', () => ({
  DynamoDBDocumentClient: {
    from: vi.fn(() => mockDynamoClient)
  },
  PutCommand: vi.fn((params) => ({ constructor: { name: 'PutCommand' }, ...params })),
  GetCommand: vi.fn((params) => ({ constructor: { name: 'GetCommand' }, ...params })),
  UpdateCommand: vi.fn((params) => ({ constructor: { name: 'UpdateCommand' }, ...params })),
  DeleteCommand: vi.fn((params) => ({ constructor: { name: 'DeleteCommand' }, ...params }))
}));

vi.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: vi.fn(() => mockEventBridgeClient),
  PutEventsCommand: vi.fn((params) => ({ constructor: { name: 'PutEventsCommand' }, ...params }))
}));

// Import the classes after mocking
import { WorkflowOrchestrator, WorkflowInput } from '../../src/utils/workflow-orchestrator';

describe('Workflow Orchestration Conflicts', () => {
  let orchestrator: WorkflowOrchestrator;
  
  const stateMachineArns = {
    'image-processing-workflow': 'arn:aws:states:us-east-1:123456789012:stateMachine:ImageProcessing',
    'video-processing-workflow': 'arn:aws:states:us-east-1:123456789012:stateMachine:VideoProcessing',
    'document-processing-workflow': 'arn:aws:states:us-east-1:123456789012:stateMachine:DocumentProcessing',
    'generic-processing-workflow': 'arn:aws:states:us-east-1:123456789012:stateMachine:GenericProcessing'
  };

  beforeEach(() => {
    vi.clearAllMocks();
    
    orchestrator = new WorkflowOrchestrator(
      'us-east-1',
      'test-event-bus',
      stateMachineArns,
      'test-workflow-table',
      'test-lock-table'
    );

    // Setup default mock responses for Step Functions
    mockSFNClient.send.mockImplementation((command) => {
      const commandName = command.constructor.name;
      
      switch (commandName) {
        case 'StartExecutionCommand':
          return Promise.resolve({
            executionArn: 'arn:aws:states:us-east-1:123456789012:execution:test:test-execution',
            startDate: new Date()
          });
        case 'DescribeExecutionCommand':
          return Promise.resolve({
            name: 'test-execution',
            stateMachineArn: stateMachineArns['image-processing-workflow'],
            status: 'SUCCEEDED',
            startDate: new Date(),
            stopDate: new Date(),
            input: JSON.stringify({ fileId: 'test-file-123' }),
            output: JSON.stringify({ status: 'completed' })
          });
        case 'StopExecutionCommand':
          return Promise.resolve({});
        case 'ListExecutionsCommand':
          return Promise.resolve({ executions: [] });
        default:
          return Promise.resolve({
            executionArn: 'arn:aws:states:us-east-1:123456789012:execution:test:test-execution',
            name: 'test-execution',
            stateMachineArn: stateMachineArns['image-processing-workflow'],
            status: 'SUCCEEDED',
            startDate: new Date(),
            input: JSON.stringify({ fileId: 'test-file-123' }),
            output: JSON.stringify({ status: 'completed' })
          });
      }
    });

    // Setup default mock responses for DynamoDB - prevent ResourceNotFoundException
    mockDynamoClient.send.mockImplementation((command) => {
      const commandName = command.constructor.name;
      
      switch (commandName) {
        case 'PutCommand':
          // Simulate successful put operations (for locks and workflow state)
          return Promise.resolve({});
        case 'GetCommand':
          // Return null for lock checks (no existing lock) by default
          // This prevents ResourceNotFoundException
          return Promise.resolve({ Item: null });
        case 'UpdateCommand':
          // Simulate successful workflow state updates
          return Promise.resolve({
            Attributes: {
              workflowId: 'test-workflow-123',
              fileId: 'test-file-123',
              status: 'running',
              lastUpdatedAt: new Date().toISOString(),
              steps: [
                { stepName: 'classify', status: 'succeeded', attempts: 0 },
                { stepName: 'update-metadata', status: 'running', attempts: 0 }
              ]
            }
          });
        case 'DeleteCommand':
          // Simulate successful delete operations (for lock cleanup)
          return Promise.resolve({});
        default:
          // Default response to prevent any unhandled command errors
          return Promise.resolve({});
      }
    });

    // Setup default mock responses for EventBridge
    mockEventBridgeClient.send.mockImplementation((command) => {
      const commandName = command.constructor.name;
      
      switch (commandName) {
        case 'PutEventsCommand':
          return Promise.resolve({
            FailedEntryCount: 0,
            Entries: [{ EventId: 'test-event-id' }]
          });
        default:
          return Promise.resolve({});
      }
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe('Concurrent Workflow Execution', () => {
    it('should handle concurrent workflow executions without conflicts', async () => {
      const fileId = randomUUID();
      const workflowInput: WorkflowInput = {
        fileId,
        fileName: 'test-image.jpg',
        mediaType: 'image',
        bucketName: 'test-bucket',
        objectKey: `uploads/${fileId}/test-image.jpg`,
        metadata: {
          id: fileId,
          originalName: 'test-image.jpg',
          size: 1024000,
          mimeType: 'image/jpeg',
          mediaType: 'image' as any,
          format: 'jpeg',
          uploadedAt: new Date(),
          uploadedBy: 'test-user',
          checksum: 'test-checksum',
          s3Key: `uploads/${fileId}/test-image.jpg`,
          s3Bucket: 'test-bucket'
        }
      };

      // Start multiple workflows concurrently for the same file
      const workflowPromises = Array.from({ length: 3 }, () => 
        orchestrator.startWorkflow(workflowInput)
      );

      const results = await Promise.allSettled(workflowPromises);

      // Only one workflow should succeed, others should fail with conflict error
      const successful = results.filter(r => r.status === 'fulfilled').length;
      const failed = results.filter(r => r.status === 'rejected').length;

      expect(successful).toBe(1); // Only one workflow should succeed
      expect(failed).toBe(2); // Two should fail due to conflicts

      // Check that failed workflows have appropriate error messages
      const rejectedResults = results.filter(r => r.status === 'rejected') as PromiseRejectedResult[];
      rejectedResults.forEach(result => {
        expect(result.reason.message).toMatch(/already being processed|Unable to acquire lock/);
      });
    });

    it('should handle concurrent workflows for different files without conflicts', async () => {
      const fileIds = Array.from({ length: 3 }, () => randomUUID());
      
      const workflowPromises = fileIds.map(fileId => {
        const workflowInput: WorkflowInput = {
          fileId,
          fileName: `test-image-${fileId}.jpg`,
          mediaType: 'image',
          bucketName: 'test-bucket',
          objectKey: `uploads/${fileId}/test-image.jpg`,
          metadata: {
            id: fileId,
            originalName: `test-image-${fileId}.jpg`,
            size: 1024000,
            mimeType: 'image/jpeg',
            mediaType: 'image' as any,
            format: 'jpeg',
            uploadedAt: new Date(),
            uploadedBy: 'test-user',
            checksum: `test-checksum-${fileId}`,
            s3Key: `uploads/${fileId}/test-image.jpg`,
            s3Bucket: 'test-bucket'
          }
        };
        
        return orchestrator.startWorkflow(workflowInput);
      });

      const results = await Promise.allSettled(workflowPromises);

      // All workflows should succeed since they're for different files
      const successful = results.filter(r => r.status === 'fulfilled').length;
      const failed = results.filter(r => r.status === 'rejected').length;

      expect(successful).toBe(3); // All workflows should succeed
      expect(failed).toBe(0); // No conflicts expected
    });

    it('should handle workflow isolation with proper lock management', async () => {
      const fileId = randomUUID();
      
      // Mock lock acquisition to simulate existing lock
      let lockCallCount = 0;
      mockDynamoClient.send.mockImplementation((command) => {
        const commandName = command.constructor.name;
        
        if (commandName === 'PutCommand') {
          lockCallCount++;
          if (lockCallCount === 1) {
            // First call succeeds (acquires lock)
            return Promise.resolve({});
          } else {
            // Subsequent calls fail (lock already held)
            const error = new Error('ConditionalCheckFailedException');
            error.name = 'ConditionalCheckFailedException';
            throw error;
          }
        }
        
        if (commandName === 'GetCommand') {
          if (lockCallCount > 0) {
            // Return existing lock
            return Promise.resolve({
              Item: {
                resourceId: fileId,
                workflowId: 'existing-workflow',
                lockedAt: Date.now(),
                expiresAt: Date.now() + 300000
              }
            });
          }
          return Promise.resolve({ Item: null });
        }
        
        return Promise.resolve({});
      });

      const workflowInput: WorkflowInput = {
        fileId,
        fileName: 'test-image.jpg',
        mediaType: 'image',
        bucketName: 'test-bucket',
        objectKey: `uploads/${fileId}/test-image.jpg`,
        metadata: {
          fileId,
          originalName: 'test-image.jpg',
          size: 1024000,
          mimeType: 'image/jpeg',
          mediaType: 'image',
          format: 'jpeg',
          uploadedAt: new Date().toISOString(),
          uploadedBy: 'test-user',
          checksum: 'test-checksum',
          s3Key: `uploads/${fileId}/test-image.jpg`,
          s3Bucket: 'test-bucket',
          storageClass: 'STANDARD',
          status: 'uploaded',
          version: 1
        }
      };

      // First workflow should succeed
      const firstWorkflow = await orchestrator.startWorkflow(workflowInput);
      expect(firstWorkflow).toBeDefined();

      // Second workflow should fail due to lock conflict
      await expect(orchestrator.startWorkflow(workflowInput))
        .rejects.toThrow(/already being processed|Unable to acquire lock/);
    });

    it('should handle workflow retry mechanism with exponential backoff', async () => {
      const fileId = randomUUID();
      
      // Mock lock acquisition to fail initially then succeed
      let lockAttempts = 0;
      mockDynamoClient.send.mockImplementation((command) => {
        const commandName = command.constructor.name;
        
        if (commandName === 'PutCommand') {
          lockAttempts++;
          if (lockAttempts <= 2) {
            // First two attempts fail
            const error = new Error('ConditionalCheckFailedException');
            error.name = 'ConditionalCheckFailedException';
            throw error;
          } else {
            // Third attempt succeeds
            return Promise.resolve({});
          }
        }
        
        if (commandName === 'GetCommand') {
          if (lockAttempts <= 2) {
            // Return expired lock that can be cleaned up
            return Promise.resolve({
              Item: {
                resourceId: fileId,
                workflowId: 'expired-workflow',
                lockedAt: Date.now() - 400000,
                expiresAt: Date.now() - 100000 // Expired
              }
            });
          }
          return Promise.resolve({ Item: null });
        }
        
        return Promise.resolve({});
      });

      const workflowInput: WorkflowInput = {
        fileId,
        fileName: 'test-image.jpg',
        mediaType: 'image',
        bucketName: 'test-bucket',
        objectKey: `uploads/${fileId}/test-image.jpg`,
        metadata: {
          fileId,
          originalName: 'test-image.jpg',
          size: 1024000,
          mimeType: 'image/jpeg',
          mediaType: 'image',
          format: 'jpeg',
          uploadedAt: new Date().toISOString(),
          uploadedBy: 'test-user',
          checksum: 'test-checksum',
          s3Key: `uploads/${fileId}/test-image.jpg`,
          s3Bucket: 'test-bucket',
          storageClass: 'STANDARD',
          status: 'uploaded',
          version: 1
        }
      };

      // Should eventually succeed after retries
      const result = await orchestrator.startWorkflow(workflowInput);
      expect(result).toBeDefined();
      expect(lockAttempts).toBe(3); // Should have retried 3 times
    });
  });

  describe('Step Execution Tracking', () => {
    it('should handle step completion with proper verification', async () => {
      const workflowId = 'test-workflow-123';
      const stepName = 'classify';
      const result = { classification: 'image', confidence: 0.95 };

      // Mock workflow state retrieval with proper structure
      mockDynamoClient.send.mockImplementation((command) => {
        const commandName = command.constructor.name;
        
        if (commandName === 'GetCommand') {
          return Promise.resolve({
            Item: {
              workflowId,
              fileId: 'test-file-123',
              workflowType: 'image-processing-workflow',
              status: 'running',
              currentStep: 0,
              steps: [
                { stepName: 'classify', status: 'running', attempts: 0 },
                { stepName: 'update-metadata', status: 'pending', attempts: 0 },
                { stepName: 'process-image', status: 'pending', attempts: 0 },
                { stepName: 'workflow-complete', status: 'pending', attempts: 0 }
              ],
              context: {},
              startedAt: new Date().toISOString(),
              lastUpdatedAt: new Date().toISOString()
            }
          });
        }
        
        if (commandName === 'UpdateCommand') {
          return Promise.resolve({
            Attributes: {
              workflowId,
              fileId: 'test-file-123',
              workflowType: 'image-processing-workflow',
              status: 'running',
              currentStep: 1,
              steps: [
                { stepName: 'classify', status: 'succeeded', attempts: 0, result },
                { stepName: 'update-metadata', status: 'pending', attempts: 0 },
                { stepName: 'process-image', status: 'pending', attempts: 0 },
                { stepName: 'workflow-complete', status: 'pending', attempts: 0 }
              ],
              lastUpdatedAt: new Date().toISOString()
            }
          });
        }
        
        return Promise.resolve({});
      });

      // Should complete step successfully
      await expect(orchestrator.handleStepCompletion(workflowId, stepName, result))
        .resolves.toBeUndefined();

      // Verify DynamoDB operations were called
      expect(mockDynamoClient.send).toHaveBeenCalled();
      
      // Check that GetCommand was called to retrieve workflow state
      const getCalls = mockDynamoClient.send.mock.calls.filter(call => 
        call[0].constructor.name === 'GetCommand'
      );
      expect(getCalls.length).toBeGreaterThan(0);
    });

    it('should prevent duplicate step completion updates', async () => {
      const workflowId = 'test-workflow-123';
      const stepName = 'classify';
      const result = { classification: 'image', confidence: 0.95 };

      // Mock workflow state with already completed step
      mockDynamoClient.send.mockImplementation((command) => {
        const commandName = command.constructor.name;
        
        if (commandName === 'GetCommand') {
          return Promise.resolve({
            Item: {
              workflowId,
              fileId: 'test-file-123',
              workflowType: 'image-processing-workflow',
              status: 'running',
              currentStep: 1,
              steps: [
                { stepName: 'classify', status: 'succeeded', attempts: 0, result },
                { stepName: 'update-metadata', status: 'running', attempts: 0 },
                { stepName: 'process-image', status: 'pending', attempts: 0 },
                { stepName: 'workflow-complete', status: 'pending', attempts: 0 }
              ],
              context: {},
              startedAt: new Date().toISOString(),
              lastUpdatedAt: new Date().toISOString()
            }
          });
        }
        
        return Promise.resolve({});
      });

      // Should handle duplicate completion gracefully
      await expect(orchestrator.handleStepCompletion(workflowId, stepName, result))
        .resolves.toBeUndefined();

      // Should not call UpdateCommand since step is already completed
      const updateCalls = mockDynamoClient.send.mock.calls.filter(call => 
        call[0].constructor.name === 'UpdateCommand'
      );
      expect(updateCalls).toHaveLength(0);
    });
  });

  describe('Workflow Completion Detection', () => {
    it('should properly detect workflow completion', async () => {
      const executionArn = 'arn:aws:states:us-east-1:123456789012:execution:test:test-execution';
      const output = {
        fileId: 'test-file-123',
        status: 'completed' as const,
        processedFiles: ['processed/test-file-123/resized.jpg'],
        errors: [],
        processingTime: 5000
      };

      // Mock execution status retrieval with proper response structure
      mockSFNClient.send.mockImplementation((command) => {
        const commandName = command.constructor.name;
        
        if (commandName === 'DescribeExecutionCommand') {
          return Promise.resolve({
            name: 'test-execution',
            stateMachineArn: stateMachineArns['image-processing-workflow'],
            status: 'SUCCEEDED',
            startDate: new Date(),
            stopDate: new Date(),
            input: JSON.stringify({ fileId: 'test-file-123' }),
            output: JSON.stringify(output)
          });
        }
        
        return Promise.resolve({
          executionArn: 'arn:aws:states:us-east-1:123456789012:execution:test:test-execution'
        });
      });

      // Mock workflow state retrieval and updates
      mockDynamoClient.send.mockImplementation((command) => {
        const commandName = command.constructor.name;
        
        if (commandName === 'GetCommand') {
          return Promise.resolve({
            Item: {
              workflowId: 'test-execution',
              fileId: 'test-file-123',
              workflowType: 'image-processing-workflow',
              status: 'running',
              currentStep: 2,
              steps: [
                { stepName: 'classify', status: 'succeeded', attempts: 0 },
                { stepName: 'update-metadata', status: 'succeeded', attempts: 0 },
                { stepName: 'process-image', status: 'running', attempts: 0 },
                { stepName: 'workflow-complete', status: 'pending', attempts: 0 }
              ],
              context: {},
              startedAt: new Date().toISOString(),
              lastUpdatedAt: new Date().toISOString()
            }
          });
        }
        
        if (commandName === 'UpdateCommand') {
          return Promise.resolve({
            Attributes: {
              workflowId: 'test-execution',
              fileId: 'test-file-123',
              status: 'completed',
              lastUpdatedAt: new Date().toISOString()
            }
          });
        }
        
        return Promise.resolve({});
      });

      // Should handle completion successfully
      await expect(orchestrator.handleWorkflowCompletion(executionArn, output))
        .resolves.toBeUndefined();

      // Verify workflow completion event was published
      expect(mockEventBridgeClient.send).toHaveBeenCalled();
    });
  });
});