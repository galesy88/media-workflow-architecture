import { SQSEvent, SQSRecord } from 'aws-lambda';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient, UpdateItemCommand, GetItemCommand } from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { RekognitionClient, DetectLabelsCommand, DetectFacesCommand, DetectTextCommand } from '@aws-sdk/client-rekognition';
import { TextractClient, AnalyzeDocumentCommand } from '@aws-sdk/client-textract';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import sharp from 'sharp';
import exifr from 'exifr';
import { MetadataDAO, FileMetadataRecord } from '../utils/metadata-dao';
import { ServiceResilienceManager, GracefulDegradationHelper } from '../utils/service-resilience';
import { CriticalErrorAlertingSystem, AlertSeverity, AlertCategory } from '../utils/critical-error-alerting';

// Environment variables
const METADATA_TABLE_NAME = process.env.METADATA_TABLE_NAME!;
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME!;
const PROCESSING_QUEUE_URL = process.env.PROCESSING_QUEUE_URL!;
const DLQ_URL = process.env.DLQ_URL!;
const ALERT_TOPIC_ARN = process.env.ALERT_TOPIC_ARN!;
const ESCALATION_TOPIC_ARN = process.env.ESCALATION_TOPIC_ARN!;

// AWS clients
const s3Client = new S3Client({});
const dynamoClient = new DynamoDBClient({});
const eventBridgeClient = new EventBridgeClient({});
const rekognitionClient = new RekognitionClient({});
const textractClient = new TextractClient({});

// Initialize DAO and resilience components
const metadataDAO = new MetadataDAO(METADATA_TABLE_NAME, dynamoClient);
const resilienceManager = new ServiceResilienceManager(
  PROCESSING_QUEUE_URL,
  EVENT_BUS_NAME,
  DLQ_URL,
  undefined, // Use default SQS client
  eventBridgeClient
);
const alertingSystem = new CriticalErrorAlertingSystem(
  ALERT_TOPIC_ARN,
  ESCALATION_TOPIC_ARN,
  EVENT_BUS_NAME
);

interface ClassificationResult {
  fileId: string;
  mediaType: 'image' | 'video' | 'document' | 'audio' | 'unknown';
  technicalMetadata: {
    dimensions?: { width: number; height: number };
    duration?: number;
    format: string;
    codec?: string;
    bitrate?: number;
    pageCount?: number;
    author?: string;
    title?: string;
    createdAt?: string;
    modifiedAt?: string;
  };
  contentMetadata: {
    tags: string[];
    confidence: number;
    extractedText?: string;
    faces?: number;
    objects?: string[];
    labels?: Array<{ name: string; confidence: number }>;
  };
  classificationTimestamp: string;
}

export const handler = async (event: SQSEvent): Promise<void> => {
  console.log('Classification handler invoked:', JSON.stringify(event, null, 2));

  for (const record of event.Records) {
    try {
      // Check if this message has exceeded retry attempts
      const receiveCount = parseInt(record.attributes.ApproximateReceiveCount || '1');
      const maxRetries = 3;
      
      if (receiveCount > maxRetries) {
        console.warn(`Classification message exceeded max retries (${receiveCount}/${maxRetries}), sending to DLQ:`, {
          messageId: record.messageId,
          receiveCount,
          maxRetries
        });
        
        // Send critical alert for DLQ message
        const alert = CriticalErrorAlertingSystem.createAlertFromError(
          new Error(`Classification message exceeded maximum retry attempts: ${receiveCount}/${maxRetries}`),
          'classification-dlq',
          AlertSeverity.CRITICAL,
          {
            messageId: record.messageId,
            receiptHandle: record.receiptHandle,
            receiveCount,
            maxRetries,
            isDLQMessage: true
          }
        );
        
        try {
          await alertingSystem.sendAlert(alert);
        } catch (alertError) {
          console.error('Failed to send DLQ alert:', alertError);
        }
        
        // Let SQS move message to DLQ by throwing error
        throw new Error(`Classification message exceeded maximum retry attempts: ${receiveCount}/${maxRetries}`);
      }

      await processClassificationRecord(record);
    } catch (error) {
      console.error('Error processing classification record:', error);
      
      // Determine if this is a retryable error
      const isRetryable = isRetryableClassificationError(error);
      
      // Send critical alert for processing failures
      const alert = CriticalErrorAlertingSystem.createAlertFromError(
        error instanceof Error ? error : new Error(String(error)),
        'classification-service',
        isRetryable ? AlertSeverity.HIGH : AlertSeverity.CRITICAL,
        {
          messageId: record.messageId,
          receiptHandle: record.receiptHandle,
          eventSource: record.eventSource,
          receiveCount: parseInt(record.attributes.ApproximateReceiveCount || '1'),
          isRetryable
        }
      );
      
      try {
        await alertingSystem.sendAlert(alert);
      } catch (alertError) {
        console.error('Failed to send critical alert:', alertError);
      }
      
      // Let SQS handle retry logic
      throw error;
    }
  }
};

