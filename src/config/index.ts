/**
 * Configuration management for media workflow
 */

export interface MediaWorkflowConfig {
  aws: {
    region: string;
    mediaBucket: string;
    metadataTable: string;
    workflowTable: string;
    processingJobTable: string;
    eventBusName: string;
    processingQueueUrl: string;
    notificationTopicArn: string;
  };
  processing: {
    maxFileSize: number;
    supportedImageFormats: string[];
    supportedVideoFormats: string[];
    supportedDocumentFormats: string[];
    supportedAudioFormats: string[];
    defaultTimeout: number;
    maxRetries: number;
  };
  storage: {
    standardToIADays: number;
    iaToGlacierDays: number;
    glacierToDeepArchiveDays: number;
    quarantineDays: number;
  };
}

export const defaultConfig: MediaWorkflowConfig = {
  aws: {
    region: process.env.AWS_REGION || 'us-east-1',
    mediaBucket: process.env.MEDIA_BUCKET || '',
    metadataTable: process.env.METADATA_TABLE || 'MediaWorkflow-FileMetadata',
    workflowTable: process.env.WORKFLOW_TABLE || 'MediaWorkflow-WorkflowExecutions',
    processingJobTable: process.env.PROCESSING_JOB_TABLE || 'MediaWorkflow-ProcessingJobs',
    eventBusName: process.env.EVENT_BUS_NAME || 'MediaWorkflowEventBus',
    processingQueueUrl: process.env.PROCESSING_QUEUE_URL || '',
    notificationTopicArn: process.env.NOTIFICATION_TOPIC_ARN || '',
  },
  processing: {
    maxFileSize: 5 * 1024 * 1024 * 1024, // 5GB
    supportedImageFormats: ['jpeg', 'jpg', 'png', 'gif', 'webp', 'tiff', 'bmp'],
    supportedVideoFormats: ['mp4', 'avi', 'mov', 'wmv', 'flv', 'webm'],
    supportedDocumentFormats: ['pdf', 'doc', 'docx', 'txt', 'rtf'],
    supportedAudioFormats: ['mp3', 'wav', 'flac', 'aac', 'ogg'],
    defaultTimeout: 900, // 15 minutes
    maxRetries: 3,
  },
  storage: {
    standardToIADays: 30,
    iaToGlacierDays: 90,
    glacierToDeepArchiveDays: 365,
    quarantineDays: 30,
  },
};

export function getConfig(): MediaWorkflowConfig {
  return {
    ...defaultConfig,
    // Override with environment-specific values if needed
  };
}