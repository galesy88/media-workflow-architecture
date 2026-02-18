import { APIGatewayProxyEvent, APIGatewayProxyResult, Context } from 'aws-lambda';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { DynamoDBClient, PutItemCommand, GetItemCommand, DeleteItemCommand } from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { randomUUID } from 'crypto';
import { validateFileUpload, generateS3Key, getMediaTypeFromContentType } from '../utils/file-validation';
import { logger } from '../utils/logger';
import { tracing, withTracing } from '../utils/tracing';
import { rateLimitMiddleware } from '../utils/rate-limiter';
import { resourceContentionManager } from '../utils/resource-contention-manager';

// Environment variables
const MEDIA_BUCKET_NAME = process.env.MEDIA_BUCKET_NAME!;
const METADATA_TABLE_NAME = process.env.METADATA_TABLE_NAME!;
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME!;
const NOTIFICATION_TOPIC_ARN = process.env.NOTIFICATION_TOPIC_ARN!;

// AWS clients
const s3Client = new S3Client({});
const dynamoClient = new DynamoDBClient({});
const eventBridgeClient = new EventBridgeClient({});
const snsClient = new SNSClient({});

interface UploadRequest {
  fileName: string;
  fileSize: number;
  contentType: string;
  metadata?: Record<string, string>;
}

interface FileMetadata {
  fileId: string;
  fileName: string;
  originalFileName: string;
  fileSize: number;
  contentType: string;
  mediaType: string;
  uploadedAt: string;
  uploadedBy: string;
  s3Key: string;
  s3Bucket: string;
  checksum?: string;
  status: string;
  metadata?: Record<string, string>;
}

export const handler = withTracing('upload-handler', async (event: APIGatewayProxyEvent, context: Context): Promise<APIGatewayProxyResult> => {
  const startTime = Date.now();
  
  logger.logLambdaStart(event, context);
  
  // Set up tracing context
  const traceContext = tracing.extractTraceContext(event);
  tracing.addAnnotation('httpMethod', event.httpMethod);
  tracing.addAnnotation('resource', event.resource);
  
  logger.info('Upload handler invoked', {
    requestId: context.awsRequestId,
    httpMethod: event.httpMethod,
    resource: event.resource,
    userAgent: event.headers['User-Agent'],
    sourceIp: event.requestContext.identity.sourceIp,
    traceId: tracing.getTraceId(),
  });

  try {
    const { httpMethod, resource, pathParameters, queryStringParameters, body } = event;

    let result: APIGatewayProxyResult;

    // Route based on HTTP method and resource
    switch (`${httpMethod} ${resource}`) {
      case 'POST /upload':
        result = await tracing.traceFunction(
          'direct_upload_handler',
          () => handleDirectUpload(event, context),
          { ...traceContext, operation: 'direct_upload' }
        );
        break;
      
      case 'GET /upload/presigned':
        result = await tracing.traceFunction(
          'presigned_url_handler',
          () => handlePresignedUrlGeneration(queryStringParameters as Record<string, string> | null, context),
          { ...traceContext, operation: 'presigned_url' }
        );
        break;
      
      case 'GET /upload/{fileId}':
        result = await tracing.traceFunction(
          'get_metadata_handler',
          () => handleGetFileMetadata(pathParameters?.fileId, context),
          { ...traceContext, operation: 'get_metadata', fileId: pathParameters?.fileId }
        );
        break;
      
      case 'DELETE /upload/{fileId}':
        result = await tracing.traceFunction(
          'delete_file_handler',
          () => handleDeleteFile(pathParameters?.fileId, context),
          { ...traceContext, operation: 'delete_file', fileId: pathParameters?.fileId }
        );
        break;
      
      default:
        logger.warn('Endpoint not found', {
          requestId: context.awsRequestId,
          httpMethod,
          resource,
        });
        tracing.addAnnotation('error', 'endpoint_not_found');
        result = createErrorResponse(404, 'NOT_FOUND', 'Endpoint not found');
    }

    const duration = Date.now() - startTime;
    tracing.addMetadata('performance', {
      duration,
      statusCode: result.statusCode,
      success: result.statusCode < 400,
    });

    logger.logLambdaEnd(context, duration);
    logger.performance('upload_handler', duration, {
      requestId: context.awsRequestId,
      statusCode: result.statusCode,
      httpMethod,
      resource,
      traceId: tracing.getTraceId(),
    });

    return result;
  } catch (error) {
    const duration = Date.now() - startTime;
    tracing.addAnnotation('error', 'handler_exception');
    tracing.addMetadata('error', {
      message: (error as Error).message,
      stack: (error as Error).stack,
    });

    logger.logLambdaError(error as Error, context);
    logger.performance('upload_handler', duration, {
      requestId: context.awsRequestId,
      statusCode: 500,
      error: (error as Error).message,
      traceId: tracing.getTraceId(),
    });
    
    return createErrorResponse(500, 'INTERNAL_ERROR', 'Internal server error');
  }
});