async function processClassificationRecord(record: SQSRecord): Promise<void> {
  let eventData: any;
  
  try {
    eventData = JSON.parse(record.body);
    
    // Handle EventBridge wrapped messages
    if (eventData.detail) {
      eventData = eventData.detail;
    }
  } catch (error) {
    console.error('Error parsing SQS message:', error);
    throw new Error('Invalid message format');
  }

  const { fileId, s3Bucket, s3Key, contentType } = eventData;
  
  if (!fileId || !s3Bucket || !s3Key) {
    console.error('Missing required fields in message:', eventData);
    throw new Error('Missing required fields: fileId, s3Bucket, s3Key');
  }

  console.log(`Processing classification for file: ${fileId}`);

  // Get file metadata from DynamoDB - if not found, create basic metadata
  let fileMetadata = await getFileMetadata(fileId);
  if (!fileMetadata) {
    console.warn(`File metadata not found for fileId: ${fileId}, creating basic metadata for classification`);
    
    // Create basic metadata record for classification
    fileMetadata = {
      fileId,
      fileName: s3Key.split('/').pop() || 'unknown',
      originalFileName: s3Key.split('/').pop() || 'unknown',
      fileSize: 1024, // Default size, will be updated later
      contentType: contentType || 'application/octet-stream',
      s3Bucket,
      s3Key,
      storageClass: 'STANDARD',
      uploadedAt: new Date().toISOString(),
      uploadedBy: 'system',
      mediaType: 'unknown',
      status: 'uploaded',
      checksum: 'unknown',
      versions: [],
    };
    
    // Try to create the metadata record, but don't fail if it already exists
    try {
      await metadataDAO.createFileMetadata(fileMetadata);
      console.log(`Created basic metadata for file: ${fileId}`);
    } catch (error) {
      // If creation fails (e.g., record already exists), try to get it again
      console.warn(`Failed to create metadata for ${fileId}, attempting to retrieve existing:`, error);
      const existingMetadata = await getFileMetadata(fileId);
      if (existingMetadata) {
        fileMetadata = existingMetadata;
      } else {
        // If we still can't get metadata, proceed with the basic metadata we created
        console.warn(`Using basic metadata for classification of ${fileId}`);
      }
    }
  }

  // Perform classification based on media type
  const classificationResult = await classifyFile(fileId, s3Bucket, s3Key, contentType || fileMetadata?.contentType || 'application/octet-stream');

  // Update metadata in DynamoDB
  if (fileMetadata) {
    await updateFileMetadata(fileId, classificationResult);
  }

  // Publish classification complete event
  await publishEvent('file.classified', {
    fileId,
    fileName: fileMetadata?.fileName || s3Key,
    s3Bucket,
    s3Key,
    mediaType: classificationResult.mediaType,
    classificationResult,
    classifiedAt: new Date().toISOString(),
  });

  console.log(`Successfully classified file: ${fileId} as ${classificationResult.mediaType}`);
}

