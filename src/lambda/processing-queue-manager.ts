import { SQSEvent, SQSRecord } from 'aws-lambda';
import { SQSClient, SendMessageCommand, GetQueueAttributesCommand, ChangeMessageVisibilityCommand } from '@aws-sdk/client-sqs';
import { DynamoDBClient, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { randomUUID } from 'crypto';
import { ProcessingJobType, ProcessingStatus } from '../types/media';

// Environment variables
const PROCESSING_QUEUE_URL = process.env.PROCESSING_QUEUE_URL!;
const HIGH_PRIORITY_QUEUE_URL = process.env.HIGH_PRIORITY_QUEUE_URL!;
const PROCESSING_TABLE_NAME = process.env.PROCESSING_TABLE_NAME!;
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME!;

// AWS clients
const sqsClient = new SQSClient({});
const dynamoClient = new DynamoDBClient({});
const eventBridgeClient = new EventBridgeClient({});

interface ProcessingQueueRequest {
  fileId: string;
  jobType: ProcessingJobType;
  priority: 'low' | 'normal' | 'high';
  parameters: Record<string, any>;
  s3Bucket: string;
  s3Key: string;
  contentType: string;
  retryCount?: number;
  maxRetries?: number;
}

interface QueueMetrics {
  queueUrl: string;
  approximateNumberOfMessages: number;
  approximateNumberOfMessagesNotVisible: number;
  approximateNumberOfMessagesDelayed: number;
}

export const handler = async (event: SQSEvent): Promise<void> => {
  console.log('Processing queue manager invoked:', JSON.stringify(event, null, 2));

  for (const record of event.Records) {
    try {
      await processQueueManagementRecord(record);
    } catch (error) {
      console.error('Error processing queue management record:', error);
      // Let SQS handle retry logic
      throw error;
    }
  }
};

async function processQueueManagementRecord(record: SQSRecord): Promise<void> {
  let queueRequest: ProcessingQueueRequest;
  
  try {
    const eventData = JSON.parse(record.body);
    
    // Handle EventBridge wrapped messages
    if (eventData.detail) {
      queueRequest = eventData.detail;
    } else {
      queueRequest = eventData;
    }
  } catch (error) {
    console.error('Error parsing SQS message:', error);
    throw new Error('Invalid message format');
  }

  const { fileId, jobType, priority, parameters, s3Bucket, s3Key, contentType } = queueRequest;
  
  if (!fileId || !jobType || !s3Bucket || !s3Key) {
    console.error('Missing required fields in message:', queueRequest);
    throw new Error('Missing required fields: fileId, jobType, s3Bucket, s3Key');
  }

  console.log(`Managing queue for ${jobType} processing of file: ${fileId} with priority: ${priority}`);

  try {
    // Check if job already exists and is in progress
    const existingJob = await checkExistingJob(fileId, jobType);
    if (existingJob && existingJob.status === ProcessingStatus.IN_PROGRESS) {
      console.log(`Job already in progress for file ${fileId}, job type ${jobType}`);
      return;
    }

    // Get queue metrics to determine load balancing
    const queueMetrics = await getQueueMetrics();
    
    // Determine target queue based on priority and load
    const targetQueue = determineTargetQueue(priority, queueMetrics);
    
    // Enqueue processing job
    await enqueueProcessingJob(targetQueue, queueRequest);
    
    // Update job status in database
    await updateJobStatus(fileId, jobType, ProcessingStatus.PENDING);
    
    // Publish queue management event
    await publishEvent('processing.queued', {
      fileId,
      jobType,
      priority,
      targetQueue: targetQueue.replace(process.env.AWS_REGION || 'us-east-1', '').split('/').pop(),
      queuedAt: new Date().toISOString(),
    });

    console.log(`Successfully queued ${jobType} for file: ${fileId} in ${targetQueue}`);
  } catch (error) {
    console.error(`Error managing queue for file ${fileId}:`, error);
    
    // Publish error event
    await publishEvent('error.queue-management', {
      fileId,
      jobType,
      errorCode: 'QUEUE_MANAGEMENT_FAILED',
      errorMessage: error instanceof Error ? error.message : String(error),
      retryable: true,
    });
    
    throw error;
  }
}

async function checkExistingJob(fileId: string, jobType: ProcessingJobType): Promise<any> {
  try {
    const result = await dynamoClient.send(new QueryCommand({
      TableName: PROCESSING_TABLE_NAME,
      IndexName: 'FileIdJobTypeIndex', // Assuming this GSI exists
      KeyConditionExpression: 'fileId = :fileId AND jobType = :jobType',
      ExpressionAttributeValues: marshall({
        ':fileId': fileId,
        ':jobType': jobType,
      }),
      ScanIndexForward: false, // Get most recent first
      Limit: 1,
    }));

    if (result.Items && result.Items.length > 0) {
      return unmarshall(result.Items[0]);
    }
    
    return null;
  } catch (error) {
    console.error('Error checking existing job:', error);
    return null; // Don't fail the operation if we can't check
  }
}

async function getQueueMetrics(): Promise<QueueMetrics[]> {
  const queues = [PROCESSING_QUEUE_URL, HIGH_PRIORITY_QUEUE_URL];
  const metrics: QueueMetrics[] = [];

  for (const queueUrl of queues) {
    try {
      const result = await sqsClient.send(new GetQueueAttributesCommand({
        QueueUrl: queueUrl,
        AttributeNames: [
          'ApproximateNumberOfMessages',
          'ApproximateNumberOfMessagesNotVisible',
          'ApproximateNumberOfMessagesDelayed',
        ],
      }));

      metrics.push({
        queueUrl,
        approximateNumberOfMessages: parseInt(result.Attributes?.ApproximateNumberOfMessages || '0'),
        approximateNumberOfMessagesNotVisible: parseInt(result.Attributes?.ApproximateNumberOfMessagesNotVisible || '0'),
        approximateNumberOfMessagesDelayed: parseInt(result.Attributes?.ApproximateNumberOfMessagesDelayed || '0'),
      });
    } catch (error) {
      console.error(`Error getting metrics for queue ${queueUrl}:`, error);
      // Add default metrics if we can't get actual ones
      metrics.push({
        queueUrl,
        approximateNumberOfMessages: 0,
        approximateNumberOfMessagesNotVisible: 0,
        approximateNumberOfMessagesDelayed: 0,
      });
    }
  }

  return metrics;
}

function determineTargetQueue(priority: string, queueMetrics: QueueMetrics[]): string {
  // High priority always goes to high priority queue
  if (priority === 'high') {
    return HIGH_PRIORITY_QUEUE_URL;
  }

  // For normal and low priority, consider load balancing
  const normalQueue = queueMetrics.find(m => m.queueUrl === PROCESSING_QUEUE_URL);
  const highPriorityQueue = queueMetrics.find(m => m.queueUrl === HIGH_PRIORITY_QUEUE_URL);

  if (!normalQueue || !highPriorityQueue) {
    return PROCESSING_QUEUE_URL; // Default fallback
  }

  // If normal queue is heavily loaded and high priority queue is relatively free, use high priority
  const normalQueueLoad = normalQueue.approximateNumberOfMessages + normalQueue.approximateNumberOfMessagesNotVisible;
  const highPriorityQueueLoad = highPriorityQueue.approximateNumberOfMessages + highPriorityQueue.approximateNumberOfMessagesNotVisible;

  // Load balancing logic: if normal queue has more than 100 messages and high priority has less than 50, use high priority
  if (normalQueueLoad > 100 && highPriorityQueueLoad < 50 && priority === 'normal') {
    return HIGH_PRIORITY_QUEUE_URL;
  }

  return PROCESSING_QUEUE_URL;
}

async function enqueueProcessingJob(queueUrl: string, queueRequest: ProcessingQueueRequest): Promise<void> {
  const messageBody = {
    fileId: queueRequest.fileId,
    jobType: queueRequest.jobType,
    parameters: queueRequest.parameters,
    s3Bucket: queueRequest.s3Bucket,
    s3Key: queueRequest.s3Key,
    contentType: queueRequest.contentType,
    priority: queueRequest.priority,
    retryCount: queueRequest.retryCount || 0,
    maxRetries: queueRequest.maxRetries || 3,
    enqueuedAt: new Date().toISOString(),
  };

  // Calculate delay based on priority and retry count
  let delaySeconds = 0;
  if (queueRequest.retryCount && queueRequest.retryCount > 0) {
    // Exponential backoff for retries: 2^retryCount * 30 seconds
    delaySeconds = Math.min(Math.pow(2, queueRequest.retryCount) * 30, 900); // Max 15 minutes
  } else if (queueRequest.priority === 'low') {
    delaySeconds = 60; // 1 minute delay for low priority
  }

  try {
    await sqsClient.send(new SendMessageCommand({
      QueueUrl: queueUrl,
      MessageBody: JSON.stringify(messageBody),
      DelaySeconds: delaySeconds,
      MessageAttributes: {
        fileId: {
          DataType: 'String',
          StringValue: queueRequest.fileId,
        },
        jobType: {
          DataType: 'String',
          StringValue: queueRequest.jobType,
        },
        priority: {
          DataType: 'String',
          StringValue: queueRequest.priority,
        },
      },
    }));
  } catch (error) {
    console.error('Error enqueuing processing job:', error);
    throw error;
  }
}

async function updateJobStatus(fileId: string, jobType: ProcessingJobType, status: ProcessingStatus): Promise<void> {
  try {
    const jobId = `${fileId}-${jobType}-${Date.now()}`;
    
    await dynamoClient.send(new UpdateItemCommand({
      TableName: PROCESSING_TABLE_NAME,
      Key: marshall({ jobId }),
      UpdateExpression: 'SET #status = :status, updatedAt = :updatedAt',
      ExpressionAttributeNames: {
        '#status': 'status',
      },
      ExpressionAttributeValues: marshall({
        ':status': status,
        ':updatedAt': new Date().toISOString(),
      }),
      // Create item if it doesn't exist
      ConditionExpression: 'attribute_not_exists(jobId) OR #status <> :status',
    }));
  } catch (error) {
    // If condition fails, it means the job already exists with the same status, which is fine
    if ((error as any).name !== 'ConditionalCheckFailedException') {
      console.error('Error updating job status:', error);
      throw error;
    }
  }
}

async function publishEvent(eventType: string, data: any): Promise<void> {
  try {
    await eventBridgeClient.send(new PutEventsCommand({
      Entries: [{
        Source: 'media-workflow.queue-manager',
        DetailType: 'Processing Queue Event',
        Detail: JSON.stringify({
          eventType,
          timestamp: new Date().toISOString(),
          source: 'processing-queue-manager',
          ...data,
        }),
        EventBusName: EVENT_BUS_NAME,
      }],
    }));
  } catch (error) {
    console.error('Error publishing event:', error);
    // Don't throw here to avoid breaking the main flow
  }
}

// Additional utility functions for queue management

export async function getQueueStatus(): Promise<{
  queues: QueueMetrics[];
  totalPendingJobs: number;
  totalProcessingJobs: number;
}> {
  const queueMetrics = await getQueueMetrics();
  
  const totalPendingJobs = queueMetrics.reduce((sum, queue) => 
    sum + queue.approximateNumberOfMessages + queue.approximateNumberOfMessagesDelayed, 0);
  
  const totalProcessingJobs = queueMetrics.reduce((sum, queue) => 
    sum + queue.approximateNumberOfMessagesNotVisible, 0);

  return {
    queues: queueMetrics,
    totalPendingJobs,
    totalProcessingJobs,
  };
}

export async function requeueFailedJob(
  fileId: string, 
  jobType: ProcessingJobType, 
  originalParameters: Record<string, any>,
  s3Bucket: string,
  s3Key: string,
  contentType: string,
  retryCount: number = 0
): Promise<void> {
  const maxRetries = 3;
  
  if (retryCount >= maxRetries) {
    console.log(`Max retries exceeded for job ${fileId}-${jobType}`);
    
    await publishEvent('processing.max-retries-exceeded', {
      fileId,
      jobType,
      retryCount,
      maxRetries,
      failedAt: new Date().toISOString(),
    });
    
    return;
  }

  const queueRequest: ProcessingQueueRequest = {
    fileId,
    jobType,
    priority: 'normal', // Retry with normal priority
    parameters: originalParameters,
    s3Bucket,
    s3Key,
    contentType,
    retryCount: retryCount + 1,
    maxRetries,
  };

  // Use the queue manager to requeue
  await processQueueManagementRecord({
    body: JSON.stringify(queueRequest),
  } as SQSRecord);
}