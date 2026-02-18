/**
 * Workflow Orchestrator Service
 * Manages Step Functions state machines for media processing workflows
 */

import { 
  SFNClient, 
  StartExecutionCommand, 
  DescribeExecutionCommand, 
  StopExecutionCommand,
  ListExecutionsCommand,
  ExecutionStatus
} from '@aws-sdk/client-sfn';
import { WorkflowExecution, WorkflowExecutionStatus } from '../types/workflow';
import { FileMetadata } from '../types/media';
import { EventPublisher, WorkflowEvent, BaseMediaWorkflowEvent } from '../types/events';

export interface WorkflowInput {
  fileId: string;
  fileName: string;
  mediaType: string;
  bucketName: string;
  objectKey: string;
  metadata: FileMetadata;
  processingRequests?: ProcessingRequest[];
}

export interface ProcessingRequest {
  type: 'resize' | 'crop' | 'convert' | 'trim' | 'thumbnail' | 'extract';
  parameters: Record<string, any>;
  priority?: number;
}

export interface WorkflowOutput {
  fileId: string;
  status: 'completed' | 'failed';
  processedFiles?: string[];
  errors?: string[];
  processingTime: number;
}

// Additional types for workflow execution logic
export interface WorkflowStepResult {
  stepName: string;
  stepType: string;
  status: 'succeeded' | 'failed';
  result?: any;
  error?: string;
  processingTime: number;
  startedAt: string;
  completedAt: string;
}

export interface WorkflowStepEvent extends BaseMediaWorkflowEvent {
  eventType: 'workflow.step.started' | 'workflow.step.completed' | 'workflow.step.failed';
  stepName: string;
  stepType: string;
  result?: WorkflowStepResult;
  error?: string;
}

export interface WorkflowCondition {
  expression: string;
  operator: 'equals' | 'not_equals' | 'greater_than' | 'less_than' | 'contains' | 'exists';
  value: any;
  trueStep: string;
  falseStep: string;
}

export interface ParallelStepDefinition {
  name?: string;
  type: 'processing' | 'validation' | 'notification';
  operation: string;
  parameters: Record<string, any>;
}

/**
 * Workflow Isolation Manager
 * Ensures concurrent workflows don't interfere with each other
 */
export class WorkflowIsolationManager {
  private dynamoClient: any;
  private lockTableName: string;
  private lockTimeout: number;

  constructor(lockTableName: string = 'WorkflowLocks', lockTimeoutMs: number = 300000) {
    this.lockTableName = lockTableName;
    this.lockTimeout = lockTimeoutMs; // 5 minutes default

    // Initialize DynamoDB client
    const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
    const { DynamoDBDocumentClient } = require('@aws-sdk/lib-dynamodb');
    
    const client = new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' });
    this.dynamoClient = DynamoDBDocumentClient.from(client);
  }

  /**
   * Acquire a lock for a specific resource (e.g., fileId) with enhanced conflict resolution
   */
  async acquireLock(resourceId: string, workflowId: string): Promise<boolean> {
    const { PutCommand } = require('@aws-sdk/lib-dynamodb');
    const lockExpiry = Date.now() + this.lockTimeout;

    try {
      await this.dynamoClient.send(new PutCommand({
        TableName: this.lockTableName,
        Item: {
          resourceId,
          workflowId,
          lockedAt: Date.now(),
          expiresAt: lockExpiry,
          ttl: Math.floor(lockExpiry / 1000), // DynamoDB TTL
          lockVersion: 1 // Add versioning for better conflict detection
        },
        ConditionExpression: 'attribute_not_exists(resourceId) OR expiresAt < :now OR workflowId = :workflowId',
        ExpressionAttributeValues: {
          ':now': Date.now(),
          ':workflowId': workflowId // Allow same workflow to re-acquire lock
        }
      }));
      return true;
    } catch (error) {
      if ((error as any).name === 'ConditionalCheckFailedException') {
        // Check if lock is held by a stale workflow
        const lockStatus = await this.isLocked(resourceId);
        if (lockStatus.locked && lockStatus.workflowId) {
          // Try to verify if the holding workflow is still active
          // This would require integration with workflow state manager
          console.log(`Lock acquisition failed for ${resourceId}, held by ${lockStatus.workflowId}`);
        }
        return false; // Lock already held
      }
      throw error;
    }
  }

  /**
   * Release a lock for a specific resource
   */
  async releaseLock(resourceId: string, workflowId: string): Promise<void> {
    const { DeleteCommand } = require('@aws-sdk/lib-dynamodb');

    try {
      await this.dynamoClient.send(new DeleteCommand({
        TableName: this.lockTableName,
        Key: { resourceId },
        ConditionExpression: 'workflowId = :workflowId',
        ExpressionAttributeValues: {
          ':workflowId': workflowId
        }
      }));
    } catch (error) {
      if ((error as any).name !== 'ConditionalCheckFailedException') {
        console.error(`Error releasing lock for ${resourceId}:`, error);
      }
      // Don't throw error for lock release failures
    }
  }

  /**
   * Check if a resource is locked
   */
  async isLocked(resourceId: string): Promise<{ locked: boolean; workflowId?: string }> {
    const { GetCommand } = require('@aws-sdk/lib-dynamodb');

    try {
      const result = await this.dynamoClient.send(new GetCommand({
        TableName: this.lockTableName,
        Key: { resourceId }
      }));

      if (!result.Item) {
        return { locked: false };
      }

      // Check if lock has expired
      if (result.Item.expiresAt < Date.now()) {
        // Clean up expired lock
        await this.releaseLock(resourceId, result.Item.workflowId);
        return { locked: false };
      }

      return { locked: true, workflowId: result.Item.workflowId };
    } catch (error) {
      console.error(`Error checking lock for ${resourceId}:`, error);
      return { locked: false };
    }
  }
}
/**
 * Workflow State Manager
 * Manages workflow state and step coordination using DynamoDB for persistence
 */
export class WorkflowStateManager {
  private eventPublisher: EventPublisher;
  private dynamoClient: any;
  private workflowTableName: string;

  constructor(eventBusName: string, workflowTableName: string = 'WorkflowExecutions') {
    this.eventPublisher = new EventPublisher(eventBusName);
    this.workflowTableName = workflowTableName;
    
    // Initialize DynamoDB client
    const { DynamoDBClient } = require('@aws-sdk/client-dynamodb');
    const { DynamoDBDocumentClient, PutCommand, GetCommand, UpdateCommand } = require('@aws-sdk/lib-dynamodb');
    
    const client = new DynamoDBClient({ region: process.env.AWS_REGION || 'us-east-1' });
    this.dynamoClient = DynamoDBDocumentClient.from(client);
  }

  /**
   * Initialize workflow state
   */
  async initializeWorkflow(
    workflowId: string,
    fileId: string,
    workflowType: string,
    steps: string[]
  ): Promise<WorkflowState> {
    const workflowState: WorkflowState = {
      workflowId,
      fileId,
      workflowType,
      status: 'running',
      currentStep: 0,
      steps: steps.map(stepName => ({
        stepName,
        status: 'pending',
        attempts: 0
      })),
      context: {},
      startedAt: new Date().toISOString(),
      lastUpdatedAt: new Date().toISOString()
    };

    // Store workflow state in DynamoDB for persistence and isolation
    const { PutCommand } = require('@aws-sdk/lib-dynamodb');
    try {
      await this.dynamoClient.send(new PutCommand({
        TableName: this.workflowTableName,
        Item: {
          workflowId,
          fileId,
          workflowType,
          status: 'running',
          currentStep: 0,
          steps: workflowState.steps,
          context: {},
          startedAt: workflowState.startedAt,
          lastUpdatedAt: workflowState.lastUpdatedAt,
          // Add TTL for automatic cleanup (30 days)
          ttl: Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60)
        },
        // Prevent overwriting existing workflows
        ConditionExpression: 'attribute_not_exists(workflowId)'
      }));
    } catch (error) {
      if ((error as any).name === 'ConditionalCheckFailedException') {
        throw new Error(`Workflow ${workflowId} already exists`);
      }
      throw error;
    }

