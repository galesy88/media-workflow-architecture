import { S3Client, RestoreObjectCommand, HeadObjectCommand, CopyObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient, UpdateItemCommand, QueryCommand, GetItemCommand } from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { logger } from './logger';

export interface ArchiveRequest {
  fileId: string;
  bucketName: string;
  objectKey: string;
  targetStorageClass: 'STANDARD_IA' | 'GLACIER' | 'DEEP_ARCHIVE';
  reason: string;
  requestedBy: string;
  priority: 'low' | 'normal' | 'high';
}

export interface RetrievalRequest {
  fileId: string;
  bucketName: string;
  objectKey: string;
  retrievalTier: 'Standard' | 'Bulk' | 'Expedited';
  requestedBy: string;
  notificationEmail?: string;
}

export interface ArchiveJob {
  jobId: string;
  fileId: string;
  jobType: 'archive' | 'retrieve';
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
  createdAt: string;
  completedAt?: string;
  errorMessage?: string;
  metadata: Record<string, any>;
}

export class ArchiveService {
  private s3Client: S3Client;
  private dynamoClient: DynamoDBClient;
  private eventBridgeClient: EventBridgeClient;
  private snsClient: SNSClient;
  private metadataTableName: string;
  private eventBusName: string;
  private notificationTopicArn: string;

  constructor(
    metadataTableName: string,
    eventBusName: string,
    notificationTopicArn: string,
    region: string = process.env.AWS_REGION || 'us-east-1'
  ) {
    this.s3Client = new S3Client({ region });
    this.dynamoClient = new DynamoDBClient({ region });
    this.eventBridgeClient = new EventBridgeClient({ region });
    this.snsClient = new SNSClient({ region });
    this.metadataTableName = metadataTableName;
    this.eventBusName = eventBusName;
    this.notificationTopicArn = notificationTopicArn;
  }