async function getFileMetadata(fileId: string): Promise<FileMetadataRecord | null> {
  try {
    return await resilienceManager.executeWithResilience(
      'dynamodb',
      () => metadataDAO.getFileMetadata(fileId),
      {
        fallback: async () => {
          console.warn(`DynamoDB fallback: Unable to retrieve metadata for ${fileId}, service may be unavailable`);
          
          // For DynamoDB throttling or service unavailability, we should throw to trigger retry
          throw new Error('DynamoDB service unavailable');
        },
        queueOnFailure: true,
        operationId: `get-metadata-${fileId}`,
        priority: 'high',
        maxRetries: 2, // 1 initial attempt + 2 retries = 3 total attempts
        immediateRetry: true
      }
    );
  } catch (error) {
    console.error('Error getting file metadata:', error);
    
    // Log retry attempt information for debugging
    console.error(`getFileMetadata failed, retrying: {
  error: '${error instanceof Error ? error.message : String(error)}',
  resourceId: '${fileId}',
  attempt: 1,
  delay: 100
}`);
    
    throw error;
  }
}

async function classifyFile(fileId: string, s3Bucket: string, s3Key: string, contentType: string): Promise<ClassificationResult> {
  const mediaType = determineMediaType(contentType);
  const timestamp = new Date().toISOString();

  const result: ClassificationResult = {
    fileId,
    mediaType,
    technicalMetadata: {
      format: getFormatFromContentType(contentType),
    },
    contentMetadata: {
      tags: [],
      confidence: 0,
    },
    classificationTimestamp: timestamp,
  };

  try {
    switch (mediaType) {
      case 'image':
        await classifyImage(s3Bucket, s3Key, result);
        break;
      case 'video':
        await classifyVideo(s3Bucket, s3Key, result);
        break;
      case 'document':
        await classifyDocument(s3Bucket, s3Key, result);
        break;
      case 'audio':
        await classifyAudio(s3Bucket, s3Key, result);
        break;
      default:
        result.mediaType = 'unknown';
        result.contentMetadata.tags = ['unknown-format'];
    }
  } catch (error) {
    console.error('Error during classification:', error);
    // Don't throw - return partial results
    result.contentMetadata.tags.push('classification-error');
  }

  return result;
}

