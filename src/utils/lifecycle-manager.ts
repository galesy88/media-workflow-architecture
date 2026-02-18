import { S3Client, PutBucketLifecycleConfigurationCommand, GetBucketLifecycleConfigurationCommand } from '@aws-sdk/client-s3';
import { DynamoDBClient, UpdateItemCommand, QueryCommand } from '@aws-sdk/client-dynamodb';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { logger } from './logger';

export interface LifecyclePolicyConfig {
  fileTypes: string[];
  transitions: {
    toIA: number;      // Days to Infrequent Access
    toGlacier: number; // Days to Glacier
    toDeepArchive: number; // Days to Deep Archive
  };
  retentionPeriod?: number; // Days before deletion
  tags?: Record<string, string>;
}

export interface LifecycleTransitionEvent {
  fileId: string;
  bucketName: string;
  objectKey: string;
  fromStorageClass: string;
  toStorageClass: string;
  transitionDate: string;
  reason: string;
}

export class LifecycleManager {
  private s3Client: S3Client;
  private dynamoClient: DynamoDBClient;
  private eventBridgeClient: EventBridgeClient;
  private metadataTableName: string;
  private eventBusName: string;

  constructor(
    metadataTableName: string,
    eventBusName: string,
    region: string = process.env.AWS_REGION || 'us-east-1'
  ) {
    this.s3Client = new S3Client({ region });
    this.dynamoClient = new DynamoDBClient({ region });
    this.eventBridgeClient = new EventBridgeClient({ region });
    this.metadataTableName = metadataTableName;
    this.eventBusName = eventBusName;
  }