    // Publish workflow initialized event
    await this.publishWorkflowStateEvent({
      eventType: 'workflow.state.initialized',
      fileId,
      workflowId,
      workflowType,
      currentStep: workflowState.steps[0]?.stepName || 'none',
      timestamp: new Date().toISOString(),
      source: 'workflow-state-manager'
    });

    return workflowState;
  }

  /**
   * Update step status with enhanced concurrency control
   */
  async updateStepStatus(
    workflowId: string,
    stepName: string,
    status: 'pending' | 'running' | 'succeeded' | 'failed',
    result?: any,
    error?: string
  ): Promise<WorkflowState | null> {
    const maxRetries = 3;
    let retryCount = 0;
    
    while (retryCount < maxRetries) {
      try {
        // Get current workflow state from DynamoDB with consistent read
        const workflowState = await this.getWorkflowState(workflowId);
        if (!workflowState) {
          return null;
        }

        const stepIndex = workflowState.steps.findIndex(step => step.stepName === stepName);
        if (stepIndex === -1) {
          console.warn(`Step ${stepName} not found in workflow ${workflowId}`);
          return null;
        }

        // Prevent duplicate updates for the same step status
        if (workflowState.steps[stepIndex].status === status && status !== 'running') {
          console.log(`Step ${stepName} already has status ${status}, skipping update`);
          return workflowState;
        }

        // Create updated workflow state
        const updatedWorkflowState = { ...workflowState };
        const currentTimestamp = new Date().toISOString();
        
        // Update step status with proper tracking
        updatedWorkflowState.steps[stepIndex] = {
          ...updatedWorkflowState.steps[stepIndex],
          status,
          result,
          error,
          updatedAt: currentTimestamp,
          ...(status === 'running' && { startedAt: currentTimestamp }),
          ...(status === 'succeeded' || status === 'failed' ? { completedAt: currentTimestamp } : {})
        };
        
        updatedWorkflowState.lastUpdatedAt = currentTimestamp;

        // Update workflow status based on step results with proper completion detection
        if (status === 'failed') {
          updatedWorkflowState.status = 'failed';
          updatedWorkflowState.completedAt = currentTimestamp;
        } else if (status === 'succeeded') {
          // Check if all steps are completed (more robust completion detection)
          const allCompleted = updatedWorkflowState.steps.every(step => 
            step.status === 'succeeded' || step.status === 'skipped'
          );
          
          if (allCompleted) {
            updatedWorkflowState.status = 'completed';
            updatedWorkflowState.completedAt = currentTimestamp;
          } else {
            // Find next pending step instead of just incrementing
            const nextPendingStepIndex = updatedWorkflowState.steps.findIndex(
              (step, index) => index > stepIndex && step.status === 'pending'
            );
            if (nextPendingStepIndex !== -1) {
              updatedWorkflowState.currentStep = nextPendingStepIndex;
            }
          }
        }

        // Update workflow state in DynamoDB with enhanced optimistic locking
        const { UpdateCommand } = require('@aws-sdk/lib-dynamodb');
        const updateResult = await this.dynamoClient.send(new UpdateCommand({
          TableName: this.workflowTableName,
          Key: { workflowId },
          UpdateExpression: 'SET #status = :status, #currentStep = :currentStep, #steps = :steps, #lastUpdatedAt = :lastUpdatedAt' +
            (updatedWorkflowState.completedAt ? ', #completedAt = :completedAt' : '') +
            ', #version = if_not_exists(#version, :zero) + :one',
          ExpressionAttributeNames: {
            '#status': 'status',
            '#currentStep': 'currentStep',
            '#steps': 'steps',
            '#lastUpdatedAt': 'lastUpdatedAt',
            '#version': 'version',
            ...(updatedWorkflowState.completedAt && { '#completedAt': 'completedAt' })
          },
          ExpressionAttributeValues: {
            ':status': updatedWorkflowState.status,
            ':currentStep': updatedWorkflowState.currentStep,
            ':steps': updatedWorkflowState.steps,
            ':lastUpdatedAt': updatedWorkflowState.lastUpdatedAt,
            ':expectedLastUpdated': workflowState.lastUpdatedAt,
            ':zero': 0,
            ':one': 1,
            ...(updatedWorkflowState.completedAt && { ':completedAt': updatedWorkflowState.completedAt })
          },
          // Enhanced optimistic locking with version check
          ConditionExpression: 'attribute_exists(workflowId) AND #lastUpdatedAt = :expectedLastUpdated',
          ReturnValues: 'ALL_NEW'
        }));

        // Publish workflow state updated event
        await this.publishWorkflowStateEvent({
          eventType: 'workflow.state.updated',
          fileId: updatedWorkflowState.fileId,
          workflowId,
          workflowType: updatedWorkflowState.workflowType,
          currentStep: updatedWorkflowState.steps[updatedWorkflowState.currentStep]?.stepName || 'completed',
          stepStatus: status,
          timestamp: currentTimestamp,
          source: 'workflow-state-manager'
        });

        return updatedWorkflowState;
        
      } catch (error) {
        if ((error as any).name === 'ConditionalCheckFailedException') {
          retryCount++;
          if (retryCount >= maxRetries) {
            throw new Error(`Workflow ${workflowId} update failed after ${maxRetries} attempts due to concurrent modifications`);
          }
          // Exponential backoff with jitter
          const delay = Math.pow(2, retryCount) * 100 + Math.random() * 50;
          await new Promise(resolve => setTimeout(resolve, delay));
          continue;
        }
        throw error;
      }
    }
    
    throw new Error(`Failed to update workflow ${workflowId} after ${maxRetries} attempts`);
  }

  /**
   * Get workflow state
   */
  async getWorkflowState(workflowId: string): Promise<WorkflowState | null> {
    const { GetCommand } = require('@aws-sdk/lib-dynamodb');
    
    try {
      const result = await this.dynamoClient.send(new GetCommand({
        TableName: this.workflowTableName,
        Key: { workflowId }
      }));

      if (!result.Item) {
        return null;
      }

      return {
        workflowId: result.Item.workflowId,
        fileId: result.Item.fileId,
        workflowType: result.Item.workflowType,
        status: result.Item.status,
        currentStep: result.Item.currentStep,
        steps: result.Item.steps,
        context: result.Item.context || {},
        startedAt: result.Item.startedAt,
        completedAt: result.Item.completedAt,
        lastUpdatedAt: result.Item.lastUpdatedAt
      };
    } catch (error) {
      console.error(`Error getting workflow state for ${workflowId}:`, error);
      return null;
    }
  }

  /**
   * Get next step to execute
   */
  async getNextStep(workflowId: string): Promise<WorkflowStepState | null> {
    const workflowState = await this.getWorkflowState(workflowId);
    if (!workflowState || workflowState.status !== 'running') {
      return null;
    }

    const nextStep = workflowState.steps.find(step => step.status === 'pending');
    return nextStep || null;
  }

  /**
   * Add context variable
   */
  async setContextVariable(workflowId: string, key: string, value: any): Promise<void> {
    const { UpdateCommand } = require('@aws-sdk/lib-dynamodb');
    
    try {
      await this.dynamoClient.send(new UpdateCommand({
        TableName: this.workflowTableName,
        Key: { workflowId },
        UpdateExpression: 'SET #context.#key = :value, #lastUpdatedAt = :lastUpdatedAt',
        ExpressionAttributeNames: {
          '#context': 'context',
          '#key': key,
          '#lastUpdatedAt': 'lastUpdatedAt'
        },
        ExpressionAttributeValues: {
          ':value': value,
          ':lastUpdatedAt': new Date().toISOString()
        },
        ConditionExpression: 'attribute_exists(workflowId)'
      }));
    } catch (error) {
      console.error(`Error setting context variable ${key} for workflow ${workflowId}:`, error);
      throw error;
    }
  }

  /**
   * Get context variable
   */
  async getContextVariable(workflowId: string, key: string): Promise<any> {
    const workflowState = await this.getWorkflowState(workflowId);
    return workflowState?.context[key];
  }

  /**
   * Clean up completed workflows
   */
  async cleanupWorkflow(workflowId: string): Promise<void> {
    const { DeleteCommand } = require('@aws-sdk/lib-dynamodb');
    
    try {
      await this.dynamoClient.send(new DeleteCommand({
        TableName: this.workflowTableName,
        Key: { workflowId }
      }));
    } catch (error) {
      console.error(`Error cleaning up workflow ${workflowId}:`, error);
      // Don't throw error for cleanup operations
    }
  }

  /**
   * Publish workflow state event
   */
  private async publishWorkflowStateEvent(event: WorkflowStateEvent): Promise<void> {
    await this.eventPublisher.publishEvent('Workflow State Event', event);
  }
}