async function handleDirectUpload(event: APIGatewayProxyEvent, context: Context): Promise<APIGatewayProxyResult> {
  const startTime = Date.now();
  const sourceIp = event.requestContext.identity.sourceIp;
  
  logger.info('Processing direct upload request', {
    requestId: context.awsRequestId,
    operation: 'direct_upload',
    sourceIp
  });

  // Check rate limits first
  try {
    const rateLimitResult = await rateLimitMiddleware.checkRateLimit(
      'upload',
      'direct_upload',
      sourceIp,
      'api-user' // TODO: Extract from authentication context
    );

    if (!rateLimitResult.allowed) {
      logger.warn('Upload rate limit exceeded', {
        requestId: context.awsRequestId,
        sourceIp,
        retryAfter: rateLimitResult.retryAfter
      });

      return {
        statusCode: 429,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Retry-After': String(rateLimitResult.retryAfter),
          'X-RateLimit-Remaining': String(rateLimitResult.remaining),
          'X-RateLimit-Reset': String(rateLimitResult.resetTime)
        },
        body: JSON.stringify({
          error: {
            code: 'RATE_LIMIT_EXCEEDED',
            message: `Too many upload requests. Try again in ${rateLimitResult.retryAfter} seconds.`,
            retryAfter: rateLimitResult.retryAfter,
            resetTime: rateLimitResult.resetTime
          }
        })
      };
    }
  } catch (error) {
    logger.error('Error checking rate limit', {
      requestId: context.awsRequestId,
      sourceIp,
      error: error instanceof Error ? error.message : String(error)
    });
    // Continue with upload if rate limit check fails
  }

  if (!event.body) {
    logger.warn('Missing request body for direct upload', {
      requestId: context.awsRequestId,
    });
    return createErrorResponse(400, 'MISSING_BODY', 'Request body is required');
  }

  let uploadRequest: UploadRequest;
  try {
    uploadRequest = JSON.parse(event.body);
    logger.debug('Parsed upload request', {
      requestId: context.awsRequestId,
      fileName: uploadRequest.fileName,
      fileSize: uploadRequest.fileSize,
      contentType: uploadRequest.contentType,
    });
  } catch (error) {
    logger.warn('Invalid JSON in request body', {
      requestId: context.awsRequestId,
    }, error as Error);
    return createErrorResponse(400, 'INVALID_JSON', 'Invalid JSON in request body');
  }

  // Validate request
  const validationResult = validateFileUpload(uploadRequest.fileName, uploadRequest.fileSize, uploadRequest.contentType);
  if (!validationResult.isValid) {
    logger.warn('File validation failed', {
      requestId: context.awsRequestId,
      fileName: uploadRequest.fileName,
      errors: validationResult.errors,
    });
    return createErrorResponse(400, 'VALIDATION_ERROR', validationResult.errors.join('; '));
  }

  const fileId = randomUUID();
  const timestamp = new Date().toISOString();
  const s3Key = generateS3Key(fileId, uploadRequest.fileName);
  const mediaType = getMediaTypeFromContentType(uploadRequest.contentType);
  
  logger.info('Generated file metadata', {
    requestId: context.awsRequestId,
    fileId,
    s3Key,
    mediaType,
  });

  // Execute upload operations with resource contention management
  try {
    const presignedUrl = await resourceContentionManager.executeWithConcurrencyControl(
      's3',
      'presigned-url',
      async () => {
        return await getSignedUrl(
          s3Client,
          new PutObjectCommand({
            Bucket: MEDIA_BUCKET_NAME,
            Key: s3Key,
            ContentType: uploadRequest.contentType,
            ContentLength: uploadRequest.fileSize,
            Metadata: {
              'original-filename': uploadRequest.fileName,
              'file-id': fileId,
              'uploaded-at': timestamp,
              ...uploadRequest.metadata,
            },
          }),
          { expiresIn: 3600 } // 1 hour
        );
      },
      {
        priority: 'normal',
        sourceIp,
        userId: 'api-user'
      }
    );

    logger.info('Generated presigned URL', {
      requestId: context.awsRequestId,
      fileId,
      expiresIn: 3600,
    });

    // Store initial metadata in DynamoDB with resource management
    const fileMetadata: FileMetadata = {
      fileId,
      fileName: uploadRequest.fileName,
      originalFileName: uploadRequest.fileName,
      fileSize: uploadRequest.fileSize,
      contentType: uploadRequest.contentType,
      mediaType,
      uploadedAt: timestamp,
      uploadedBy: 'api-user', // TODO: Extract from authentication context
      s3Key,
      s3Bucket: MEDIA_BUCKET_NAME,
      status: 'uploading',
      metadata: uploadRequest.metadata,
    };

    await resourceContentionManager.executeWithConcurrencyControl(
      'dynamodb',
      'write',
      async () => {
        await tracing.traceDatabaseOperation(
          'put_item',
          METADATA_TABLE_NAME,
          fileId,
          () => dynamoClient.send(new PutItemCommand({
            TableName: METADATA_TABLE_NAME,
            Item: marshall(fileMetadata, { removeUndefinedValues: true }),
          })),
          { fileId, fileName: uploadRequest.fileName }
        );
      },
      {
        priority: 'high', // Metadata writes are high priority
        sourceIp,
        userId: 'api-user'
      }
    );

    logger.audit('file_metadata_created', `file:${fileId}`, 'success', {
      requestId: context.awsRequestId,
      fileId,
      fileName: uploadRequest.fileName,
    });

    const duration = Date.now() - startTime;
    logger.performance('direct_upload_processing', duration, {
      requestId: context.awsRequestId,
      fileId,
      fileSize: uploadRequest.fileSize,
    });

    logger.logBusinessMetric('PresignedUrlsGenerated', 1, {
      mediaType,
      operation: 'direct_upload',
    });

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      body: JSON.stringify({
        fileId,
        uploadUrl: presignedUrl,
        expiresAt: new Date(Date.now() + 3600000).toISOString(), // 1 hour from now
        s3Key,
      }),
    };
  } catch (error) {
    // Check if it's a rate limit error
    if ((error as any).statusCode === 429) {
      return {
        statusCode: 429,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Retry-After': String((error as any).retryAfter || 60),
        },
        body: JSON.stringify({
          error: {
            code: 'RESOURCE_BUSY',
            message: error instanceof Error ? error.message : String(error),
            retryAfter: (error as any).retryAfter || 60
          }
        })
      };
    }

    // Check if it's a queue full error
    if ((error as any).statusCode === 503) {
      return {
        statusCode: 503,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*',
          'Retry-After': '30',
        },
        body: JSON.stringify({
          error: {
            code: 'SERVICE_BUSY',
            message: 'Service is currently busy. Please try again later.',
            retryAfter: 30
          }
        })
      };
    }

    logger.error('Error creating presigned URL', {
      requestId: context.awsRequestId,
      fileId,
      fileName: uploadRequest.fileName,
    }, error as Error);
    
    return createErrorResponse(500, 'PRESIGNED_URL_ERROR', 'Failed to create upload URL');
  }
}