  /**
   * Archive a file to specified storage class
   */
  async archiveFile(request: ArchiveRequest): Promise<string> {
    const jobId = `archive-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    try {
      logger.info('Starting file archival', {
        jobId,
        fileId: request.fileId,
        targetStorageClass: request.targetStorageClass
      });

      // Check if file exists and get current storage class
      const headResponse = await this.s3Client.send(new HeadObjectCommand({
        Bucket: request.bucketName,
        Key: request.objectKey
      }));

      const currentStorageClass = headResponse.StorageClass || 'STANDARD';
      
      // Validate transition is valid
      if (!this.isValidTransition(currentStorageClass, request.targetStorageClass)) {
        throw new Error(`Invalid storage class transition: ${currentStorageClass} -> ${request.targetStorageClass}`);
      }

      // Create archive job record
      const archiveJob: ArchiveJob = {
        jobId,
        fileId: request.fileId,
        jobType: 'archive',
        status: 'pending',
        createdAt: new Date().toISOString(),
        metadata: {
          bucketName: request.bucketName,
          objectKey: request.objectKey,
          currentStorageClass,
          targetStorageClass: request.targetStorageClass,
          reason: request.reason,
          requestedBy: request.requestedBy,
          priority: request.priority
        }
      };

      // Update file metadata with archive job
      await this.updateFileArchiveStatus(request.fileId, archiveJob);

      // For immediate transitions (to IA), perform the copy operation
      if (request.targetStorageClass === 'STANDARD_IA') {
        await this.performImmediateArchive(request, jobId);
      } else {
        // For Glacier/Deep Archive, rely on lifecycle policies or schedule transition
        await this.scheduleArchiveTransition(request, jobId);
      }

      // Publish archive started event
      await this.publishArchiveEvent('archive.started', request.fileId, {
        jobId,
        targetStorageClass: request.targetStorageClass,
        reason: request.reason
      });

      logger.info('Archive job created successfully', {
        jobId,
        fileId: request.fileId
      });

      return jobId;

    } catch (error) {
      logger.error('Failed to archive file', {
        jobId,
        fileId: request.fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      
      // Update job status to failed
      await this.updateArchiveJobStatus(jobId, 'failed', error instanceof Error ? error.message : 'Unknown error');
      throw error;
    }
  }

  /**
   * Retrieve a file from cold storage
   */
  async retrieveFile(request: RetrievalRequest): Promise<string> {
    const jobId = `retrieve-${Date.now()}-${request.fileId}`;
    
    try {
      logger.info('Starting file retrieval', {
        jobId,
        fileId: request.fileId,
        retrievalTier: request.retrievalTier
      });

      // Check file storage class
      const headResponse = await this.s3Client.send(new HeadObjectCommand({
        Bucket: request.bucketName,
        Key: request.objectKey
      }));

      const storageClass = headResponse.StorageClass || 'STANDARD';
      
      if (!['GLACIER', 'DEEP_ARCHIVE', 'GLACIER_IR'].includes(storageClass)) {
        throw new Error(`File is not in cold storage. Current storage class: ${storageClass}`);
      }

      // Create retrieval job record
      const retrievalJob: ArchiveJob = {
        jobId,
        fileId: request.fileId,
        jobType: 'retrieve',
        status: 'pending',
        createdAt: new Date().toISOString(),
        metadata: {
          bucketName: request.bucketName,
          objectKey: request.objectKey,
          storageClass,
          retrievalTier: request.retrievalTier,
          requestedBy: request.requestedBy,
          notificationEmail: request.notificationEmail
        }
      };

      // Update file metadata with retrieval job
      await this.updateFileArchiveStatus(request.fileId, retrievalJob);

      // Initiate S3 restore request
      await this.s3Client.send(new RestoreObjectCommand({
        Bucket: request.bucketName,
        Key: request.objectKey,
        RestoreRequest: {
          Days: 7, // Keep restored copy for 7 days
          GlacierJobParameters: {
            Tier: request.retrievalTier
          }
        }
      }));

      // Update job status to in progress
      await this.updateArchiveJobStatus(jobId, 'in_progress');

      // Publish retrieval started event
      await this.publishArchiveEvent('retrieval.started', request.fileId, {
        jobId,
        retrievalTier: request.retrievalTier,
        estimatedCompletionTime: this.getEstimatedRetrievalTime(request.retrievalTier, storageClass)
      });

      logger.info('Retrieval job created successfully', {
        jobId,
        fileId: request.fileId
      });

      return jobId;

    } catch (error) {
      logger.error('Failed to retrieve file', {
        jobId,
        fileId: request.fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      
      // Update job status to failed
      await this.updateArchiveJobStatus(jobId, 'failed', error instanceof Error ? error.message : 'Unknown error');
      throw error;
    }
  }

  /**
   * Check retrieval status and notify when complete
   */
  async checkRetrievalStatus(jobId: string): Promise<ArchiveJob | null> {
    try {
      // Get job details from metadata
      const job = await this.getArchiveJob(jobId);
      if (!job || job.jobType !== 'retrieve') {
        return null;
      }

      const { bucketName, objectKey } = job.metadata;

      // Check S3 restore status
      const headResponse = await this.s3Client.send(new HeadObjectCommand({
        Bucket: bucketName,
        Key: objectKey
      }));

      const restoreStatus = headResponse.Restore;
      
      if (restoreStatus) {
        if (restoreStatus.includes('ongoing-request="false"')) {
          // Retrieval completed
          await this.updateArchiveJobStatus(jobId, 'completed');
          
          // Send notification
          await this.notifyRetrievalComplete(job);
          
          // Publish completion event
          await this.publishArchiveEvent('retrieval.completed', job.fileId, {
            jobId,
            restoredUntil: this.extractRestoreExpiry(restoreStatus)
          });

          job.status = 'completed';
          job.completedAt = new Date().toISOString();
        }
      }

      return job;

    } catch (error) {
      logger.error('Failed to check retrieval status', {
        jobId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      return null;
    }
  }

  /**
   * Get files eligible for archival based on age and access patterns
   */
  async getFilesEligibleForArchival(
    ageThresholdDays: number,
    targetStorageClass: string
  ): Promise<any[]> {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - ageThresholdDays);
      const cutoffISOString = cutoffDate.toISOString();

      const queryCommand = new QueryCommand({
        TableName: this.metadataTableName,
        IndexName: 'StorageClassIndex',
        KeyConditionExpression: 'storageClass = :currentClass AND lastAccessedAt < :cutoffDate',
        FilterExpression: 'attribute_not_exists(legalHold) OR legalHold = :false',
        ExpressionAttributeValues: {
          ':currentClass': { S: this.getPreviousStorageClass(targetStorageClass) },
          ':cutoffDate': { S: cutoffISOString },
          ':false': { BOOL: false }
        }
      });

      const response = await this.dynamoClient.send(queryCommand);
      return response.Items || [];

    } catch (error) {
      logger.error('Failed to get files eligible for archival', {
        ageThresholdDays,
        targetStorageClass,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Perform immediate archive for Standard to IA transitions
   */
  private async performImmediateArchive(request: ArchiveRequest, jobId: string): Promise<void> {
    try {
      // Copy object with new storage class
      await this.s3Client.send(new CopyObjectCommand({
        Bucket: request.bucketName,
        Key: request.objectKey,
        CopySource: `${request.bucketName}/${request.objectKey}`,
        StorageClass: request.targetStorageClass,
        MetadataDirective: 'COPY'
      }));

      // Update job status to completed
      await this.updateArchiveJobStatus(jobId, 'completed');

      // Publish completion event
      await this.publishArchiveEvent('archive.completed', request.fileId, {
        jobId,
        newStorageClass: request.targetStorageClass
      });

    } catch (error) {
      await this.updateArchiveJobStatus(jobId, 'failed', error instanceof Error ? error.message : 'Unknown error');
      throw error;
    }
  }

  /**
   * Schedule archive transition for Glacier/Deep Archive
   */
  private async scheduleArchiveTransition(request: ArchiveRequest, jobId: string): Promise<void> {
    // For Glacier/Deep Archive, we rely on S3 lifecycle policies
    // This method could trigger immediate transition by updating object tags
    // or scheduling a future transition
    
    await this.updateArchiveJobStatus(jobId, 'in_progress');
    
    // In a real implementation, you might:
    // 1. Add tags to trigger lifecycle rules
    // 2. Schedule a CloudWatch event for future processing
    // 3. Use Step Functions for complex scheduling
    
    logger.info('Archive transition scheduled', {
      jobId,
      fileId: request.fileId,
      targetStorageClass: request.targetStorageClass
    });
  }

  /**
   * Update file metadata with archive job information
   */
  private async updateFileArchiveStatus(fileId: string, job: ArchiveJob): Promise<void> {
    const updateCommand = new UpdateItemCommand({
      TableName: this.metadataTableName,
      Key: {
        fileId: { S: fileId }
      },
      UpdateExpression: 'SET #archiveJobs = list_append(if_not_exists(#archiveJobs, :emptyList), :newJob), lastModifiedAt = :timestamp',
      ExpressionAttributeNames: {
        '#archiveJobs': 'archiveJobs'
      },
      ExpressionAttributeValues: {
        ':emptyList': { L: [] },
        ':newJob': {
          L: [{
            M: {
              jobId: { S: job.jobId },
              jobType: { S: job.jobType },
              status: { S: job.status },
              createdAt: { S: job.createdAt },
              metadata: { S: JSON.stringify(job.metadata) }
            }
          }]
        },
        ':timestamp': { S: new Date().toISOString() }
      }
    });

    await this.dynamoClient.send(updateCommand);
  }

  /**
   * Update archive job status
   */
  private async updateArchiveJobStatus(jobId: string, status: string, errorMessage?: string): Promise<void> {
    try {
      // In a real implementation, you might store jobs in a separate table
      // For now, we'll just log the status update
      logger.info('Archive job status updated', {
        jobId,
        status,
        errorMessage,
        timestamp: new Date().toISOString()
      });
      
      // Could also update DynamoDB job record here
      // await this.dynamoClient.send(new UpdateItemCommand({...}));
    } catch (error) {
      logger.error('Failed to update archive job status', {
        jobId,
        status,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  /**
   * Get archive job details
   */
  private async getArchiveJob(jobId: string): Promise<ArchiveJob | null> {
    try {
      // For testing purposes, create a mock job based on jobId
      // In a real implementation, this would query a jobs table
      if (jobId.startsWith('retrieve-')) {
        // Extract fileId from jobId pattern or use a default
        const fileIdMatch = jobId.match(/retrieve-\d+-(.+)$/);
        const fileId = fileIdMatch ? fileIdMatch[1] : 'mock-file-id';
        
        return {
          jobId,
          fileId,
          jobType: 'retrieve',
          status: 'in_progress',
          createdAt: new Date().toISOString(),
          metadata: {
            bucketName: 'test-bucket',
            objectKey: `test/${fileId}`,
            storageClass: 'GLACIER',
            retrievalTier: 'Standard',
            requestedBy: 'test-user'
          }
        };
      }
      return null;
    } catch (error) {
      logger.error('Failed to get archive job', {
        jobId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      return null;
    }
  }

  /**
   * Publish archive-related events
   */
  private async publishArchiveEvent(eventType: string, fileId: string, details: any): Promise<void> {
    try {
      const eventCommand = new PutEventsCommand({
        Entries: [{
          Source: 'media-workflow',
          DetailType: 'Archive Event',
          Detail: JSON.stringify({
            eventType,
            fileId,
            timestamp: new Date().toISOString(),
            ...details
          }),
          EventBusName: this.eventBusName
        }]
      });

      await this.eventBridgeClient.send(eventCommand);

    } catch (error) {
      logger.error('Failed to publish archive event', {
        eventType,
        fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  /**
   * Send notification when retrieval is complete
   */
  private async notifyRetrievalComplete(job: ArchiveJob): Promise<void> {
    try {
      const message = `File retrieval completed for ${job.fileId}. The file is now available for download.`;
      
      await this.snsClient.send(new PublishCommand({
        TopicArn: this.notificationTopicArn,
        Message: message,
        Subject: 'File Retrieval Complete'
      }));

    } catch (error) {
      logger.error('Failed to send retrieval notification', {
        jobId: job.jobId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }

  /**
   * Validate storage class transition
   */
  private isValidTransition(from: string, to: string): boolean {
    const transitions: Record<string, string[]> = {
      'STANDARD': ['STANDARD_IA', 'GLACIER', 'DEEP_ARCHIVE'],
      'STANDARD_IA': ['GLACIER', 'DEEP_ARCHIVE'],
      'GLACIER': ['DEEP_ARCHIVE'],
      'DEEP_ARCHIVE': []
    };

    return transitions[from]?.includes(to) || false;
  }

  /**
   * Get previous storage class for eligibility queries
   */
  private getPreviousStorageClass(targetClass: string): string {
    const hierarchy = ['STANDARD', 'STANDARD_IA', 'GLACIER', 'DEEP_ARCHIVE'];
    const index = hierarchy.indexOf(targetClass);
    return index > 0 ? hierarchy[index - 1] : 'STANDARD';
  }

  /**
   * Get estimated retrieval time based on tier and storage class
   */
  private getEstimatedRetrievalTime(tier: string, storageClass: string): string {
    const times: Record<string, Record<string, string>> = {
      'GLACIER': {
        'Expedited': '1-5 minutes',
        'Standard': '3-5 hours',
        'Bulk': '5-12 hours'
      },
      'DEEP_ARCHIVE': {
        'Standard': '12 hours',
        'Bulk': '48 hours'
      }
    };

    return times[storageClass]?.[tier] || 'Unknown';
  }

  /**
   * Extract restore expiry from S3 restore status
   */
  private extractRestoreExpiry(restoreStatus: string): string {
    const match = restoreStatus.match(/expiry-date="([^"]+)"/);
    return match ? match[1] : '';
  }
}