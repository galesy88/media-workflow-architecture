/**
 * Event types and schemas for the Media Workflow Architecture
 * These define the structure of events published to EventBridge
 */

// Base event interface that all events must implement
export interface BaseMediaWorkflowEvent {
  eventType: string;
  fileId: string;
  timestamp: string;
  source: string;
  correlationId?: string;
}

// File upload event
export interface FileUploadEvent extends BaseMediaWorkflowEvent {
  eventType: 'file.uploaded';
  fileName: string;
  fileSize: number;
  contentType: string;
  bucketName: string;
  objectKey: string;
  uploadedBy: string;
  metadata?: Record<string, string>;
}

// File classification event
export interface FileClassificationEvent extends BaseMediaWorkflowEvent {
  eventType: 'file.classified';
  fileName: string;
  mediaType: 'image' | 'video' | 'document' | 'audio';
  classification: {
    confidence: number;
    tags: string[];
    technicalMetadata: Record<string, any>;
    contentMetadata?: Record<string, any>;
  };
}

// File processing event
export interface FileProcessingEvent extends BaseMediaWorkflowEvent {
  eventType: 'file.processed';
  fileName: string;
  processingType: 'resize' | 'crop' | 'convert' | 'trim' | 'thumbnail' | 'extract';
  inputLocation: string;
  outputLocation: string;
  processingTime: number;
  operations: Array<{
    type: string;
    parameters: Record<string, any>;
  }>;
}

// File archive event
export interface FileArchiveEvent extends BaseMediaWorkflowEvent {
  eventType: 'file.archive';
  fileName: string;
  fromStorageClass: string;
  toStorageClass: string;
  reason: 'age-based' | 'manual' | 'policy-based';
  scheduledDate?: string;
}

// Workflow events
export interface WorkflowEvent extends BaseMediaWorkflowEvent {
  eventType: 'workflow.started' | 'workflow.completed' | 'workflow.failed';
  workflowId: string;
  workflowType: string;
  stepName?: string;
  stepStatus?: 'pending' | 'running' | 'succeeded' | 'failed';
  retryCount?: number;
  errorDetails?: {
    errorCode: string;
    errorMessage: string;
    stackTrace?: string;
  };
}

// Error events
export interface ErrorEvent extends BaseMediaWorkflowEvent {
  eventType: 'error.processing' | 'error.classification' | 'error.upload' | 'error.archive';
  errorCode: string;
  errorMessage: string;
  errorDetails?: Record<string, any>;
  retryable: boolean;
  retryCount: number;
  maxRetries: number;
  stackTrace?: string;
}

// Union type for all possible events
export type MediaWorkflowEvent = 
  | FileUploadEvent
  | FileClassificationEvent
  | FileProcessingEvent
  | FileArchiveEvent
  | WorkflowEvent
  | ErrorEvent;

// EventBridge event wrapper
export interface EventBridgeEvent<T extends BaseMediaWorkflowEvent> {
  Source: 'media-workflow';
  DetailType: string;
  Detail: T;
  Time?: string;
  Resources?: string[];
}