async function handlePresignedUrlGeneration(queryParams: Record<string, string> | null, context: Context): Promise<APIGatewayProxyResult> {
  const startTime = Date.now();
  
  logger.info('Processing presigned URL generation request', {
    requestId: context.awsRequestId,
    operation: 'presigned_url_generation',
  });

  if (!queryParams) {
    logger.warn('Missing query parameters for presigned URL generation', {
      requestId: context.awsRequestId,
    });
    return createErrorResponse(400, 'MISSING_PARAMS', 'Query parameters are required');
  }

  const { fileName, fileSize, contentType } = queryParams;
  
  if (!fileName || !fileSize || !contentType) {
    logger.warn('Missing required parameters for presigned URL generation', {
      requestId: context.awsRequestId,
      providedParams: Object.keys(queryParams),
    });
    return createErrorResponse(400, 'MISSING_REQUIRED_PARAMS', 'fileName, fileSize, and contentType are required');
  }

  const uploadRequest: UploadRequest = {
    fileName,
    fileSize: parseInt(fileSize, 10),
    contentType,
  };

  logger.debug('Parsed presigned URL request', {
    requestId: context.awsRequestId,
    fileName: uploadRequest.fileName,
    fileSize: uploadRequest.fileSize,
    contentType: uploadRequest.contentType,
  });

  // Validate request
  const validationResult = validateFileUpload(uploadRequest.fileName, uploadRequest.fileSize, uploadRequest.contentType);
  if (!validationResult.isValid) {
    logger.warn('File validation failed for presigned URL', {
      requestId: context.awsRequestId,
      fileName: uploadRequest.fileName,
      errors: validationResult.errors,
    });
    return createErrorResponse(400, 'VALIDATION_ERROR', validationResult.errors.join('; '));
  }

  const fileId = randomUUID();
  const timestamp = new Date().toISOString();
  const s3Key = generateS3Key(fileId, fileName);
  const mediaType = getMediaTypeFromContentType(contentType);

  logger.info('Generated file metadata for presigned URL', {
    requestId: context.awsRequestId,
    fileId,
    s3Key,
    mediaType,
  });

  try {
    const presignedUrl = await getSignedUrl(
      s3Client,
      new PutObjectCommand({
        Bucket: MEDIA_BUCKET_NAME,
        Key: s3Key,
        ContentType: contentType,
        ContentLength: uploadRequest.fileSize,
        Metadata: {
          'original-filename': fileName,
          'file-id': fileId,
          'uploaded-at': timestamp,
        },
      }),
      { expiresIn: 3600 } // 1 hour
    );

    logger.info('Generated presigned URL successfully', {
      requestId: context.awsRequestId,
      fileId,
      expiresIn: 3600,
    });

    // Store initial metadata in DynamoDB
    const fileMetadata: FileMetadata = {
      fileId,
      fileName,
      originalFileName: fileName,
      fileSize: uploadRequest.fileSize,
      contentType,
      mediaType,
      uploadedAt: timestamp,
      uploadedBy: 'api-user', // TODO: Extract from authentication context
      s3Key,
      s3Bucket: MEDIA_BUCKET_NAME,
      status: 'uploading',
    };

    await dynamoClient.send(new PutItemCommand({
      TableName: METADATA_TABLE_NAME,
      Item: marshall(fileMetadata, { removeUndefinedValues: true }),
    }));

    logger.audit('file_metadata_created', `file:${fileId}`, 'success', {
      requestId: context.awsRequestId,
      fileId,
      fileName,
    });

    const duration = Date.now() - startTime;
    logger.performance('presigned_url_generation', duration, {
      requestId: context.awsRequestId,
      fileId,
      fileSize: uploadRequest.fileSize,
    });

    logger.logBusinessMetric('PresignedUrlsGenerated', 1, {
      mediaType,
      operation: 'presigned_url',
    });

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      body: JSON.stringify({
        fileId,
        uploadUrl: presignedUrl,
        expiresAt: new Date(Date.now() + 3600000).toISOString(),
        s3Key,
      }),
    };
  } catch (error) {
    logger.error('Error generating presigned URL', {
      requestId: context.awsRequestId,
      fileId,
      fileName,
    }, error as Error);
    
    return createErrorResponse(500, 'PRESIGNED_URL_ERROR', 'Failed to generate presigned URL');
  }
}