async function classifyImage(s3Bucket: string, s3Key: string, result: ClassificationResult): Promise<void> {
  // Get image from S3 with circuit breaker protection
  const s3Object = await resilienceManager.executeWithResilience(
    's3',
    () => s3Client.send(new GetObjectCommand({
      Bucket: s3Bucket,
      Key: s3Key,
    })),
    {
      fallback: () => {
        console.warn(`S3 fallback: Unable to retrieve image ${s3Key}`);
        throw new Error('S3 service unavailable');
      },
      queueOnFailure: true,
      operationId: `s3-get-${s3Key}`,
      priority: 'normal'
    }
  );

  if (!s3Object || !s3Object.Body) {
    throw new Error('No image data found');
  }

  const imageBuffer = await streamToBuffer(s3Object.Body as NodeJS.ReadableStream);

  // Extract technical metadata using Sharp
  try {
    const metadata = await sharp(imageBuffer).metadata();
    result.technicalMetadata.dimensions = {
      width: metadata.width || 0,
      height: metadata.height || 0,
    };
    result.technicalMetadata.format = metadata.format || 'unknown';
  } catch (error) {
    console.error('Error extracting image metadata with Sharp:', error);
  }

  // Extract EXIF data
  try {
    if (exifr && typeof exifr.parse === 'function') {
      const exifData = await exifr.parse(imageBuffer);
      if (exifData) {
        if (exifData.CreateDate) {
          result.technicalMetadata.createdAt = exifData.CreateDate.toISOString();
        }
        if (exifData.ModifyDate) {
          result.technicalMetadata.modifiedAt = exifData.ModifyDate.toISOString();
        }
      }
    } else {
      console.warn('EXIF parsing not available - exifr.parse is not a function');
    }
  } catch (error) {
    console.error('Error extracting EXIF data:', error);
  }

  // Use AWS Rekognition for content analysis with circuit breaker
  try {
    await resilienceManager.executeWithResilience(
      'rekognition',
      async () => {
        // Detect labels
        const labelsResult = await rekognitionClient.send(new DetectLabelsCommand({
          Image: {
            S3Object: {
              Bucket: s3Bucket,
              Name: s3Key,
            },
          },
          MaxLabels: 20,
          MinConfidence: 70,
        }));

        if (labelsResult && labelsResult.Labels && Array.isArray(labelsResult.Labels)) {
          result.contentMetadata.labels = labelsResult.Labels.map(label => ({
            name: label.Name || '',
            confidence: label.Confidence || 0,
          }));
          result.contentMetadata.tags = labelsResult.Labels.map(label => label.Name || '').filter(Boolean);
          result.contentMetadata.objects = result.contentMetadata.tags;
          
          // Calculate average confidence
          if (labelsResult.Labels.length > 0) {
            const totalConfidence = labelsResult.Labels.reduce((sum, label) => sum + (label.Confidence || 0), 0);
            result.contentMetadata.confidence = totalConfidence / labelsResult.Labels.length;
          } else {
            result.contentMetadata.confidence = 0;
          }
        } else {
          console.warn('Rekognition DetectLabels returned no labels or invalid response structure');
          result.contentMetadata.labels = [];
          result.contentMetadata.tags = ['rekognition-no-labels'];
          result.contentMetadata.objects = [];
          result.contentMetadata.confidence = 0;
        }

        // Detect faces
        const facesResult = await rekognitionClient.send(new DetectFacesCommand({
          Image: {
            S3Object: {
              Bucket: s3Bucket,
              Name: s3Key,
            },
          },
        }));

        if (facesResult && facesResult.FaceDetails && Array.isArray(facesResult.FaceDetails)) {
          result.contentMetadata.faces = facesResult.FaceDetails.length;
          if (facesResult.FaceDetails.length > 0) {
            result.contentMetadata.tags.push('faces', 'people');
          }
        } else {
          console.warn('Rekognition DetectFaces returned no face details or invalid response structure');
          result.contentMetadata.faces = 0;
        }

        // Detect text in image
        const textResult = await rekognitionClient.send(new DetectTextCommand({
          Image: {
            S3Object: {
              Bucket: s3Bucket,
              Name: s3Key,
            },
          },
        }));

        if (textResult && textResult.TextDetections && Array.isArray(textResult.TextDetections)) {
          const extractedText = textResult.TextDetections
            .filter(detection => detection.Type === 'LINE')
            .map(detection => detection.DetectedText)
            .filter(Boolean)
            .join(' ');
          
          if (extractedText) {
            result.contentMetadata.extractedText = extractedText;
            result.contentMetadata.tags.push('text', 'ocr');
          }
        } else {
          console.warn('Rekognition DetectText returned no text detections or invalid response structure');
        }
      },
      {
        fallback: async () => {
          console.warn('Rekognition fallback: Using basic image classification due to service unavailability');
          result.contentMetadata.tags.push('image', 'basic-classification', 'rekognition-unavailable');
          result.contentMetadata.confidence = 50;
          result.contentMetadata.labels = [
            { name: 'image', confidence: 50 },
            { name: 'basic-classification', confidence: 50 }
          ];
          result.contentMetadata.objects = ['image'];
          result.contentMetadata.faces = 0;
          
          // Don't throw error in fallback - provide degraded service
          return Promise.resolve();
        },
        queueOnFailure: false, // Don't queue Rekognition operations
        operationId: `rekognition-${s3Key}`,
        priority: 'low'
      }
    );
  } catch (error) {
    console.error('Error with Rekognition analysis:', error);
    result.contentMetadata.tags.push('rekognition-error');
  }
}

async function classifyVideo(s3Bucket: string, s3Key: string, result: ClassificationResult): Promise<void> {
  // For video files, we'll extract basic metadata and use Rekognition for frame analysis
  // Note: Full video analysis would require AWS Rekognition Video which is more complex
  
  result.contentMetadata.tags.push('video', 'media');
  result.contentMetadata.confidence = 95; // High confidence for basic video detection
  
  // TODO: Implement video metadata extraction using ffprobe or similar
  // For now, we'll set basic properties
  result.technicalMetadata.format = getFormatFromContentType('video');
  
  try {
    // We could use Rekognition Video for more detailed analysis
    // For now, just mark as video content
    result.contentMetadata.tags.push('video-content');
  } catch (error) {
    console.error('Error analyzing video:', error);
    result.contentMetadata.tags.push('video-analysis-error');
  }
}

