/**
 * Workflow orchestration types and interfaces
 */

import { ProcessingJobType, ProcessingStatus } from './media';

// Workflow definition
export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  mediaTypes: string[];
  steps: WorkflowStep[];
  version: string;
  isActive: boolean;
}

export interface WorkflowStep {
  id: string;
  name: string;
  type: WorkflowStepType;
  jobType?: ProcessingJobType;
  parameters: Record<string, any>;
  dependencies: string[];
  retryPolicy: RetryPolicy;
  timeoutSeconds: number;
}

export enum WorkflowStepType {
  PROCESSING = 'processing',
  VALIDATION = 'validation',
  NOTIFICATION = 'notification',
  CONDITIONAL = 'conditional',
  PARALLEL = 'parallel'
}

export interface RetryPolicy {
  maxAttempts: number;
  backoffMultiplier: number;
  initialDelaySeconds: number;
  maxDelaySeconds: number;
}

// Workflow execution
export interface WorkflowExecution {
  id: string;
  workflowId: string;
  fileId: string;
  status: WorkflowExecutionStatus;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  steps: WorkflowStepExecution[];
  context: WorkflowContext;
  error?: string;
}

export enum WorkflowExecutionStatus {
  PENDING = 'pending',
  RUNNING = 'running',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled',
  PAUSED = 'paused'
}

export interface WorkflowStepExecution {
  stepId: string;
  status: ProcessingStatus;
  startedAt?: Date;
  completedAt?: Date;
  attempts: number;
  result?: any;
  error?: string;
}

export interface WorkflowContext {
  fileMetadata: any;
  variables: Record<string, any>;
  outputs: Record<string, any>;
}