// Additional type definitions
export interface WorkflowState {
  workflowId: string;
  fileId: string;
  workflowType: string;
  status: 'running' | 'completed' | 'failed' | 'paused';
  currentStep: number;
  steps: WorkflowStepState[];
  context: Record<string, any>;
  startedAt: string;
  completedAt?: string;
  lastUpdatedAt: string;
}

export interface WorkflowStepState {
  stepName: string;
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped';
  attempts: number;
  result?: any;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  updatedAt?: string;
}

export interface WorkflowStateEvent extends BaseMediaWorkflowEvent {
  eventType: 'workflow.state.initialized' | 'workflow.state.updated' | 'workflow.state.completed';
  workflowId: string;
  workflowType: string;
  currentStep: string;
  stepStatus?: string;
}

export class WorkflowOrchestrator {
  private sfnClient: SFNClient;
  private eventPublisher: EventPublisher;
  private stateMachineArns: Map<string, string>;
  private workflowStateManager: WorkflowStateManager;
  private isolationManager: WorkflowIsolationManager;

  constructor(
    region: string,
    eventBusName: string,
    stateMachineArns: Record<string, string>,
    workflowTableName?: string,
    lockTableName?: string
  ) {
    this.sfnClient = new SFNClient({ region });
    this.eventPublisher = new EventPublisher(eventBusName);
    this.stateMachineArns = new Map(Object.entries(stateMachineArns));
    
    // Use provided table names or fall back to environment variables or defaults
    const finalWorkflowTableName = workflowTableName || process.env.WORKFLOW_TABLE_NAME || 'MediaWorkflow-WorkflowExecutions';
    const finalLockTableName = lockTableName || process.env.WORKFLOW_LOCK_TABLE_NAME || 'MediaWorkflow-WorkflowLocks';
    
    this.workflowStateManager = new WorkflowStateManager(eventBusName, finalWorkflowTableName);
    this.isolationManager = new WorkflowIsolationManager(finalLockTableName);
  }

  /**
   * Start a workflow execution based on media type
   */
  async startWorkflow(input: WorkflowInput): Promise<string> {
    const workflowType = this.determineWorkflowType(input.mediaType);
    const stateMachineArn = this.stateMachineArns.get(workflowType);

    if (!stateMachineArn) {
      throw new Error(`No state machine found for workflow type: ${workflowType}`);
    }

    // Create unique execution name with timestamp and random suffix to prevent conflicts
    const timestamp = Date.now();
    const randomSuffix = Math.random().toString(36).substring(2, 8);
    const executionName = `${input.fileId}-${workflowType}-${timestamp}-${randomSuffix}`;
    
    // Enhanced conflict detection with retry mechanism
    let lockAcquired = false;
    let retryCount = 0;
    const maxRetries = 3;
    
    while (!lockAcquired && retryCount < maxRetries) {
      try {
        // Check if file is already being processed by another workflow
        const lockStatus = await this.isolationManager.isLocked(input.fileId);
        if (lockStatus.locked) {
          // Check if the existing workflow is still active
          const existingWorkflowState = await this.workflowStateManager.getWorkflowState(lockStatus.workflowId!);
          if (existingWorkflowState && existingWorkflowState.status === 'running') {
            throw new Error(`File ${input.fileId} is already being processed by active workflow ${lockStatus.workflowId}`);
          } else {
            // Clean up stale lock if workflow is not running
            await this.isolationManager.releaseLock(input.fileId, lockStatus.workflowId!);
          }
        }

        // Acquire lock for this file with conflict resolution
        lockAcquired = await this.isolationManager.acquireLock(input.fileId, executionName);
        if (!lockAcquired) {
          retryCount++;
          if (retryCount < maxRetries) {
            // Wait with exponential backoff before retry
            await new Promise(resolve => setTimeout(resolve, Math.pow(2, retryCount) * 100));
          }
        }
      } catch (error) {
        if (error instanceof Error && error.message.includes('already being processed by active workflow')) {
          throw error; // Don't retry for active workflow conflicts
        }
        retryCount++;
        if (retryCount >= maxRetries) {
          throw error;
        }
        await new Promise(resolve => setTimeout(resolve, Math.pow(2, retryCount) * 100));
      }
    }
    
    if (!lockAcquired) {
      throw new Error(`Unable to acquire lock for file ${input.fileId} after ${maxRetries} attempts - resource may be under contention`);
    }
    
    try {
      // Initialize workflow state for tracking with enhanced isolation
      await this.workflowStateManager.initializeWorkflow(
        executionName,
        input.fileId,
        workflowType,
        this.getWorkflowSteps(workflowType)
      );

      // Publish workflow started event
      await this.publishWorkflowEvent({
        eventType: 'workflow.started',
        fileId: input.fileId,
        workflowId: executionName,
        workflowType,
        timestamp: new Date().toISOString(),
        source: 'workflow-orchestrator'
      });

      const command = new StartExecutionCommand({
        stateMachineArn,
        name: executionName,
        input: JSON.stringify({
          ...input,
          workflowId: executionName,
          executionName,
          startedAt: new Date().toISOString(),
          isolationKey: `${input.fileId}-${executionName}` // Add isolation key for step functions
        })
      });

      const result = await this.sfnClient.send(command);
      
      if (!result.executionArn) {
        throw new Error('Failed to start workflow execution');
      }

      return result.executionArn;
    } catch (error) {
      // Enhanced cleanup on failure
      try {
        await Promise.all([
          this.isolationManager.releaseLock(input.fileId, executionName),
          this.workflowStateManager.cleanupWorkflow(executionName)
        ]);
      } catch (cleanupError) {
        console.error('Error cleaning up failed workflow:', cleanupError);
      }

      // Publish workflow failed event
      await this.publishWorkflowEvent({
        eventType: 'workflow.failed',
        fileId: input.fileId,
        workflowId: executionName,
        workflowType,
        timestamp: new Date().toISOString(),
        source: 'workflow-orchestrator',
        errorDetails: {
          errorCode: 'WORKFLOW_START_FAILED',
          errorMessage: error instanceof Error ? error.message : 'Unknown error'
        }
      });
      
      throw error;
    }
  }