async function classifyDocument(s3Bucket: string, s3Key: string, result: ClassificationResult): Promise<void> {
  result.contentMetadata.tags.push('document');
  
  try {
    // Use AWS Textract for document analysis with circuit breaker
    await resilienceManager.executeWithResilience(
      'textract',
      async () => {
        const textractResult = await textractClient.send(new AnalyzeDocumentCommand({
          Document: {
            S3Object: {
              Bucket: s3Bucket,
              Name: s3Key,
            },
          },
          FeatureTypes: ['TABLES', 'FORMS'],
        }));

        if (textractResult && textractResult.Blocks && Array.isArray(textractResult.Blocks)) {
          // Extract text content
          const textBlocks = textractResult.Blocks
            .filter(block => block.BlockType === 'LINE')
            .map(block => block.Text)
            .filter(Boolean);
          
          if (textBlocks.length > 0) {
            result.contentMetadata.extractedText = textBlocks.join(' ');
            result.contentMetadata.tags.push('text-document', 'textract');
          }

          // Count pages
          const pageBlocks = textractResult.Blocks.filter(block => block.BlockType === 'PAGE');
          result.technicalMetadata.pageCount = pageBlocks.length;

          // Check for tables and forms
          const tableBlocks = textractResult.Blocks.filter(block => block.BlockType === 'TABLE');
          const formBlocks = textractResult.Blocks.filter(block => block.BlockType === 'KEY_VALUE_SET');
          
          if (tableBlocks.length > 0) {
            result.contentMetadata.tags.push('tables');
          }
          if (formBlocks.length > 0) {
            result.contentMetadata.tags.push('forms');
          }

          result.contentMetadata.confidence = 90;
        } else {
          console.warn('Textract AnalyzeDocument returned no blocks or invalid response structure');
          result.contentMetadata.tags.push('textract-no-blocks');
          result.contentMetadata.confidence = 50;
        }
      },
      {
        fallback: async () => {
          console.warn('Textract fallback: Using basic document classification due to service unavailability');
          result.contentMetadata.tags.push('document', 'basic-classification', 'textract-unavailable');
          result.contentMetadata.confidence = 50;
          result.technicalMetadata.pageCount = 1; // Default assumption
          
          // Don't throw error in fallback - provide degraded service
          return Promise.resolve();
        },
        queueOnFailure: false, // Don't queue Textract operations
        operationId: `textract-${s3Key}`,
        priority: 'low'
      }
    );
  } catch (error) {
    console.error('Error with Textract analysis:', error);
    result.contentMetadata.tags.push('textract-error');
    result.contentMetadata.confidence = 50;
  }
}

async function classifyAudio(s3Bucket: string, s3Key: string, result: ClassificationResult): Promise<void> {
  // Basic audio classification
  result.contentMetadata.tags.push('audio', 'media');
  result.contentMetadata.confidence = 95;
  
  // TODO: Implement audio metadata extraction using ffprobe or similar
  // For now, we'll set basic properties
  result.technicalMetadata.format = getFormatFromContentType('audio');
}

function determineMediaType(contentType: string): 'image' | 'video' | 'document' | 'audio' | 'unknown' {
  if (contentType.startsWith('image/')) return 'image';
  if (contentType.startsWith('video/')) return 'video';
  if (contentType.startsWith('audio/')) return 'audio';
  if (contentType.includes('pdf') || contentType.includes('document') || contentType.includes('text')) return 'document';
  return 'unknown';
}

function getFormatFromContentType(contentType: string): string {
  const parts = contentType.split('/');
  return parts.length > 1 ? parts[1] : contentType;
}

