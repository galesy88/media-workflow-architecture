import { S3Client, CopyObjectCommand, DeleteObjectCommand, HeadObjectCommand, PutObjectTaggingCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient, UpdateItemCommand, GetItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { logger } from './logger';

export interface DeletionRequest {
  fileId: string;
  bucketName: string;
  objectKey: string;
  reason: string;
  requestedBy: string;
  immediateDelete?: boolean; // Skip quarantine for emergency deletions
  legalHoldOverride?: boolean; // Admin override for legal hold
}

export interface QuarantineRecord {
  fileId: string;
  originalBucketName: string;
  originalObjectKey: string;
  quarantineBucketName: string;
  quarantineObjectKey: string;
  quarantineDate: string;
  scheduledDeletionDate: string;
  reason: string;
  requestedBy: string;
  status: 'quarantined' | 'restored' | 'permanently_deleted';
  legalHold: boolean;
}

export interface LegalHoldRequest {
  fileId: string;
  holdReason: string;
  requestedBy: string;
  expirationDate?: string;
}

export class DeletionService {
  private s3Client: S3Client;
  private dynamoClient: DynamoDBClient;
  private eventBridgeClient: EventBridgeClient;
  private snsClient: SNSClient;
  private metadataTableName: string;
  private eventBusName: string;
  private notificationTopicArn: string;
  private quarantineBucketName: string;
  private quarantinePeriodDays: number;

  constructor(
    metadataTableName: string,
    eventBusName: string,
    notificationTopicArn: string,
    quarantineBucketName: string,
    quarantinePeriodDays: number = 30,
    region: string = process.env.AWS_REGION || 'us-east-1'
  ) {
    this.s3Client = new S3Client({ region });
    this.dynamoClient = new DynamoDBClient({ region });
    this.eventBridgeClient = new EventBridgeClient({ region });
    this.snsClient = new SNSClient({ region });
    this.metadataTableName = metadataTableName;
    this.eventBusName = eventBusName;
    this.notificationTopicArn = notificationTopicArn;
    this.quarantineBucketName = quarantineBucketName;
    this.quarantinePeriodDays = quarantinePeriodDays;
  }

  /**
   * Initiate file deletion (with quarantine unless immediate)
   */
  async deleteFile(request: DeletionRequest): Promise<string> {
    const deletionId = `del-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    
    try {
      logger.info('Starting file deletion process', {
        deletionId,
        fileId: request.fileId,
        immediateDelete: request.immediateDelete
      });

      // Check if file exists and get metadata
      const fileMetadata = await this.getFileMetadata(request.fileId);
      if (!fileMetadata) {
        throw new Error(`File not found: ${request.fileId}`);
      }

      // Check legal hold status
      const hasLegalHold = fileMetadata.legalHold?.BOOL || false;
      if (hasLegalHold && !request.legalHoldOverride) {
        throw new Error(`Cannot delete file ${request.fileId}: Legal hold is active`);
      }

      // Verify file exists in S3
      await this.s3Client.send(new HeadObjectCommand({
        Bucket: request.bucketName,
        Key: request.objectKey
      }));

      if (request.immediateDelete) {
        // Immediate deletion (emergency cases)
        await this.performImmediateDeletion(request, deletionId);
      } else {
        // Standard deletion with quarantine
        await this.quarantineFile(request, deletionId);
      }

      // Update file metadata
      await this.updateFileDeletionStatus(request.fileId, deletionId, request.immediateDelete ? 'deleted' : 'quarantined');

      // Publish deletion event
      await this.publishDeletionEvent(
        request.immediateDelete ? 'file.deleted' : 'file.quarantined',
        request.fileId,
        {
          deletionId,
          reason: request.reason,
          requestedBy: request.requestedBy,
          immediateDelete: request.immediateDelete
        }
      );

      logger.info('File deletion process completed', {
        deletionId,
        fileId: request.fileId,
        action: request.immediateDelete ? 'deleted' : 'quarantined'
      });

      return deletionId;

    } catch (error) {
      logger.error('Failed to delete file', {
        deletionId,
        fileId: request.fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Restore a file from quarantine
   */
  async restoreFile(fileId: string, requestedBy: string): Promise<void> {
    try {
      logger.info('Starting file restoration', {
        fileId,
        requestedBy
      });

      // Get quarantine record
      const quarantineRecord = await this.getQuarantineRecord(fileId);
      if (!quarantineRecord || quarantineRecord.status !== 'quarantined') {
        throw new Error(`File ${fileId} is not in quarantine or already processed`);
      }

      // Copy file back to original location
      await this.s3Client.send(new CopyObjectCommand({
        Bucket: quarantineRecord.originalBucketName,
        Key: quarantineRecord.originalObjectKey,
        CopySource: `${quarantineRecord.quarantineBucketName}/${quarantineRecord.quarantineObjectKey}`,
        MetadataDirective: 'COPY'
      }));

      // Delete from quarantine bucket
      await this.s3Client.send(new DeleteObjectCommand({
        Bucket: quarantineRecord.quarantineBucketName,
        Key: quarantineRecord.quarantineObjectKey
      }));

      // Update quarantine record
      await this.updateQuarantineStatus(fileId, 'restored');

      // Update file metadata
      await this.updateFileDeletionStatus(fileId, '', 'active');

      // Publish restoration event
      await this.publishDeletionEvent('file.restored', fileId, {
        restoredBy: requestedBy,
        originalLocation: `${quarantineRecord.originalBucketName}/${quarantineRecord.originalObjectKey}`
      });

      logger.info('File restoration completed', {
        fileId,
        restoredBy: requestedBy
      });

    } catch (error) {
      logger.error('Failed to restore file', {
        fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Apply legal hold to a file
   */
  async applyLegalHold(request: LegalHoldRequest): Promise<void> {
    try {
      logger.info('Applying legal hold', {
        fileId: request.fileId,
        requestedBy: request.requestedBy
      });

      // Update file metadata with legal hold
      const updateCommand = new UpdateItemCommand({
        TableName: this.metadataTableName,
        Key: {
          fileId: { S: request.fileId }
        },
        UpdateExpression: 'SET legalHold = :hold, legalHoldReason = :reason, legalHoldAppliedBy = :appliedBy, legalHoldAppliedAt = :appliedAt, legalHoldExpirationDate = :expiration',
        ExpressionAttributeValues: {
          ':hold': { BOOL: true },
          ':reason': { S: request.holdReason },
          ':appliedBy': { S: request.requestedBy },
          ':appliedAt': { S: new Date().toISOString() },
          ':expiration': request.expirationDate ? { S: request.expirationDate } : { NULL: true }
        }
      });

      await this.dynamoClient.send(updateCommand);

      // Add legal hold tag to S3 object if it exists
      try {
        const fileMetadata = await this.getFileMetadata(request.fileId);
        if (fileMetadata?.bucketName?.S && fileMetadata?.objectKey?.S) {
          await this.s3Client.send(new PutObjectTaggingCommand({
            Bucket: fileMetadata.bucketName.S,
            Key: fileMetadata.objectKey.S,
            Tagging: {
              TagSet: [
                { Key: 'LegalHold', Value: 'true' },
                { Key: 'LegalHoldReason', Value: request.holdReason },
                { Key: 'LegalHoldAppliedBy', Value: request.requestedBy }
              ]
            }
          }));
        }
      } catch (s3Error) {
        logger.warn('Failed to apply S3 tags for legal hold', {
          fileId: request.fileId,
          error: s3Error instanceof Error ? s3Error.message : 'Unknown error'
        });
        // Don't fail the operation if S3 tagging fails
      }

      // Publish legal hold event
      await this.publishDeletionEvent('legal_hold.applied', request.fileId, {
        holdReason: request.holdReason,
        appliedBy: request.requestedBy,
        expirationDate: request.expirationDate
      });

      logger.info('Legal hold applied successfully', {
        fileId: request.fileId
      });

    } catch (error) {
      logger.error('Failed to apply legal hold', {
        fileId: request.fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Remove legal hold from a file
   */
  async removeLegalHold(fileId: string, requestedBy: string, reason: string): Promise<void> {
    try {
      logger.info('Removing legal hold', {
        fileId,
        requestedBy
      });

      // Update file metadata to remove legal hold
      const updateCommand = new UpdateItemCommand({
        TableName: this.metadataTableName,
        Key: {
          fileId: { S: fileId }
        },
        UpdateExpression: 'SET legalHold = :hold, legalHoldRemovedBy = :removedBy, legalHoldRemovedAt = :removedAt, legalHoldRemovalReason = :reason',
        ExpressionAttributeValues: {
          ':hold': { BOOL: false },
          ':removedBy': { S: requestedBy },
          ':removedAt': { S: new Date().toISOString() },
          ':reason': { S: reason }
        }
      });

      await this.dynamoClient.send(updateCommand);

      // Publish legal hold removal event
      await this.publishDeletionEvent('legal_hold.removed', fileId, {
        removedBy: requestedBy,
        removalReason: reason
      });

      logger.info('Legal hold removed successfully', {
        fileId
      });

    } catch (error) {
      logger.error('Failed to remove legal hold', {
        fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Get files ready for permanent deletion (quarantine period expired)
   */
  async getFilesReadyForDeletion(): Promise<QuarantineRecord[]> {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - this.quarantinePeriodDays);
      const cutoffISOString = cutoffDate.toISOString();

      // In a real implementation, you would query a quarantine table
      // For now, we'll query the metadata table for quarantined files
      const queryCommand = new QueryCommand({
        TableName: this.metadataTableName,
        IndexName: 'StatusIndex',
        KeyConditionExpression: '#status = :quarantined AND quarantineDate < :cutoffDate',
        FilterExpression: 'attribute_not_exists(legalHold) OR legalHold = :false',
        ExpressionAttributeNames: {
          '#status': 'status'
        },
        ExpressionAttributeValues: {
          ':quarantined': { S: 'quarantined' },
          ':cutoffDate': { S: cutoffISOString },
          ':false': { BOOL: false }
        }
      });

      const response = await this.dynamoClient.send(queryCommand);
      
      // Convert DynamoDB items to QuarantineRecord objects
      const records: QuarantineRecord[] = (response.Items || []).map(item => ({
        fileId: item.fileId.S!,
        originalBucketName: item.bucketName?.S || '',
        originalObjectKey: item.objectKey?.S || '',
        quarantineBucketName: this.quarantineBucketName,
        quarantineObjectKey: `quarantine/${item.fileId.S}`,
        quarantineDate: item.quarantineDate?.S || '',
        scheduledDeletionDate: item.scheduledDeletionDate?.S || '',
        reason: item.deletionReason?.S || '',
        requestedBy: item.deletionRequestedBy?.S || '',
        status: 'quarantined',
        legalHold: item.legalHold?.BOOL || false
      }));

      return records;

    } catch (error) {
      logger.error('Failed to get files ready for deletion', {
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Permanently delete files that have completed quarantine period
   */
  async permanentlyDeleteFile(quarantineRecord: QuarantineRecord): Promise<void> {
    try {
      logger.info('Permanently deleting file', {
        fileId: quarantineRecord.fileId
      });

      // Delete from quarantine bucket
      await this.s3Client.send(new DeleteObjectCommand({
        Bucket: quarantineRecord.quarantineBucketName,
        Key: quarantineRecord.quarantineObjectKey
      }));

      // Update quarantine record
      await this.updateQuarantineStatus(quarantineRecord.fileId, 'permanently_deleted');

      // Update file metadata
      await this.updateFileDeletionStatus(quarantineRecord.fileId, '', 'permanently_deleted');

      // Publish permanent deletion event
      await this.publishDeletionEvent('file.permanently_deleted', quarantineRecord.fileId, {
        quarantineRecord
      });

      logger.info('File permanently deleted', {
        fileId: quarantineRecord.fileId
      });

    } catch (error) {
      logger.error('Failed to permanently delete file', {
        fileId: quarantineRecord.fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Quarantine a file by moving it to quarantine bucket
   */
  private async quarantineFile(request: DeletionRequest, deletionId: string): Promise<void> {
    const quarantineKey = `quarantine/${request.fileId}`;
    const scheduledDeletionDate = new Date();
    scheduledDeletionDate.setDate(scheduledDeletionDate.getDate() + this.quarantinePeriodDays);

    // Copy file to quarantine bucket
    await this.s3Client.send(new CopyObjectCommand({
      Bucket: this.quarantineBucketName,
      Key: quarantineKey,
      CopySource: `${request.bucketName}/${request.objectKey}`,
      MetadataDirective: 'COPY',
      TaggingDirective: 'COPY'
    }));

    // Delete original file
    await this.s3Client.send(new DeleteObjectCommand({
      Bucket: request.bucketName,
      Key: request.objectKey
    }));

    // Update metadata with quarantine information
    const updateCommand = new UpdateItemCommand({
      TableName: this.metadataTableName,
      Key: {
        fileId: { S: request.fileId }
      },
      UpdateExpression: 'SET quarantineDate = :qDate, scheduledDeletionDate = :sDate, deletionReason = :reason, deletionRequestedBy = :requestedBy, quarantineBucket = :qBucket, quarantineKey = :qKey',
      ExpressionAttributeValues: {
        ':qDate': { S: new Date().toISOString() },
        ':sDate': { S: scheduledDeletionDate.toISOString() },
        ':reason': { S: request.reason },
        ':requestedBy': { S: request.requestedBy },
        ':qBucket': { S: this.quarantineBucketName },
        ':qKey': { S: quarantineKey }
      }
    });

    await this.dynamoClient.send(updateCommand);
  }

  /**
   * Perform immediate deletion without quarantine
   */
  private async performImmediateDeletion(request: DeletionRequest, deletionId: string): Promise<void> {
    // Delete file from S3
    await this.s3Client.send(new DeleteObjectCommand({
      Bucket: request.bucketName,
      Key: request.objectKey
    }));

    // Update metadata with deletion information
    const updateCommand = new UpdateItemCommand({
      TableName: this.metadataTableName,
      Key: {
        fileId: { S: request.fileId }
      },
      UpdateExpression: 'SET deletedAt = :deletedAt, deletionReason = :reason, deletionRequestedBy = :requestedBy, immediateDelete = :immediate',
      ExpressionAttributeValues: {
        ':deletedAt': { S: new Date().toISOString() },
        ':reason': { S: request.reason },
        ':requestedBy': { S: request.requestedBy },
        ':immediate': { BOOL: true }
      }
    });

    await this.dynamoClient.send(updateCommand);
  }

  /**
   * Get file metadata from DynamoDB
   */
  private async getFileMetadata(fileId: string): Promise<any> {
    const getCommand = new GetItemCommand({
      TableName: this.metadataTableName,
      Key: {
        fileId: { S: fileId }
      }
    });

    const response = await this.dynamoClient.send(getCommand);
    return response.Item;
  }

  /**
   * Get quarantine record for a file
   */
  private async getQuarantineRecord(fileId: string): Promise<QuarantineRecord | null> {
    const fileMetadata = await this.getFileMetadata(fileId);
    if (!fileMetadata || fileMetadata.status?.S !== 'quarantined') {
      return null;
    }

    return {
      fileId,
      originalBucketName: fileMetadata.bucketName?.S || '',
      originalObjectKey: fileMetadata.objectKey?.S || '',
      quarantineBucketName: fileMetadata.quarantineBucket?.S || this.quarantineBucketName,
      quarantineObjectKey: fileMetadata.quarantineKey?.S || `quarantine/${fileId}`,
      quarantineDate: fileMetadata.quarantineDate?.S || '',
      scheduledDeletionDate: fileMetadata.scheduledDeletionDate?.S || '',
      reason: fileMetadata.deletionReason?.S || '',
      requestedBy: fileMetadata.deletionRequestedBy?.S || '',
      status: 'quarantined',
      legalHold: fileMetadata.legalHold?.BOOL || false
    };
  }

  /**
   * Update file deletion status in metadata
   */
  private async updateFileDeletionStatus(fileId: string, deletionId: string, status: string): Promise<void> {
    const updateCommand = new UpdateItemCommand({
      TableName: this.metadataTableName,
      Key: {
        fileId: { S: fileId }
      },
      UpdateExpression: 'SET #status = :status, lastModifiedAt = :timestamp' + (deletionId ? ', deletionId = :deletionId' : ''),
      ExpressionAttributeNames: {
        '#status': 'status'
      },
      ExpressionAttributeValues: {
        ':status': { S: status },
        ':timestamp': { S: new Date().toISOString() },
        ...(deletionId && { ':deletionId': { S: deletionId } })
      }
    });

    await this.dynamoClient.send(updateCommand);
  }

  /**
   * Update quarantine status
   */
  private async updateQuarantineStatus(fileId: string, status: string): Promise<void> {
    const updateCommand = new UpdateItemCommand({
      TableName: this.metadataTableName,
      Key: {
        fileId: { S: fileId }
      },
      UpdateExpression: 'SET quarantineStatus = :status, lastModifiedAt = :timestamp',
      ExpressionAttributeValues: {
        ':status': { S: status },
        ':timestamp': { S: new Date().toISOString() }
      }
    });

    await this.dynamoClient.send(updateCommand);
  }

  /**
   * Publish deletion-related events
   */
  private async publishDeletionEvent(eventType: string, fileId: string, details: any): Promise<void> {
    try {
      const eventCommand = new PutEventsCommand({
        Entries: [{
          Source: 'media-workflow',
          DetailType: 'Deletion Event',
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
      logger.error('Failed to publish deletion event', {
        eventType,
        fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  }
}