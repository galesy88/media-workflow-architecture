import { S3Event, S3EventRecord } from 'aws-lambda';
import { S3Client, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient, UpdateItemCommand, GetItemCommand } from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { createHash } from 'crypto';
import { validateFileContent, DEFAULT_VALIDATION_CONFIG } from '../utils/file-validation';

// Environment variables
const METADATA_TABLE_NAME = process.env.METADATA_TABLE_NAME!;
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME!;
const NOTIFICATION_TOPIC_ARN = process.env.NOTIFICATION_TOPIC_ARN!;

// AWS clients
const s3Client = new S3Client({});
const dynamoClient = new DynamoDBClient({});
const eventBridgeClient = new EventBridgeClient({});
const snsClient = new SNSClient({});

interface ValidationResult {
  isValid: boolean;
  errors: string[];
  fileInfo?: {
    size: number;
    contentType: string;
    checksum: string;
    lastModified: Date;
  };
}

export const handler = async (event: S3Event): Promise<void> => {
  console.log('S3 upload handler invoked:', JSON.stringify(event, null, 2));

  for (const record of event.Records) {
    try {
      await processS3Record(record);
    } catch (error) {
      console.error('Error processing S3 record:', error);
      // Continue processing other records even if one fails
    }
  }
};

async function processS3Record(record: S3EventRecord): Promise<void> {
  const bucketName = record.s3.bucket.name;
  const objectKey = decodeURIComponent(record.s3.object.key.replace(/\+/g, ' '));
  const eventName = record.eventName;

  console.log(`Processing S3 event: ${eventName} for object: ${objectKey}`);

  // Only process ObjectCreated events
  if (!eventName.startsWith('ObjectCreated')) {
    console.log(`Ignoring event: ${eventName}`);
    return;
  }

  // Extract file ID from S3 metadata or object key
  const fileId = await extractFileId(bucketName, objectKey);
  if (!fileId) {
    console.error('Could not extract file ID from object:', objectKey);
    return;
  }

  // Validate the uploaded file
  const validationResult = await validateUploadedFile(bucketName, objectKey);
  
  if (validationResult.isValid && validationResult.fileInfo) {
    await handleValidFile(fileId, bucketName, objectKey, validationResult.fileInfo);
  } else {
    await handleInvalidFile(fileId, bucketName, objectKey, validationResult.errors);
  }
}

async function extractFileId(bucketName: string, objectKey: string): Promise<string | null> {
  try {
    // Try to get file ID from S3 object metadata
    const headResult = await s3Client.send(new HeadObjectCommand({
      Bucket: bucketName,
      Key: objectKey,
    }));

    if (headResult.Metadata && headResult.Metadata['file-id']) {
      return headResult.Metadata['file-id'];
    }

    // Fallback: extract from object key pattern (uploads/date/fileId/filename)
    const keyParts = objectKey.split('/');
    if (keyParts.length >= 3 && keyParts[0] === 'uploads') {
      return keyParts[2]; // fileId should be the third part
    }

    return null;
  } catch (error) {
    console.error('Error extracting file ID:', error);
    return null;
  }
}

async function validateUploadedFile(bucketName: string, objectKey: string): Promise<ValidationResult> {
  const errors: string[] = [];

  try {
    // Get object metadata and properties
    const headResult = await s3Client.send(new HeadObjectCommand({
      Bucket: bucketName,
      Key: objectKey,
    }));

    const size = headResult.ContentLength || 0;
    const contentType = headResult.ContentType || '';
    const lastModified = headResult.LastModified || new Date();

    // Validate file size using imported config
    if (size < DEFAULT_VALIDATION_CONFIG.minFileSize) {
      errors.push(`File size ${size} bytes is below minimum of ${DEFAULT_VALIDATION_CONFIG.minFileSize} byte`);
    }

    if (size > DEFAULT_VALIDATION_CONFIG.maxFileSize) {
      errors.push(`File size ${size} bytes exceeds maximum of ${DEFAULT_VALIDATION_CONFIG.maxFileSize} bytes`);
    }

    // Validate content type using imported config
    if (!contentType || !DEFAULT_VALIDATION_CONFIG.supportedMimeTypes.includes(contentType)) {
      errors.push(`Unsupported content type: ${contentType}`);
    }

    // Calculate checksum for file integrity
    let checksum = '';
    try {
      checksum = await calculateFileChecksum(bucketName, objectKey);
    } catch (error) {
      console.error('Error calculating checksum:', error);
      errors.push('Failed to calculate file checksum');
    }

    return {
      isValid: errors.length === 0,
      errors,
      fileInfo: errors.length === 0 ? {
        size,
        contentType,
        checksum,
        lastModified,
      } : undefined,
    };
  } catch (error) {
    console.error('Error validating file:', error);
    errors.push('Failed to validate file properties');
    return { isValid: false, errors };
  }
}