// Event validation schemas
export const EventSchemas = {
  'file.uploaded': {
    type: 'object',
    required: ['eventType', 'fileId', 'fileName', 'fileSize', 'contentType', 'bucketName', 'objectKey', 'uploadedBy', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['file.uploaded'] },
      fileId: { type: 'string', minLength: 1 },
      fileName: { type: 'string', minLength: 1 },
      fileSize: { type: 'number', minimum: 0 },
      contentType: { type: 'string', minLength: 1 },
      bucketName: { type: 'string', minLength: 1 },
      objectKey: { type: 'string', minLength: 1 },
      uploadedBy: { type: 'string', minLength: 1 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' },
      metadata: { type: 'object' }
    }
  },
  
  'file.classified': {
    type: 'object',
    required: ['eventType', 'fileId', 'fileName', 'mediaType', 'classification', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['file.classified'] },
      fileId: { type: 'string', minLength: 1 },
      fileName: { type: 'string', minLength: 1 },
      mediaType: { type: 'string', enum: ['image', 'video', 'document', 'audio'] },
      classification: {
        type: 'object',
        required: ['confidence', 'tags', 'technicalMetadata'],
        properties: {
          confidence: { type: 'number', minimum: 0, maximum: 1 },
          tags: { type: 'array', items: { type: 'string' } },
          technicalMetadata: { type: 'object' },
          contentMetadata: { type: 'object' }
        }
      },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' }
    }
  },

  'file.processed': {
    type: 'object',
    required: ['eventType', 'fileId', 'fileName', 'processingType', 'inputLocation', 'outputLocation', 'processingTime', 'operations', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['file.processed'] },
      fileId: { type: 'string', minLength: 1 },
      fileName: { type: 'string', minLength: 1 },
      processingType: { type: 'string', enum: ['resize', 'crop', 'convert', 'trim', 'thumbnail', 'extract'] },
      inputLocation: { type: 'string', minLength: 1 },
      outputLocation: { type: 'string', minLength: 1 },
      processingTime: { type: 'number', minimum: 0 },
      operations: {
        type: 'array',
        items: {
          type: 'object',
          required: ['type', 'parameters'],
          properties: {
            type: { type: 'string', minLength: 1 },
            parameters: { type: 'object' }
          }
        }
      },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' }
    }
  },

  'file.archive': {
    type: 'object',
    required: ['eventType', 'fileId', 'fileName', 'fromStorageClass', 'toStorageClass', 'reason', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['file.archive'] },
      fileId: { type: 'string', minLength: 1 },
      fileName: { type: 'string', minLength: 1 },
      fromStorageClass: { type: 'string', minLength: 1 },
      toStorageClass: { type: 'string', minLength: 1 },
      reason: { type: 'string', enum: ['age-based', 'manual', 'policy-based'] },
      scheduledDate: { type: 'string', format: 'date-time' },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' }
    }
  },

  'workflow.started': {
    type: 'object',
    required: ['eventType', 'fileId', 'workflowId', 'workflowType', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['workflow.started'] },
      fileId: { type: 'string', minLength: 1 },
      workflowId: { type: 'string', minLength: 1 },
      workflowType: { type: 'string', minLength: 1 },
      stepName: { type: 'string' },
      stepStatus: { type: 'string', enum: ['pending', 'running', 'succeeded', 'failed'] },
      retryCount: { type: 'number', minimum: 0 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' },
      errorDetails: {
        type: 'object',
        properties: {
          errorCode: { type: 'string' },
          errorMessage: { type: 'string' },
          stackTrace: { type: 'string' }
        }
      }
    }
  },

  'workflow.completed': {
    type: 'object',
    required: ['eventType', 'fileId', 'workflowId', 'workflowType', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['workflow.completed'] },
      fileId: { type: 'string', minLength: 1 },
      workflowId: { type: 'string', minLength: 1 },
      workflowType: { type: 'string', minLength: 1 },
      stepName: { type: 'string' },
      stepStatus: { type: 'string', enum: ['pending', 'running', 'succeeded', 'failed'] },
      retryCount: { type: 'number', minimum: 0 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' },
      errorDetails: {
        type: 'object',
        properties: {
          errorCode: { type: 'string' },
          errorMessage: { type: 'string' },
          stackTrace: { type: 'string' }
        }
      }
    }
  },

  'workflow.failed': {
    type: 'object',
    required: ['eventType', 'fileId', 'workflowId', 'workflowType', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['workflow.failed'] },
      fileId: { type: 'string', minLength: 1 },
      workflowId: { type: 'string', minLength: 1 },
      workflowType: { type: 'string', minLength: 1 },
      stepName: { type: 'string' },
      stepStatus: { type: 'string', enum: ['pending', 'running', 'succeeded', 'failed'] },
      retryCount: { type: 'number', minimum: 0 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' },
      errorDetails: {
        type: 'object',
        properties: {
          errorCode: { type: 'string' },
          errorMessage: { type: 'string' },
          stackTrace: { type: 'string' }
        }
      }
    }
  },

  'workflow.step.completed': {
    type: 'object',
    required: ['eventType', 'fileId', 'workflowId', 'workflowType', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['workflow.step.completed'] },
      fileId: { type: 'string', minLength: 1 },
      workflowId: { type: 'string', minLength: 1 },
      workflowType: { type: 'string', minLength: 1 },
      stepName: { type: 'string' },
      stepStatus: { type: 'string', enum: ['pending', 'running', 'succeeded', 'failed'] },
      retryCount: { type: 'number', minimum: 0 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' },
      errorDetails: {
        type: 'object',
        properties: {
          errorCode: { type: 'string' },
          errorMessage: { type: 'string' },
          stackTrace: { type: 'string' }
        }
      }
    }
  },

  'classification.completed': {
    type: 'object',
    required: ['eventType', 'fileId', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['classification.completed'] },
      fileId: { type: 'string', minLength: 1 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' }
    }
  },

  'processing.started': {
    type: 'object',
    required: ['eventType', 'fileId', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['processing.started'] },
      fileId: { type: 'string', minLength: 1 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' }
    }
  },

  'processing.completed': {
    type: 'object',
    required: ['eventType', 'fileId', 'timestamp', 'source'],
    properties: {
      eventType: { type: 'string', enum: ['processing.completed'] },
      fileId: { type: 'string', minLength: 1 },
      timestamp: { type: 'string', format: 'date-time' },
      source: { type: 'string', minLength: 1 },
      correlationId: { type: 'string' }
    }
  }
};