async function handleGetFileMetadata(fileId: string | undefined, context: Context): Promise<APIGatewayProxyResult> {
  logger.info('Processing get file metadata request', {
    requestId: context.awsRequestId,
    operation: 'get_file_metadata',
    fileId,
  });

  if (!fileId) {
    logger.warn('Missing file ID for metadata retrieval', {
      requestId: context.awsRequestId,
    });
    return createErrorResponse(400, 'MISSING_FILE_ID', 'File ID is required');
  }

  try {
    const result = await tracing.traceDatabaseOperation(
      'get_item',
      METADATA_TABLE_NAME,
      fileId,
      () => dynamoClient.send(new GetItemCommand({
        TableName: METADATA_TABLE_NAME,
        Key: marshall({ fileId }),
      })),
      { fileId }
    );

    if (!result.Item) {
      logger.warn('File not found for metadata retrieval', {
        requestId: context.awsRequestId,
        fileId,
      });
      return createErrorResponse(404, 'FILE_NOT_FOUND', 'File not found');
    }

    const fileMetadata = unmarshall(result.Item);
    
    logger.info('Successfully retrieved file metadata', {
      requestId: context.awsRequestId,
      fileId,
      fileName: fileMetadata.fileName,
      status: fileMetadata.status,
    });

    logger.audit('file_metadata_accessed', `file:${fileId}`, 'success', {
      requestId: context.awsRequestId,
      fileId,
      fileName: fileMetadata.fileName,
    });

    logger.logBusinessMetric('FileMetadataRequests', 1, {
      mediaType: fileMetadata.mediaType,
      status: fileMetadata.status,
    });
    
    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      body: JSON.stringify(fileMetadata),
    };
  } catch (error) {
    logger.error('Error retrieving file metadata', {
      requestId: context.awsRequestId,
      fileId,
    }, error as Error);
    
    return createErrorResponse(500, 'METADATA_ERROR', 'Failed to retrieve file metadata');
  }
}