async function calculateFileChecksum(bucketName: string, objectKey: string): Promise<string> {
  const getObjectResult = await s3Client.send(new GetObjectCommand({
    Bucket: bucketName,
    Key: objectKey,
  }));

  if (!getObjectResult.Body) {
    throw new Error('No file body found');
  }

  const hash = createHash('sha256');
  const stream = getObjectResult.Body as NodeJS.ReadableStream;
  
  return new Promise((resolve, reject) => {
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function handleValidFile(
  fileId: string,
  bucketName: string,
  objectKey: string,
  fileInfo: { size: number; contentType: string; checksum: string; lastModified: Date }
): Promise<void> {
  try {
    // Update file metadata in DynamoDB
    await dynamoClient.send(new UpdateItemCommand({
      TableName: METADATA_TABLE_NAME,
      Key: marshall({ fileId }),
      UpdateExpression: 'SET #status = :status, #checksum = :checksum, #actualSize = :size, #uploadCompletedAt = :completedAt',
      ExpressionAttributeNames: {
        '#status': 'status',
        '#checksum': 'checksum',
        '#actualSize': 'actualSize',
        '#uploadCompletedAt': 'uploadCompletedAt',
      },
      ExpressionAttributeValues: marshall({
        ':status': 'uploaded',
        ':checksum': fileInfo.checksum,
        ':size': fileInfo.size,
        ':completedAt': new Date().toISOString(),
      }),
    }));

    // Publish file uploaded event
    await publishEvent('file.uploaded', {
      fileId,
      fileName: objectKey.split('/').pop(),
      fileSize: fileInfo.size,
      contentType: fileInfo.contentType,
      s3Bucket: bucketName,
      s3Key: objectKey,
      checksum: fileInfo.checksum,
      uploadedAt: new Date().toISOString(),
    });

    // Send success notification
    await sendNotification(
      `File ${objectKey} uploaded successfully. File ID: ${fileId}`,
      'File Upload Success'
    );

    console.log(`Successfully processed valid file: ${fileId}`);
  } catch (error) {
    console.error('Error handling valid file:', error);
    await handleProcessingError(fileId, `Failed to process uploaded file: ${error}`);
  }
}

async function handleInvalidFile(
  fileId: string,
  bucketName: string,
  objectKey: string,
  errors: string[]
): Promise<void> {
  try {
    // Update file metadata to mark as invalid
    await dynamoClient.send(new UpdateItemCommand({
      TableName: METADATA_TABLE_NAME,
      Key: marshall({ fileId }),
      UpdateExpression: 'SET #status = :status, #validationErrors = :errors, #uploadCompletedAt = :completedAt',
      ExpressionAttributeNames: {
        '#status': 'status',
        '#validationErrors': 'validationErrors',
        '#uploadCompletedAt': 'uploadCompletedAt',
      },
      ExpressionAttributeValues: marshall({
        ':status': 'validation_failed',
        ':errors': errors,
        ':completedAt': new Date().toISOString(),
      }),
    }));

    // Publish validation failed event
    await publishEvent('file.validation.failed', {
      fileId,
      fileName: objectKey.split('/').pop(),
      s3Bucket: bucketName,
      s3Key: objectKey,
      errors,
      failedAt: new Date().toISOString(),
    });

    // Send error notification
    await sendNotification(
      `File validation failed for ${objectKey}. Errors: ${errors.join(', ')}`,
      'File Validation Failed'
    );

    console.log(`File validation failed for ${fileId}:`, errors);
  } catch (error) {
    console.error('Error handling invalid file:', error);
    await handleProcessingError(fileId, `Failed to handle invalid file: ${error}`);
  }
}

async function handleProcessingError(fileId: string, errorMessage: string): Promise<void> {
  try {
    // Update file status to error
    await dynamoClient.send(new UpdateItemCommand({
      TableName: METADATA_TABLE_NAME,
      Key: marshall({ fileId }),
      UpdateExpression: 'SET #status = :status, #errorMessage = :error, #errorAt = :errorAt',
      ExpressionAttributeNames: {
        '#status': 'status',
        '#errorMessage': 'errorMessage',
        '#errorAt': 'errorAt',
      },
      ExpressionAttributeValues: marshall({
        ':status': 'error',
        ':error': errorMessage,
        ':errorAt': new Date().toISOString(),
      }),
    }));

    // Publish error event
    await publishEvent('error.occurred', {
      fileId,
      errorType: 'processing_error',
      errorMessage,
      severity: 'high',
      occurredAt: new Date().toISOString(),
    });

    // Send critical error notification
    await sendNotification(
      `Critical error processing file ${fileId}: ${errorMessage}`,
      'File Processing Error'
    );
  } catch (error) {
    console.error('Error handling processing error:', error);
    // Last resort - just log the error
  }
}

async function publishEvent(eventType: string, data: any): Promise<void> {
  try {
    await eventBridgeClient.send(new PutEventsCommand({
      Entries: [{
        Source: 'media-workflow.upload',
        DetailType: eventType,
        Detail: JSON.stringify(data),
        EventBusName: EVENT_BUS_NAME,
      }],
    }));
  } catch (error) {
    console.error('Error publishing event:', error);
    // Don't throw here to avoid breaking the main flow
  }
}

async function sendNotification(message: string, subject: string): Promise<void> {
  try {
    await snsClient.send(new PublishCommand({
      TopicArn: NOTIFICATION_TOPIC_ARN,
      Message: message,
      Subject: subject,
    }));
  } catch (error) {
    console.error('Error sending notification:', error);
    // Don't throw here to avoid breaking the main flow
  }
}