// Event validation function
export function validateEvent(event: any, eventType: string): boolean {
  const schema = EventSchemas[eventType as keyof typeof EventSchemas];
  if (!schema) {
    throw new Error(`Unknown event type: ${eventType}`);
  }
  
  // Basic validation - in a real implementation, use a proper JSON schema validator
  const requiredFields = schema.required;
  for (const field of requiredFields) {
    if (!(field in event)) {
      throw new Error(`Missing required field: ${field}`);
    }
  }
  
  // Validate event type matches
  if (event.eventType !== eventType) {
    throw new Error(`Event type mismatch: expected ${eventType}, got ${event.eventType}`);
  }
  
  return true;
}

// Helper function to create EventBridge event
export function createEventBridgeEvent<T extends BaseMediaWorkflowEvent>(
  detailType: string,
  detail: T,
  resources?: string[]
): EventBridgeEvent<T> {
  return {
    Source: 'media-workflow',
    DetailType: detailType,
    Detail: detail,
    Time: new Date().toISOString(),
    Resources: resources
  };
}

// Event publisher utility
export class EventPublisher {
  private eventBridgeClient: any;
  private PutEventsCommand: any;

  constructor(private eventBusName: string) {
    // Import EventBridge client dynamically to avoid issues in tests
    try {
      const { EventBridgeClient, PutEventsCommand } = require('@aws-sdk/client-eventbridge');
      this.eventBridgeClient = new EventBridgeClient({});
      this.PutEventsCommand = PutEventsCommand;
    } catch (error) {
      // In test environment, this might not be available
      this.eventBridgeClient = null;
      this.PutEventsCommand = null;
    }
  }

  async publishEvent<T extends BaseMediaWorkflowEvent>(
    detailType: string,
    detail: T,
    resources?: string[]
  ): Promise<void> {
    // Validate event before publishing
    validateEvent(detail, detail.eventType);
    
    const event = createEventBridgeEvent(detailType, detail, resources);
    
    // Validate the structure
    if (!event.Source || !event.DetailType || !event.Detail) {
      throw new Error('Invalid event structure');
    }

    // In a real implementation, this would use AWS SDK to publish to EventBridge
    if (this.eventBridgeClient && this.PutEventsCommand) {
      const command = new this.PutEventsCommand({
        Entries: [{
          Source: event.Source,
          DetailType: event.DetailType,
          Detail: JSON.stringify(event.Detail),
          EventBusName: this.eventBusName,
          Time: event.Time ? new Date(event.Time) : new Date(),
          Resources: event.Resources
        }]
      });
      
      await this.eventBridgeClient.send(command);
    }
  }
}