async function handleDeleteFile(fileId: string | undefined, context: Context): Promise<APIGatewayProxyResult> {
  const startTime = Date.now();
  
  logger.info('Processing file deletion request', {
    requestId: context.awsRequestId,
    operation: 'delete_file',
    fileId,
  });

  if (!fileId) {
    logger.warn('Missing file ID for deletion', {
      requestId: context.awsRequestId,
    });
    return createErrorResponse(400, 'MISSING_FILE_ID', 'File ID is required');
  }

  try {
    // Get file metadata first
    const metadataResult = await dynamoClient.send(new GetItemCommand({
      TableName: METADATA_TABLE_NAME,
      Key: marshall({ fileId }),
    }));

    if (!metadataResult.Item) {
      logger.warn('File not found for deletion', {
        requestId: context.awsRequestId,
        fileId,
      });
      return createErrorResponse(404, 'FILE_NOT_FOUND', 'File not found');
    }

    const fileMetadata = unmarshall(metadataResult.Item) as FileMetadata;

    logger.info('Found file for deletion', {
      requestId: context.awsRequestId,
      fileId,
      fileName: fileMetadata.fileName,
      s3Key: fileMetadata.s3Key,
    });

    // Delete from S3
    await tracing.traceExternalCall(
      's3',
      'delete_object',
      () => s3Client.send(new DeleteObjectCommand({
        Bucket: fileMetadata.s3Bucket,
        Key: fileMetadata.s3Key,
      })),
      { fileId, s3Bucket: fileMetadata.s3Bucket, s3Key: fileMetadata.s3Key }
    );

    logger.info('Deleted file from S3', {
      requestId: context.awsRequestId,
      fileId,
      s3Bucket: fileMetadata.s3Bucket,
      s3Key: fileMetadata.s3Key,
    });

    // Delete from DynamoDB
    await tracing.traceDatabaseOperation(
      'delete_item',
      METADATA_TABLE_NAME,
      fileId,
      () => dynamoClient.send(new DeleteItemCommand({
        TableName: METADATA_TABLE_NAME,
        Key: marshall({ fileId }),
      })),
      { fileId }
    );

    logger.info('Deleted file metadata from DynamoDB', {
      requestId: context.awsRequestId,
      fileId,
    });

    // Publish deletion event
    await publishEvent('file.deleted', {
      fileId,
      fileName: fileMetadata.fileName,
      s3Bucket: fileMetadata.s3Bucket,
      s3Key: fileMetadata.s3Key,
      deletedAt: new Date().toISOString(),
    }, context);

    logger.audit('file_deleted', `file:${fileId}`, 'success', {
      requestId: context.awsRequestId,
      fileId,
      fileName: fileMetadata.fileName,
    }, {
      s3Bucket: fileMetadata.s3Bucket,
      s3Key: fileMetadata.s3Key,
      fileSize: fileMetadata.fileSize,
    });

    const duration = Date.now() - startTime;
    logger.performance('file_deletion', duration, {
      requestId: context.awsRequestId,
      fileId,
      fileSize: fileMetadata.fileSize,
    });

    logger.logBusinessMetric('FilesDeleted', 1, {
      mediaType: fileMetadata.mediaType,
    });

    return {
      statusCode: 200,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*',
      },
      body: JSON.stringify({
        message: 'File deleted successfully',
        fileId,
      }),
    };
  } catch (error) {
    logger.error('Error deleting file', {
      requestId: context.awsRequestId,
      fileId,
    }, error as Error);
    
    return createErrorResponse(500, 'DELETE_ERROR', 'Failed to delete file');
  }
}