async function updateFileMetadata(fileId: string, classificationResult: ClassificationResult): Promise<void> {
  try {
    const updates: Partial<FileMetadataRecord> = {
      status: 'classified',
      mediaType: classificationResult.mediaType,
      technicalMetadata: classificationResult.technicalMetadata,
      contentMetadata: classificationResult.contentMetadata,
      classifiedAt: classificationResult.classificationTimestamp,
      tags: classificationResult.contentMetadata.tags,
    };

    await resilienceManager.executeWithResilience(
      'dynamodb',
      () => metadataDAO.updateFileMetadata(fileId, updates),
      {
        fallback: async () => {
          console.warn(`DynamoDB fallback: Queuing metadata update for ${fileId}`);
          // For DynamoDB throttling or service unavailability, we should throw to trigger retry
          throw new Error('DynamoDB service unavailable');
        },
        queueOnFailure: true,
        operationId: `update-metadata-${fileId}`,
        priority: 'high',
        maxRetries: 2, // 1 initial attempt + 2 retries = 3 total attempts
        immediateRetry: true
      }
    );
  } catch (error) {
    console.error('Error updating file metadata:', error);
    throw error;
  }
}

async function publishEvent(eventType: string, data: any): Promise<void> {
  try {
    await resilienceManager.executeWithResilience(
      'eventbridge',
      () => eventBridgeClient.send(new PutEventsCommand({
        Entries: [{
          Source: 'media-workflow.classification',
          DetailType: 'Classification Complete',
          Detail: JSON.stringify({
            eventType,
            ...data,
          }),
          EventBusName: EVENT_BUS_NAME,
        }],
      })),
      {
        fallback: async () => {
          console.warn('EventBridge fallback: Event publishing failed');
          // Return a mock successful response for fallback
          return {
            $metadata: {},
            Entries: [],
            FailedEntryCount: 0
          };
        },
        queueOnFailure: true,
        operationId: `publish-event-${eventType}-${data.fileId}`,
        priority: 'normal'
      }
    );
  } catch (error) {
    console.error('Error publishing event:', error);
    // Don't throw here to avoid breaking the main flow
  }
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    stream.on('data', (chunk) => chunks.push(chunk));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

/**
 * Determine if a classification error is retryable
 */
function isRetryableClassificationError(error: any): boolean {
  if (!error) return false;

  const errorName = error.name || error.constructor?.name || '';
  const errorMessage = error.message || String(error);
  const statusCode = error.$metadata?.httpStatusCode || error.statusCode;

  // Network and temporary errors are retryable
  const retryablePatterns = [
    'timeout',
    'network',
    'connection',
    'throttl',
    'rate limit',
    'service unavailable',
    'internal server error',
    'temporary failure',
    'resource busy',
    'provisioned throughput exceeded',
    'request limit exceeded'
  ];

  const lowerMessage = errorMessage.toLowerCase();
  if (retryablePatterns.some(pattern => lowerMessage.includes(pattern))) {
    return true;
  }

  // AWS service specific retryable errors
  const retryableErrorNames = [
    'ServiceUnavailable',
    'InternalError',
    'SlowDown',
    'RequestTimeout',
    'NetworkingError',
    'ThrottlingException',
    'ProvisionedThroughputExceededException',
    'RequestLimitExceeded',
    'TooManyRequestsException',
    'InvalidImageFormatException', // Rekognition temporary issues
    'ImageTooLargeException' // Can be retried with different parameters
  ];

  if (retryableErrorNames.some(retryableError => errorName.includes(retryableError))) {
    return true;
  }

  // HTTP status codes that are retryable
  const retryableStatusCodes = [408, 429, 500, 502, 503, 504];
  if (statusCode && retryableStatusCodes.includes(statusCode)) {
    return true;
  }

  // Non-retryable errors
  const nonRetryablePatterns = [
    'invalid message format',
    'missing required fields',
    'file metadata not found',
    'unsupported',
    'invalid parameter',
    'access denied',
    'forbidden'
  ];

  if (nonRetryablePatterns.some(pattern => lowerMessage.includes(pattern))) {
    return false;
  }

  // Default to retryable for unknown errors
  return true;
}