  /**
   * Get workflow execution status
   */
  async getExecutionStatus(executionArn: string): Promise<WorkflowExecution> {
    const command = new DescribeExecutionCommand({
      executionArn
    });

    const result = await this.sfnClient.send(command);
    
    if (!result.name || !result.stateMachineArn) {
      throw new Error('Invalid execution result');
    }

    const input = result.input ? JSON.parse(result.input) : {};
    const output = result.output ? JSON.parse(result.output) : {};

    return {
      id: result.name,
      workflowId: this.extractWorkflowIdFromArn(result.stateMachineArn),
      fileId: input.fileId || 'unknown',
      status: this.mapExecutionStatus(result.status),
      createdAt: result.startDate || new Date(),
      startedAt: result.startDate,
      completedAt: result.stopDate,
      steps: [], // Step details would need to be extracted from execution history
      context: {
        fileMetadata: input.metadata || {},
        variables: input,
        outputs: output
      },
      error: result.error
    };
  }

  /**
   * Stop a running workflow execution
   */
  async stopExecution(executionArn: string, reason: string = 'Manual stop'): Promise<void> {
    const command = new StopExecutionCommand({
      executionArn,
      error: 'ExecutionStopped',
      cause: reason
    });

    await this.sfnClient.send(command);
  }

  /**
   * List workflow executions for a file
   */
  async listExecutionsForFile(fileId: string, stateMachineArn: string): Promise<WorkflowExecution[]> {
    const command = new ListExecutionsCommand({
      stateMachineArn,
      maxResults: 50
    });

    const result = await this.sfnClient.send(command);
    const executions: WorkflowExecution[] = [];

    if (result.executions) {
      for (const execution of result.executions) {
        if (execution.name?.includes(fileId)) {
          // Note: ExecutionListItem doesn't include input, we'd need DescribeExecution for that
          // For now, we'll use fileId from the parameter
          
          executions.push({
            id: execution.name || 'unknown',
            workflowId: this.extractWorkflowIdFromArn(stateMachineArn),
            fileId: fileId, // Use the fileId parameter since input is not available in list
            status: this.mapExecutionStatus(execution.status),
            createdAt: execution.startDate || new Date(),
            startedAt: execution.startDate,
            completedAt: execution.stopDate,
            steps: [],
            context: {
              fileMetadata: {},
              variables: {},
              outputs: {}
            }
          });
        }
      }
    }

    return executions;
  }

  /**
   * Handle workflow completion callback with enhanced state management
   */
  async handleWorkflowCompletion(executionArn: string, output: WorkflowOutput): Promise<void> {
    const execution = await this.getExecutionStatus(executionArn);
    
    const eventType = output.status === 'completed' ? 'workflow.completed' : 'workflow.failed';
    
    // Enhanced workflow state completion handling
    try {
      if (output.status === 'completed') {
        // Mark all remaining steps as completed and update final status
        const workflowState = await this.workflowStateManager.getWorkflowState(execution.id);
        if (workflowState) {
          // Complete any pending steps
          for (const step of workflowState.steps) {
            if (step.status === 'pending' || step.status === 'running') {
              await this.workflowStateManager.updateStepStatus(
                execution.id,
                step.stepName,
                'succeeded',
                { completedByWorkflow: true }
              );
            }
          }
        }
        
        // Final completion update
        await this.workflowStateManager.updateStepStatus(
          execution.id,
          'workflow-complete',
          'succeeded',
          output
        );
      } else {
        // Handle failure case
        await this.workflowStateManager.updateStepStatus(
          execution.id,
          'workflow-complete',
          'failed',
          undefined,
          output.errors?.join(', ')
        );
      }
    } catch (error) {
      console.error(`Error updating workflow completion status for ${execution.id}:`, error);
      // Don't throw error to avoid breaking the completion flow
    }
    
    // Publish workflow completion event
    await this.publishWorkflowEvent({
      eventType,
      fileId: execution.fileId,
      workflowId: execution.id,
      workflowType: execution.workflowId,
      timestamp: new Date().toISOString(),
      source: 'workflow-orchestrator',
      errorDetails: output.status === 'failed' && output.errors ? {
        errorCode: 'WORKFLOW_EXECUTION_FAILED',
        errorMessage: output.errors.join(', ')
      } : undefined
    });

    // Enhanced cleanup with proper sequencing
    try {
      // Release lock first
      await this.isolationManager.releaseLock(execution.fileId, execution.id);
      
      // Delay cleanup to allow for any final processing and event propagation
      setTimeout(async () => {
        try {
          await this.workflowStateManager.cleanupWorkflow(execution.id);
        } catch (error) {
          console.error(`Error cleaning up completed workflow ${execution.id}:`, error);
        }
      }, 60000); // 1 minute delay
    } catch (error) {
      console.error(`Error releasing lock for workflow ${execution.id}:`, error);
    }
  }

  /**
   * Get workflow steps for a given workflow type with proper completion tracking
   */
  private getWorkflowSteps(workflowType: string): string[] {
    switch (workflowType) {
      case 'image-processing-workflow':
        return ['classify', 'update-metadata', 'process-image', 'workflow-complete'];
      case 'video-processing-workflow':
        return ['classify', 'update-metadata', 'process-video', 'generate-thumbnail', 'workflow-complete'];
      case 'document-processing-workflow':
        return ['classify-and-extract', 'update-metadata', 'process-document', 'workflow-complete'];
      case 'generic-processing-workflow':
        return ['classify', 'update-metadata', 'workflow-complete'];
      default:
        return ['classify', 'workflow-complete'];
    }
  }