async function publishEvent(eventType: string, data: any, context?: Context): Promise<void> {
  await tracing.traceExternalCall(
    'eventbridge',
    'put_events',
    async () => {
      try {
        await eventBridgeClient.send(new PutEventsCommand({
          Entries: [{
            Source: 'media-workflow.upload',
            DetailType: eventType,
            Detail: JSON.stringify(data),
            EventBusName: EVENT_BUS_NAME,
          }],
        }));

        logger.info('Successfully published event', {
          requestId: context?.awsRequestId,
          eventType,
          source: 'media-workflow.upload',
          fileId: data.fileId,
        });
      } catch (error) {
        logger.error('Error publishing event', {
          requestId: context?.awsRequestId,
          eventType,
          source: 'media-workflow.upload',
          fileId: data.fileId,
        }, error as Error);
        throw error; // Re-throw to be caught by tracing
      }
    },
    { eventType, fileId: data.fileId }
  ).catch((error) => {
    // Don't throw here to avoid breaking the main flow
    logger.warn('Event publishing failed but continuing', {
      requestId: context?.awsRequestId,
      eventType,
      error: error.message,
    });
  });
}

async function sendNotification(message: string, subject: string, context?: Context): Promise<void> {
  try {
    await snsClient.send(new PublishCommand({
      TopicArn: NOTIFICATION_TOPIC_ARN,
      Message: message,
      Subject: subject,
    }));

    logger.info('Successfully sent notification', {
      requestId: context?.awsRequestId,
      subject,
      topicArn: NOTIFICATION_TOPIC_ARN,
    });
  } catch (error) {
    logger.error('Error sending notification', {
      requestId: context?.awsRequestId,
      subject,
      topicArn: NOTIFICATION_TOPIC_ARN,
    }, error as Error);
    // Don't throw here to avoid breaking the main flow
  }
}

function createErrorResponse(statusCode: number, errorCode: string, message: string): APIGatewayProxyResult {
  const errorResponse = {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
    },
    body: JSON.stringify({
      error: {
        code: errorCode,
        message,
        timestamp: new Date().toISOString(),
      },
    }),
  };

  logger.warn('Returning error response', {
    statusCode,
    errorCode,
    message,
  });

  return errorResponse;
}