  /**
   * Create comprehensive lifecycle policies for a bucket
   */
  async createLifecyclePolicies(
    bucketName: string,
    policies: LifecyclePolicyConfig[]
  ): Promise<void> {
    try {
      const lifecycleRules = policies.map((policy, index) => {
        const rule: any = {
          ID: `MediaWorkflow-Rule-${index + 1}`,
          Status: 'Enabled',
          Filter: {
            And: {
              Tags: Object.entries(policy.tags || {}).map(([key, value]) => ({
                Key: key,
                Value: value
              }))
            }
          },
          Transitions: [
            {
              Days: policy.transitions.toIA,
              StorageClass: 'STANDARD_IA'
            },
            {
              Days: policy.transitions.toGlacier,
              StorageClass: 'GLACIER'
            },
            {
              Days: policy.transitions.toDeepArchive,
              StorageClass: 'DEEP_ARCHIVE'
            }
          ]
        };

        // Add expiration if retention period is specified
        if (policy.retentionPeriod) {
          rule.Expiration = {
            Days: policy.retentionPeriod
          };
        }

        return rule;
      });

      // Add default rule for all objects without specific tags
      lifecycleRules.push({
        ID: 'MediaWorkflow-Default-Rule',
        Status: 'Enabled',
        Filter: {},
        Transitions: [
          {
            Days: 30,
            StorageClass: 'STANDARD_IA'
          },
          {
            Days: 90,
            StorageClass: 'GLACIER'
          },
          {
            Days: 365,
            StorageClass: 'DEEP_ARCHIVE'
          }
        ]
      });

      const command = new PutBucketLifecycleConfigurationCommand({
        Bucket: bucketName,
        LifecycleConfiguration: {
          Rules: lifecycleRules
        }
      });

      await this.s3Client.send(command);
      
      logger.info('Lifecycle policies created successfully', {
        bucketName,
        rulesCount: lifecycleRules.length
      });

    } catch (error) {
      logger.error('Failed to create lifecycle policies', {
        bucketName,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Get current lifecycle configuration for a bucket
   */
  async getLifecycleConfiguration(bucketName: string): Promise<any> {
    try {
      const command = new GetBucketLifecycleConfigurationCommand({
        Bucket: bucketName
      });

      const response = await this.s3Client.send(command);
      return response.Rules;

    } catch (error) {
      logger.error('Failed to get lifecycle configuration', {
        bucketName,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Track storage class transition in metadata
   */
  async trackTransition(event: LifecycleTransitionEvent): Promise<void> {
    try {
      const updateCommand = new UpdateItemCommand({
        TableName: this.metadataTableName,
        Key: {
          fileId: { S: event.fileId }
        },
        UpdateExpression: 'SET storageClass = :newClass, lastTransitionAt = :transitionDate, #transitions = list_append(if_not_exists(#transitions, :emptyList), :newTransition)',
        ExpressionAttributeNames: {
          '#transitions': 'transitions'
        },
        ExpressionAttributeValues: {
          ':newClass': { S: event.toStorageClass },
          ':transitionDate': { S: event.transitionDate },
          ':emptyList': { L: [] },
          ':newTransition': {
            L: [{
              M: {
                fromClass: { S: event.fromStorageClass },
                toClass: { S: event.toStorageClass },
                transitionDate: { S: event.transitionDate },
                reason: { S: event.reason }
              }
            }]
          }
        }
      });

      await this.dynamoClient.send(updateCommand);

      // Publish transition event
      await this.publishTransitionEvent(event);

      logger.info('Storage transition tracked', {
        fileId: event.fileId,
        transition: `${event.fromStorageClass} -> ${event.toStorageClass}`
      });

    } catch (error) {
      logger.error('Failed to track storage transition', {
        fileId: event.fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Publish storage transition event to EventBridge
   */
  private async publishTransitionEvent(event: LifecycleTransitionEvent): Promise<void> {
    try {
      const eventCommand = new PutEventsCommand({
        Entries: [{
          Source: 'media-workflow',
          DetailType: 'Storage Transition',
          Detail: JSON.stringify({
            eventType: 'storage.transitioned',
            fileId: event.fileId,
            bucketName: event.bucketName,
            objectKey: event.objectKey,
            fromStorageClass: event.fromStorageClass,
            toStorageClass: event.toStorageClass,
            transitionDate: event.transitionDate,
            reason: event.reason
          }),
          EventBusName: this.eventBusName
        }]
      });

      await this.eventBridgeClient.send(eventCommand);

    } catch (error) {
      logger.error('Failed to publish transition event', {
        fileId: event.fileId,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      // Don't throw here - transition tracking is more important than event publishing
    }
  }

  /**
   * Get files eligible for storage class transition
   */
  async getFilesForTransition(
    storageClass: string,
    daysSinceLastAccess: number
  ): Promise<any[]> {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysSinceLastAccess);
      const cutoffISOString = cutoffDate.toISOString();

      const queryCommand = new QueryCommand({
        TableName: this.metadataTableName,
        IndexName: 'StorageClassIndex',
        KeyConditionExpression: 'storageClass = :storageClass AND lastAccessedAt < :cutoffDate',
        ExpressionAttributeValues: {
          ':storageClass': { S: storageClass },
          ':cutoffDate': { S: cutoffISOString }
        }
      });

      const response = await this.dynamoClient.send(queryCommand);
      return response.Items || [];

    } catch (error) {
      logger.error('Failed to query files for transition', {
        storageClass,
        daysSinceLastAccess,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      throw error;
    }
  }

  /**
   * Create lifecycle policy for specific media types
   */
  static createMediaTypePolicy(mediaType: string): LifecyclePolicyConfig {
    const policies: Record<string, LifecyclePolicyConfig> = {
      'image': {
        fileTypes: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'tiff'],
        transitions: {
          toIA: 30,
          toGlacier: 90,
          toDeepArchive: 365
        },
        tags: { mediaType: 'image' }
      },
      'video': {
        fileTypes: ['mp4', 'avi', 'mov', 'wmv', 'flv', 'webm'],
        transitions: {
          toIA: 7,   // Videos accessed less frequently
          toGlacier: 30,
          toDeepArchive: 180
        },
        tags: { mediaType: 'video' }
      },
      'document': {
        fileTypes: ['pdf', 'doc', 'docx', 'txt', 'rtf'],
        transitions: {
          toIA: 60,  // Documents kept longer in standard
          toGlacier: 180,
          toDeepArchive: 730
        },
        tags: { mediaType: 'document' }
      },
      'audio': {
        fileTypes: ['mp3', 'wav', 'flac', 'aac', 'ogg'],
        transitions: {
          toIA: 14,
          toGlacier: 60,
          toDeepArchive: 365
        },
        tags: { mediaType: 'audio' }
      }
    };

    return policies[mediaType] || policies['document']; // Default to document policy
  }

  /**
   * Create lifecycle policy based on file size
   */
  static createSizeBasedPolicy(fileSizeBytes: number): LifecyclePolicyConfig {
    if (fileSizeBytes > 1024 * 1024 * 1024) { // > 1GB
      return {
        fileTypes: ['*'],
        transitions: {
          toIA: 7,   // Large files transition quickly
          toGlacier: 30,
          toDeepArchive: 90
        },
        tags: { sizeCategory: 'large' }
      };
    } else if (fileSizeBytes > 100 * 1024 * 1024) { // > 100MB
      return {
        fileTypes: ['*'],
        transitions: {
          toIA: 14,
          toGlacier: 60,
          toDeepArchive: 180
        },
        tags: { sizeCategory: 'medium' }
      };
    } else { // <= 100MB
      return {
        fileTypes: ['*'],
        transitions: {
          toIA: 30,
          toGlacier: 90,
          toDeepArchive: 365
        },
        tags: { sizeCategory: 'small' }
      };
    }
  }
}