  /**
   * Handle workflow step completion with enhanced tracking and verification
   */
  async handleStepCompletion(
    workflowId: string,
    stepName: string,
    result: any,
    error?: string
  ): Promise<void> {
    const status = error ? 'failed' : 'succeeded';
    
    try {
      // Verify step exists and is in correct state before updating
      const workflowState = await this.workflowStateManager.getWorkflowState(workflowId);
      if (!workflowState) {
        console.error(`Workflow ${workflowId} not found for step completion`);
        return;
      }

      const step = workflowState.steps.find(s => s.stepName === stepName);
      if (!step) {
        console.error(`Step ${stepName} not found in workflow ${workflowId}`);
        return;
      }

      // Prevent duplicate completion updates
      if (step.status === 'succeeded' || step.status === 'failed') {
        console.log(`Step ${stepName} in workflow ${workflowId} already completed with status ${step.status}`);
        return;
      }

      // Update step status with verification
      const updatedState = await this.workflowStateManager.updateStepStatus(
        workflowId,
        stepName,
        status,
        result,
        error
      );

      if (updatedState) {
        // Publish step completion event
        await this.publishWorkflowEvent({
          eventType: status === 'succeeded' ? 'workflow.completed' : 'workflow.failed',
          fileId: updatedState.fileId,
          workflowId,
          workflowType: updatedState.workflowType,
          timestamp: new Date().toISOString(),
          source: 'workflow-orchestrator',
          errorDetails: error ? {
            errorCode: 'STEP_EXECUTION_FAILED',
            errorMessage: error
          } : undefined
        });

        // Check if workflow is now complete
        if (updatedState.status === 'completed' || updatedState.status === 'failed') {
          await this.handleWorkflowCompletion(
            `arn:aws:states:${process.env.AWS_REGION}:${process.env.AWS_ACCOUNT_ID}:execution:${workflowId}:${workflowId}`,
            {
              fileId: updatedState.fileId,
              status: updatedState.status === 'completed' ? 'completed' : 'failed',
              processedFiles: result?.processedFiles || [],
              errors: error ? [error] : [],
              processingTime: Date.now() - new Date(updatedState.startedAt).getTime()
            }
          );
        }
      }
    } catch (updateError) {
      console.error(`Error updating step status for workflow ${workflowId}, step ${stepName}:`, updateError);
      // Don't throw error to avoid breaking the workflow
    }
  }
  
  /**
   * Determine workflow type based on media type
   */
  private determineWorkflowType(mediaType: string): string {
    switch (mediaType.toLowerCase()) {
      case 'image':
        return 'image-processing-workflow';
      case 'video':
        return 'video-processing-workflow';
      case 'document':
        return 'document-processing-workflow';
      case 'audio':
        return 'audio-processing-workflow';
      default:
        return 'generic-processing-workflow';
    }
  }

  /**
   * Map Step Functions execution status to workflow status
   */
  private mapExecutionStatus(status?: ExecutionStatus): WorkflowExecutionStatus {
    switch (status) {
      case ExecutionStatus.RUNNING:
        return WorkflowExecutionStatus.RUNNING;
      case ExecutionStatus.SUCCEEDED:
        return WorkflowExecutionStatus.COMPLETED;
      case ExecutionStatus.FAILED:
      case ExecutionStatus.TIMED_OUT:
        return WorkflowExecutionStatus.FAILED;
      case ExecutionStatus.ABORTED:
        return WorkflowExecutionStatus.CANCELLED;
      default:
        return WorkflowExecutionStatus.PENDING;
    }
  }

  /**
   * Extract workflow ID from state machine ARN
   */
  private extractWorkflowIdFromArn(arn: string): string {
    const parts = arn.split(':');
    return parts[parts.length - 1] || 'unknown';
  }

  /**
   * Publish workflow event to EventBridge
   */
  private async publishWorkflowEvent(event: WorkflowEvent): Promise<void> {
    await this.eventPublisher.publishEvent('Workflow Event', event);
  }
}

/**
 * Workflow step execution handler
 * Handles individual step execution within workflows
 */
export class WorkflowStepHandler {
  constructor(private eventPublisher: EventPublisher) {}

  /**
   * Execute a processing step
   */
  async executeProcessingStep(
    fileId: string,
    stepName: string,
    processingType: string,
    parameters: Record<string, any>
  ): Promise<WorkflowStepResult> {
    const startTime = Date.now();
    
    try {
      // Publish step started event
      await this.publishStepEvent({
        eventType: 'workflow.step.started',
        fileId,
        stepName,
        stepType: 'processing',
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      // Execute the processing operation
      const result = await this.executeProcessingOperation(processingType, parameters);
      
      const processingTime = Date.now() - startTime;
      
      const stepResult: WorkflowStepResult = {
        stepName,
        stepType: 'processing',
        status: 'succeeded',
        result,
        processingTime,
        startedAt: new Date(startTime).toISOString(),
        completedAt: new Date().toISOString()
      };

      // Publish step completed event
      await this.publishStepEvent({
        eventType: 'workflow.step.completed',
        fileId,
        stepName,
        stepType: 'processing',
        result: stepResult,
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      return stepResult;
    } catch (error) {
      const processingTime = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      const stepResult: WorkflowStepResult = {
        stepName,
        stepType: 'processing',
        status: 'failed',
        error: errorMessage,
        processingTime,
        startedAt: new Date(startTime).toISOString(),
        completedAt: new Date().toISOString()
      };

      // Publish step failed event
      await this.publishStepEvent({
        eventType: 'workflow.step.failed',
        fileId,
        stepName,
        stepType: 'processing',
        error: errorMessage,
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      return stepResult;
    }
  }

  /**
   * Execute a validation step
   */
  async executeValidationStep(
    fileId: string,
    stepName: string,
    validationType: string,
    parameters: Record<string, any>
  ): Promise<WorkflowStepResult> {
    const startTime = Date.now();
    
    try {
      await this.publishStepEvent({
        eventType: 'workflow.step.started',
        fileId,
        stepName,
        stepType: 'validation',
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      const isValid = await this.executeValidationOperation(validationType, parameters);
      const processingTime = Date.now() - startTime;
      
      const stepResult: WorkflowStepResult = {
        stepName,
        stepType: 'validation',
        status: isValid ? 'succeeded' : 'failed',
        result: { isValid, validationType, parameters },
        processingTime,
        startedAt: new Date(startTime).toISOString(),
        completedAt: new Date().toISOString()
      };

      await this.publishStepEvent({
        eventType: isValid ? 'workflow.step.completed' : 'workflow.step.failed',
        fileId,
        stepName,
        stepType: 'validation',
        result: stepResult,
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      return stepResult;
    } catch (error) {
      const processingTime = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      const stepResult: WorkflowStepResult = {
        stepName,
        stepType: 'validation',
        status: 'failed',
        error: errorMessage,
        processingTime,
        startedAt: new Date(startTime).toISOString(),
        completedAt: new Date().toISOString()
      };

      await this.publishStepEvent({
        eventType: 'workflow.step.failed',
        fileId,
        stepName,
        stepType: 'validation',
        error: errorMessage,
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      return stepResult;
    }
  }

  /**
   * Execute a notification step
   */
  async executeNotificationStep(
    fileId: string,
    stepName: string,
    notificationType: string,
    parameters: Record<string, any>
  ): Promise<WorkflowStepResult> {
    const startTime = Date.now();
    
    try {
      await this.publishStepEvent({
        eventType: 'workflow.step.started',
        fileId,
        stepName,
        stepType: 'notification',
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      await this.sendNotification(notificationType, parameters);
      const processingTime = Date.now() - startTime;
      
      const stepResult: WorkflowStepResult = {
        stepName,
        stepType: 'notification',
        status: 'succeeded',
        result: { notificationType, sent: true, parameters },
        processingTime,
        startedAt: new Date(startTime).toISOString(),
        completedAt: new Date().toISOString()
      };

      await this.publishStepEvent({
        eventType: 'workflow.step.completed',
        fileId,
        stepName,
        stepType: 'notification',
        result: stepResult,
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      return stepResult;
    } catch (error) {
      const processingTime = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      
      const stepResult: WorkflowStepResult = {
        stepName,
        stepType: 'notification',
        status: 'failed',
        error: errorMessage,
        processingTime,
        startedAt: new Date(startTime).toISOString(),
        completedAt: new Date().toISOString()
      };

      await this.publishStepEvent({
        eventType: 'workflow.step.failed',
        fileId,
        stepName,
        stepType: 'notification',
        error: errorMessage,
        timestamp: new Date().toISOString(),
        source: 'workflow-step-handler'
      });

      return stepResult;
    }
  }

  /**
   * Execute processing operation based on type
   */
  private async executeProcessingOperation(type: string, parameters: Record<string, any>): Promise<any> {
    // Simulate processing delay based on operation complexity
    const delay = this.getProcessingDelay(type);
    await new Promise(resolve => setTimeout(resolve, delay));
    
    switch (type) {
      case 'resize':
        return this.simulateImageResize(parameters);
      case 'crop':
        return this.simulateImageCrop(parameters);
      case 'convert':
        return this.simulateFormatConversion(parameters);
      case 'trim':
        return this.simulateVideoTrim(parameters);
      case 'thumbnail':
        return this.simulateVideoThumbnail(parameters);
      case 'extract-text':
        return this.simulateTextExtraction(parameters);
      case 'extract-metadata':
        return this.simulateMetadataExtraction(parameters);
      default:
        return { type, parameters, processed: true };
    }
  }

  /**
   * Execute validation operation
   */
  private async executeValidationOperation(type: string, parameters: Record<string, any>): Promise<boolean> {
    // Simulate validation delay
    await new Promise(resolve => setTimeout(resolve, Math.random() * 500 + 200));
    
    switch (type) {
      case 'format':
        return this.validateFormat(parameters);
      case 'size':
        return this.validateSize(parameters);
      case 'quality':
        return this.validateQuality(parameters);
      case 'content':
        return this.validateContent(parameters);
      default:
        // Most validations pass in simulation (90% success rate)
        return Math.random() > 0.1;
    }
  }

  /**
   * Get processing delay based on operation type
   */
  private getProcessingDelay(type: string): number {
    const delays = {
      'resize': 1000,
      'crop': 800,
      'convert': 2000,
      'trim': 3000,
      'thumbnail': 1500,
      'extract-text': 2500,
      'extract-metadata': 500
    };
    return delays[type as keyof typeof delays] || 1000;
  }

  /**
   * Simulate image resize operation
   */
  private async simulateImageResize(parameters: Record<string, any>): Promise<any> {
    return {
      operation: 'resize',
      originalSize: parameters.originalSize || { width: 1920, height: 1080 },
      newSize: parameters.targetSize || { width: 800, height: 600 },
      format: parameters.format || 'jpeg',
      quality: parameters.quality || 85,
      outputLocation: `processed/${Date.now()}_resized.${parameters.format || 'jpeg'}`
    };
  }

  /**
   * Simulate image crop operation
   */
  private async simulateImageCrop(parameters: Record<string, any>): Promise<any> {
    return {
      operation: 'crop',
      cropArea: parameters.cropArea || { x: 0, y: 0, width: 800, height: 600 },
      format: parameters.format || 'jpeg',
      outputLocation: `processed/${Date.now()}_cropped.${parameters.format || 'jpeg'}`
    };
  }

  /**
   * Simulate format conversion
   */
  private async simulateFormatConversion(parameters: Record<string, any>): Promise<any> {
    return {
      operation: 'convert',
      fromFormat: parameters.fromFormat || 'png',
      toFormat: parameters.toFormat || 'jpeg',
      quality: parameters.quality || 85,
      outputLocation: `processed/${Date.now()}_converted.${parameters.toFormat || 'jpeg'}`
    };
  }

  /**
   * Simulate video trim operation
   */
  private async simulateVideoTrim(parameters: Record<string, any>): Promise<any> {
    return {
      operation: 'trim',
      originalDuration: parameters.originalDuration || 120,
      startTime: parameters.startTime || 0,
      duration: parameters.duration || 60,
      format: parameters.format || 'mp4',
      outputLocation: `processed/${Date.now()}_trimmed.${parameters.format || 'mp4'}`
    };
  }

  /**
   * Simulate video thumbnail generation
   */
  private async simulateVideoThumbnail(parameters: Record<string, any>): Promise<any> {
    return {
      operation: 'thumbnail',
      timeOffset: parameters.timeOffset || 5,
      format: parameters.format || 'jpeg',
      quality: parameters.quality || 'high',
      outputLocation: `thumbnails/${Date.now()}_thumb.${parameters.format || 'jpeg'}`
    };
  }

  /**
   * Simulate text extraction
   */
  private async simulateTextExtraction(parameters: Record<string, any>): Promise<any> {
    return {
      operation: 'extract-text',
      extractedText: 'Sample extracted text content...',
      confidence: 0.95,
      language: parameters.language || 'en',
      pageCount: parameters.pageCount || 1
    };
  }

  /**
   * Simulate metadata extraction
   */
  private async simulateMetadataExtraction(parameters: Record<string, any>): Promise<any> {
    return {
      operation: 'extract-metadata',
      metadata: {
        duration: 120,
        resolution: { width: 1920, height: 1080 },
        codec: 'h264',
        bitrate: 5000,
        frameRate: 30,
        audioCodec: 'aac',
        audioBitrate: 128
      },
      extractedAt: new Date().toISOString()
    };
  }

  /**
   * Validate file format
   */
  private validateFormat(parameters: Record<string, any>): boolean {
    const supportedFormats = parameters.supportedFormats || ['jpeg', 'png', 'gif', 'mp4', 'avi', 'pdf'];
    const fileFormat = parameters.format || 'jpeg';
    return supportedFormats.includes(fileFormat.toLowerCase());
  }

  /**
   * Validate file size
   */
  private validateSize(parameters: Record<string, any>): boolean {
    const maxSize = parameters.maxSize || 100 * 1024 * 1024; // 100MB default
    const fileSize = parameters.fileSize || 0;
    return fileSize <= maxSize;
  }

  /**
   * Validate quality parameters
   */
  private validateQuality(parameters: Record<string, any>): boolean {
    const quality = parameters.quality || 85;
    return quality >= 1 && quality <= 100;
  }

  /**
   * Validate content appropriateness
   */
  private validateContent(parameters: Record<string, any>): boolean {
    // Simulate content validation (90% pass rate)
    return Math.random() > 0.1;
  }

  /**
   * Send notification through appropriate channel
   */
  private async sendNotification(type: string, parameters: Record<string, any>): Promise<void> {
    // Simulate notification sending delay
    await new Promise(resolve => setTimeout(resolve, Math.random() * 300 + 100));
    
    // In real implementation, this would integrate with SNS, email, etc.
    console.log(`Notification sent: ${type}`, parameters);
  }

  /**
   * Publish step event to EventBridge
   */
  private async publishStepEvent(event: WorkflowStepEvent): Promise<void> {
    await this.eventPublisher.publishEvent('Workflow Step Event', event);
  }
}

/**
 * Workflow Retry Handler
 * Implements exponential backoff retry logic and error handling
 */
export class WorkflowRetryHandler {
  private eventPublisher: EventPublisher;
  private retryAttempts: Map<string, number> = new Map();

  constructor(eventBusName: string) {
    this.eventPublisher = new EventPublisher(eventBusName);
  }

  /**
   * Execute step with retry logic
   */
  async executeStepWithRetry<T>(
    stepId: string,
    fileId: string,
    stepName: string,
    operation: () => Promise<T>,
    retryPolicy: RetryPolicy
  ): Promise<T> {
    const maxAttempts = retryPolicy.maxAttempts || 3;
    let currentAttempt = this.retryAttempts.get(stepId) || 0;

    while (currentAttempt < maxAttempts) {
      currentAttempt++;
      this.retryAttempts.set(stepId, currentAttempt);

      try {
        // Publish retry attempt event
        if (currentAttempt > 1) {
          await this.publishRetryEvent({
            eventType: 'workflow.retry.attempt',
            fileId,
            stepName,
            attempt: currentAttempt,
            maxAttempts,
            timestamp: new Date().toISOString(),
            source: 'workflow-retry-handler'
          });
        }

        const result = await operation();
        
        // Success - clean up retry tracking
        this.retryAttempts.delete(stepId);
        
        if (currentAttempt > 1) {
          await this.publishRetryEvent({
            eventType: 'workflow.retry.success',
            fileId,
            stepName,
            attempt: currentAttempt,
            maxAttempts,
            timestamp: new Date().toISOString(),
            source: 'workflow-retry-handler'
          });
        }

        return result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        const isRetryable = this.isRetryableError(error);

        // Publish retry failure event
        await this.publishRetryEvent({
          eventType: 'workflow.retry.failed',
          fileId,
          stepName,
          attempt: currentAttempt,
          maxAttempts,
          error: errorMessage,
          retryable: isRetryable,
          timestamp: new Date().toISOString(),
          source: 'workflow-retry-handler'
        });

        // If not retryable or max attempts reached, throw error
        if (!isRetryable || currentAttempt >= maxAttempts) {
          this.retryAttempts.delete(stepId);
          
          await this.publishRetryEvent({
            eventType: 'workflow.retry.exhausted',
            fileId,
            stepName,
            attempt: currentAttempt,
            maxAttempts,
            error: errorMessage,
            timestamp: new Date().toISOString(),
            source: 'workflow-retry-handler'
          });

          throw error;
        }

        // Calculate delay for next attempt
        const delay = this.calculateRetryDelay(currentAttempt, retryPolicy);
        await this.sleep(delay);
      }
    }

    // This should never be reached, but TypeScript requires it
    throw new Error('Maximum retry attempts exceeded');
  }

  /**
   * Determine if an error is retryable
   */
  private isRetryableError(error: any): boolean {
    if (error instanceof Error) {
      const message = error.message.toLowerCase();
      
      // Network and temporary errors are retryable
      const retryablePatterns = [
        'timeout',
        'network',
        'connection',
        'throttle',
        'rate limit',
        'service unavailable',
        'internal server error',
        'temporary failure',
        'resource busy'
      ];

      return retryablePatterns.some(pattern => message.includes(pattern));
    }

    // HTTP status codes that are retryable
    if (typeof error === 'object' && error.statusCode) {
      const retryableStatusCodes = [408, 429, 500, 502, 503, 504];
      return retryableStatusCodes.includes(error.statusCode);
    }

    return false;
  }

  /**
   * Calculate retry delay using exponential backoff
   */
  private calculateRetryDelay(attempt: number, retryPolicy: RetryPolicy): number {
    const baseDelay = retryPolicy.initialDelaySeconds * 1000;
    const multiplier = retryPolicy.backoffMultiplier || 2;
    const maxDelay = (retryPolicy.maxDelaySeconds || 300) * 1000;

    const delay = Math.min(baseDelay * Math.pow(multiplier, attempt - 1), maxDelay);
    
    // Add jitter to prevent thundering herd
    const jitter = Math.random() * 0.1 * delay;
    return delay + jitter;
  }

  /**
   * Sleep for specified milliseconds
   */
  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Publish retry event
   */
  private async publishRetryEvent(event: WorkflowRetryEvent): Promise<void> {
    await this.eventPublisher.publishEvent('Workflow Retry Event', event);
  }

  /**
   * Get retry statistics for a step
   */
  getRetryStats(stepId: string): { attempts: number } {
    return {
      attempts: this.retryAttempts.get(stepId) || 0
    };
  }

  /**
   * Reset retry counter for a step
   */
  resetRetryCounter(stepId: string): void {
    this.retryAttempts.delete(stepId);
  }
}

/**
 * Workflow Error Handler
 * Handles workflow failures and error recovery
 */
export class WorkflowErrorHandler {
  private eventPublisher: EventPublisher;
  private errorCounts: Map<string, number> = new Map();

  constructor(eventBusName: string) {
    this.eventPublisher = new EventPublisher(eventBusName);
  }

  /**
   * Handle workflow error
   */
  async handleWorkflowError(
    workflowId: string,
    fileId: string,
    stepName: string,
    error: Error,
    context: Record<string, any>
  ): Promise<WorkflowErrorHandlingResult> {
    const errorKey = `${workflowId}:${stepName}`;
    const errorCount = (this.errorCounts.get(errorKey) || 0) + 1;
    this.errorCounts.set(errorKey, errorCount);

    const errorDetails = this.analyzeError(error);
    
    // Publish error event
    await this.publishErrorEvent({
      eventType: 'workflow.error.occurred',
      fileId,
      workflowId,
      stepName,
      errorCode: errorDetails.code,
      errorMessage: errorDetails.message,
      errorCount,
      retryable: errorDetails.retryable,
      severity: errorDetails.severity,
      timestamp: new Date().toISOString(),
      source: 'workflow-error-handler'
    });

    // Determine error handling strategy
    const strategy = this.determineErrorStrategy(errorDetails, errorCount, context);
    
    const result: WorkflowErrorHandlingResult = {
      strategy,
      errorDetails,
      errorCount,
      shouldRetry: strategy === 'retry',
      shouldFallback: strategy === 'fallback',
      shouldFail: strategy === 'fail',
      fallbackAction: strategy === 'fallback' ? this.getFallbackAction(stepName, context) : undefined
    };

    // Publish error handling decision event
    await this.publishErrorEvent({
      eventType: 'workflow.error.handled',
      fileId,
      workflowId,
      stepName,
      errorCode: errorDetails.code,
      errorMessage: errorDetails.message,
      strategy,
      timestamp: new Date().toISOString(),
      source: 'workflow-error-handler'
    });

    return result;
  }

  /**
   * Analyze error to determine characteristics
   */
  private analyzeError(error: Error): ErrorDetails {
    const message = error.message.toLowerCase();
    
    // Determine error code
    let code = 'UNKNOWN_ERROR';
    if (message.includes('timeout')) code = 'TIMEOUT_ERROR';
    else if (message.includes('network')) code = 'NETWORK_ERROR';
    else if (message.includes('permission')) code = 'PERMISSION_ERROR';
    else if (message.includes('not found')) code = 'RESOURCE_NOT_FOUND';
    else if (message.includes('invalid')) code = 'VALIDATION_ERROR';
    else if (message.includes('quota') || message.includes('limit')) code = 'QUOTA_EXCEEDED';

    // Determine severity
    let severity: 'low' | 'medium' | 'high' | 'critical' = 'medium';
    if (code === 'PERMISSION_ERROR' || code === 'QUOTA_EXCEEDED') severity = 'high';
    else if (code === 'VALIDATION_ERROR') severity = 'low';
    else if (message.includes('critical') || message.includes('fatal')) severity = 'critical';

    // Determine if retryable
    const retryable = ['TIMEOUT_ERROR', 'NETWORK_ERROR', 'QUOTA_EXCEEDED'].includes(code);

    return {
      code,
      message: error.message,
      severity,
      retryable,
      stackTrace: error.stack
    };
  }

  /**
   * Determine error handling strategy
   */
  private determineErrorStrategy(
    errorDetails: ErrorDetails,
    errorCount: number,
    context: Record<string, any>
  ): ErrorHandlingStrategy {
    // Critical errors should fail immediately
    if (errorDetails.severity === 'critical') {
      return 'fail';
    }

    // Permission errors should fail (no point retrying)
    if (errorDetails.code === 'PERMISSION_ERROR') {
      return 'fail';
    }

    // Validation errors should fail (input is invalid)
    if (errorDetails.code === 'VALIDATION_ERROR') {
      return 'fail';
    }

    // If error count is high, consider fallback or fail
    if (errorCount >= 3) {
      // Check if fallback is available
      if (context.fallbackAvailable) {
        return 'fallback';
      }
      return 'fail';
    }

    // If retryable and not too many attempts, retry
    if (errorDetails.retryable && errorCount < 3) {
      return 'retry';
    }

    // Default to fail
    return 'fail';
  }

  /**
   * Get fallback action for a step
   */
  private getFallbackAction(stepName: string, context: Record<string, any>): FallbackAction {
    // Define fallback actions based on step type
    if (stepName.includes('resize') || stepName.includes('process')) {
      return {
        type: 'skip_processing',
        description: 'Skip processing and use original file',
        parameters: { useOriginal: true }
      };
    }

    if (stepName.includes('notification')) {
      return {
        type: 'alternative_notification',
        description: 'Use alternative notification method',
        parameters: { method: 'email_fallback' }
      };
    }

    return {
      type: 'skip_step',
      description: 'Skip this step and continue workflow',
      parameters: {}
    };
  }

  /**
   * Handle critical error that requires immediate attention
   */
  async handleCriticalError(
    workflowId: string,
    fileId: string,
    error: Error,
    context: Record<string, any>
  ): Promise<void> {
    // Publish critical error event
    await this.publishErrorEvent({
      eventType: 'workflow.error.critical',
      fileId,
      workflowId,
      stepName: 'workflow',
      errorCode: 'CRITICAL_ERROR',
      errorMessage: error.message,
      errorCount: 1,
      retryable: false,
      severity: 'critical',
      timestamp: new Date().toISOString(),
      source: 'workflow-error-handler'
    });

    // Send immediate notification to administrators
    await this.sendCriticalErrorNotification(workflowId, fileId, error, context);
  }

  /**
   * Send critical error notification
   */
  private async sendCriticalErrorNotification(
    workflowId: string,
    fileId: string,
    error: Error,
    context: Record<string, any>
  ): Promise<void> {
    // In real implementation, this would send SNS notification, email, etc.
    console.error(`CRITICAL ERROR in workflow ${workflowId} for file ${fileId}:`, error.message);
  }

  /**
   * Publish error event
   */
  private async publishErrorEvent(event: WorkflowErrorEvent): Promise<void> {
    await this.eventPublisher.publishEvent('Workflow Error Event', event);
  }

  /**
   * Get error statistics
   */
  getErrorStats(): Map<string, number> {
    return new Map(this.errorCounts);
  }

  /**
   * Reset error counter
   */
  resetErrorCounter(workflowId: string, stepName: string): void {
    const errorKey = `${workflowId}:${stepName}`;
    this.errorCounts.delete(errorKey);
  }
}

/**
 * Workflow Completion Handler
 * Handles workflow completion notifications and cleanup
 */
export class WorkflowCompletionHandler {
  private eventPublisher: EventPublisher;

  constructor(eventBusName: string) {
    this.eventPublisher = new EventPublisher(eventBusName);
  }

  /**
   * Handle successful workflow completion
   */
  async handleWorkflowSuccess(
    workflowId: string,
    fileId: string,
    workflowType: string,
    results: Record<string, any>,
    processingTime: number
  ): Promise<void> {
    // Publish workflow completion event
    await this.publishCompletionEvent({
      eventType: 'workflow.completed',
      fileId,
      workflowId,
      workflowType,
      results,
      processingTime,
      timestamp: new Date().toISOString(),
      source: 'workflow-completion-handler'
    });

    // Send completion notification
    await this.sendCompletionNotification(workflowId, fileId, workflowType, results);
  }

  /**
   * Handle workflow failure
   */
  async handleWorkflowFailure(
    workflowId: string,
    fileId: string,
    workflowType: string,
    error: Error,
    processingTime: number
  ): Promise<void> {
    // Publish workflow failure event
    await this.publishCompletionEvent({
      eventType: 'workflow.failed',
      fileId,
      workflowId,
      workflowType,
      error: error.message,
      processingTime,
      timestamp: new Date().toISOString(),
      source: 'workflow-completion-handler'
    });

    // Send failure notification
    await this.sendFailureNotification(workflowId, fileId, workflowType, error);
  }

  /**
   * Send completion notification
   */
  private async sendCompletionNotification(
    workflowId: string,
    fileId: string,
    workflowType: string,
    results: Record<string, any>
  ): Promise<void> {
    // In real implementation, this would send SNS notification
    console.log(`Workflow ${workflowId} completed successfully for file ${fileId}`);
  }

  /**
   * Send failure notification
   */
  private async sendFailureNotification(
    workflowId: string,
    fileId: string,
    workflowType: string,
    error: Error
  ): Promise<void> {
    // In real implementation, this would send SNS notification
    console.error(`Workflow ${workflowId} failed for file ${fileId}:`, error.message);
  }

  /**
   * Publish completion event
   */
  private async publishCompletionEvent(event: WorkflowCompletionEvent): Promise<void> {
    await this.eventPublisher.publishEvent('Workflow Completion Event', event);
  }
}

// Additional type definitions for retry and error handling
export interface RetryPolicy {
  maxAttempts: number;
  backoffMultiplier: number;
  initialDelaySeconds: number;
  maxDelaySeconds: number;
}

export interface WorkflowRetryEvent extends BaseMediaWorkflowEvent {
  eventType: 'workflow.retry.attempt' | 'workflow.retry.success' | 'workflow.retry.failed' | 'workflow.retry.exhausted';
  stepName: string;
  attempt: number;
  maxAttempts: number;
  error?: string;
  retryable?: boolean;
}

export interface WorkflowErrorEvent extends BaseMediaWorkflowEvent {
  eventType: 'workflow.error.occurred' | 'workflow.error.handled' | 'workflow.error.critical';
  workflowId: string;
  stepName: string;
  errorCode: string;
  errorMessage: string;
  errorCount?: number;
  retryable?: boolean;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  strategy?: ErrorHandlingStrategy;
}

export interface WorkflowCompletionEvent extends BaseMediaWorkflowEvent {
  eventType: 'workflow.completed' | 'workflow.failed';
  workflowId: string;
  workflowType: string;
  results?: Record<string, any>;
  error?: string;
  processingTime: number;
}

export interface ErrorDetails {
  code: string;
  message: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  retryable: boolean;
  stackTrace?: string;
}

export interface WorkflowErrorHandlingResult {
  strategy: ErrorHandlingStrategy;
  errorDetails: ErrorDetails;
  errorCount: number;
  shouldRetry: boolean;
  shouldFallback: boolean;
  shouldFail: boolean;
  fallbackAction?: FallbackAction;
}

export interface FallbackAction {
  type: string;
  description: string;
  parameters: Record<string, any>;
}

export type ErrorHandlingStrategy = 'retry' | 'fallback' | 'fail';