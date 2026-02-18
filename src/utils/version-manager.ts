import { DynamoDBClient, PutItemCommand, QueryCommand, UpdateItemCommand, GetItemCommand } from '@aws-sdk/client-dynamodb';
import { S3Client, CopyObjectCommand, GetObjectTaggingCommand, PutObjectTaggingCommand } from '@aws-sdk/client-s3';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { randomUUID } from 'crypto';

// Environment variables
const VERSION_TABLE_NAME = process.env.VERSION_TABLE_NAME || 'media-versions';
const MEDIA_BUCKET_NAME = process.env.MEDIA_BUCKET_NAME!;

// AWS clients
const dynamoClient = new DynamoDBClient({});
const s3Client = new S3Client({});

export interface FileVersion {
  versionId: string;
  fileId: string;
  versionNumber: number;
  s3Key: string;
  s3Bucket: string;
  size: number;
  contentType: string;
  checksum: string;
  createdAt: string;
  createdBy: string;
  versionType: VersionType;
  processingJobId?: string;
  parentVersionId?: string;
  metadata: VersionMetadata;
  tags: string[];
  isActive: boolean;
  preserveOriginal: boolean;
}

export enum VersionType {
  ORIGINAL = 'original',
  PROCESSED = 'processed',
  THUMBNAIL = 'thumbnail',
  CONVERTED = 'converted',
  CROPPED = 'cropped',
  RESIZED = 'resized',
  TRANSCODED = 'transcoded',
  TRIMMED = 'trimmed',
  EXTRACTED = 'extracted'
}

export interface VersionMetadata {
  processingParameters?: Record<string, any>;
  qualityMetrics?: {
    compressionRatio?: number;
    qualityScore?: number;
    fileSize?: number;
  };
  technicalMetadata?: {
    dimensions?: { width: number; height: number };
    duration?: number;
    format?: string;
    codec?: string;
    bitrate?: number;
    childVersions?: string[];
    hasChildren?: boolean;
    backupLocation?: string;
    preservedAt?: string;
  };
  derivationChain?: string[]; // Array of version IDs showing the processing chain
}

export interface VersionHistory {
  fileId: string;
  versions: FileVersion[];
  currentVersion: FileVersion;
  originalVersion: FileVersion;
  totalVersions: number;
}

export class VersionManager {
  constructor(
    private dynamoClient: DynamoDBClient = dynamoClient,
    private s3Client: S3Client = s3Client
  ) {}

  /**
   * Create the original version record for a newly uploaded file
   */
  async createOriginalVersion(
    fileId: string,
    s3Key: string,
    s3Bucket: string,
    size: number,
    contentType: string,
    checksum: string,
    uploadedBy: string,
    metadata: Record<string, any> = {}
  ): Promise<FileVersion> {
    const versionId = randomUUID();
    const timestamp = new Date().toISOString();

    const originalVersion: FileVersion = {
      versionId,
      fileId,
      versionNumber: 1,
      s3Key,
      s3Bucket,
      size,
      contentType,
      checksum,
      createdAt: timestamp,
      createdBy: uploadedBy,
      versionType: VersionType.ORIGINAL,
      metadata: {
        technicalMetadata: metadata,
        derivationChain: [],
      },
      tags: ['original', 'v1'],
      isActive: true,
      preserveOriginal: true,
    };

    // Store version in DynamoDB
    await this.storeVersion(originalVersion);

    // Tag the S3 object
    await this.tagS3Object(s3Bucket, s3Key, {
      'version-id': versionId,
      'version-type': VersionType.ORIGINAL,
      'version-number': '1',
      'file-id': fileId,
    });

    return originalVersion;
  }

  /**
   * Create a new processed version of a file
   */
  async createProcessedVersion(
    fileId: string,
    parentVersionId: string,
    s3Key: string,
    s3Bucket: string,
    size: number,
    contentType: string,
    checksum: string,
    versionType: VersionType,
    processingJobId: string,
    processingParameters: Record<string, any>,
    technicalMetadata: Record<string, any> = {},
    preserveOriginal: boolean = true
  ): Promise<FileVersion> {
    // Get parent version to determine version number and derivation chain
    const parentVersion = await this.getVersion(parentVersionId);
    if (!parentVersion) {
      throw new Error(`Parent version not found: ${parentVersionId}`);
    }

    // Get current version count for this file
    const versionHistory = await this.getVersionHistory(fileId);
    const versionNumber = versionHistory.totalVersions + 1;

    const versionId = randomUUID();
    const timestamp = new Date().toISOString();

    // Build derivation chain
    const derivationChain = [...(parentVersion.metadata.derivationChain || []), parentVersionId];

    const processedVersion: FileVersion = {
      versionId,
      fileId,
      versionNumber,
      s3Key,
      s3Bucket,
      size,
      contentType,
      checksum,
      createdAt: timestamp,
      createdBy: 'system', // Processing is done by system
      versionType,
      processingJobId,
      parentVersionId,
      metadata: {
        processingParameters,
        technicalMetadata,
        derivationChain,
        qualityMetrics: this.calculateQualityMetrics(parentVersion, size),
      },
      tags: [versionType, `v${versionNumber}`, 'processed'],
      isActive: true,
      preserveOriginal,
    };

    // Store version in DynamoDB
    await this.storeVersion(processedVersion);

    // Tag the S3 object
    await this.tagS3Object(s3Bucket, s3Key, {
      'version-id': versionId,
      'version-type': versionType,
      'version-number': versionNumber.toString(),
      'file-id': fileId,
      'parent-version-id': parentVersionId,
    });

    // Update parent version to mark it as having children
    await this.updateVersionMetadata(parentVersionId, {
      hasChildren: true,
      childVersions: [...(parentVersion.metadata.technicalMetadata?.childVersions || []), versionId],
    });

    return processedVersion;
  }

  /**
   * Get a specific version by ID
   */
  async getVersion(versionId: string): Promise<FileVersion | null> {
    try {
      const result = await this.dynamoClient.send(new GetItemCommand({
        TableName: VERSION_TABLE_NAME,
        Key: marshall({ versionId }),
      }));

      if (!result.Item) {
        return null;
      }

      return unmarshall(result.Item) as FileVersion;
    } catch (error) {
      console.error('Error getting version:', error);
      throw error;
    }
  }

  /**
   * Get complete version history for a file
   */
  async getVersionHistory(fileId: string): Promise<VersionHistory> {
    try {
      const result = await this.dynamoClient.send(new QueryCommand({
        TableName: VERSION_TABLE_NAME,
        IndexName: 'FileIdIndex', // Assuming this GSI exists
        KeyConditionExpression: 'fileId = :fileId',
        ExpressionAttributeValues: marshall({
          ':fileId': fileId,
        }),
        ScanIndexForward: true, // Order by version number ascending
      }));

      if (!result.Items || result.Items.length === 0) {
        throw new Error(`No versions found for file: ${fileId}`);
      }

      const versions = result.Items.map(item => unmarshall(item) as FileVersion);
      
      // Sort by version number
      versions.sort((a, b) => a.versionNumber - b.versionNumber);

      const originalVersion = versions.find(v => v.versionType === VersionType.ORIGINAL);
      const currentVersion = versions[versions.length - 1]; // Latest version

      if (!originalVersion) {
        throw new Error(`Original version not found for file: ${fileId}`);
      }

      return {
        fileId,
        versions,
        currentVersion,
        originalVersion,
        totalVersions: versions.length,
      };
    } catch (error) {
      console.error('Error getting version history:', error);
      throw error;
    }
  }

  /**
   * Get all versions of a specific type for a file
   */
  async getVersionsByType(fileId: string, versionType: VersionType): Promise<FileVersion[]> {
    try {
      const result = await this.dynamoClient.send(new QueryCommand({
        TableName: VERSION_TABLE_NAME,
        IndexName: 'FileIdVersionTypeIndex', // Assuming this GSI exists
        KeyConditionExpression: 'fileId = :fileId AND versionType = :versionType',
        ExpressionAttributeValues: marshall({
          ':fileId': fileId,
          ':versionType': versionType,
        }),
      }));

      if (!result.Items) {
        return [];
      }

      return result.Items.map(item => unmarshall(item) as FileVersion);
    } catch (error) {
      console.error('Error getting versions by type:', error);
      throw error;
    }
  }

  /**
   * Preserve original file by creating a backup copy
   */
  async preserveOriginalFile(fileId: string): Promise<void> {
    const versionHistory = await this.getVersionHistory(fileId);
    const originalVersion = versionHistory.originalVersion;

    if (!originalVersion.preserveOriginal) {
      return; // Already marked as not to preserve
    }

    // Create a backup copy in a preservation bucket or folder
    const backupKey = `preserved/${fileId}/${originalVersion.s3Key}`;
    
    try {
      await this.s3Client.send(new CopyObjectCommand({
        CopySource: `${originalVersion.s3Bucket}/${originalVersion.s3Key}`,
        Bucket: originalVersion.s3Bucket,
        Key: backupKey,
        MetadataDirective: 'COPY',
        TaggingDirective: 'COPY',
      }));

      // Update version record with backup location
      await this.updateVersionMetadata(originalVersion.versionId, {
        backupLocation: `s3://${originalVersion.s3Bucket}/${backupKey}`,
        preservedAt: new Date().toISOString(),
      });

      console.log(`Original file preserved for ${fileId} at ${backupKey}`);
    } catch (error) {
      console.error('Error preserving original file:', error);
      throw error;
    }
  }

  /**
   * Deactivate a version (soft delete)
   */
  async deactivateVersion(versionId: string, reason: string = 'Manual deactivation'): Promise<void> {
    try {
      await this.dynamoClient.send(new UpdateItemCommand({
        TableName: VERSION_TABLE_NAME,
        Key: marshall({ versionId }),
        UpdateExpression: 'SET isActive = :isActive, deactivatedAt = :deactivatedAt, deactivationReason = :reason',
        ExpressionAttributeValues: marshall({
          ':isActive': false,
          ':deactivatedAt': new Date().toISOString(),
          ':reason': reason,
        }),
      }));
    } catch (error) {
      console.error('Error deactivating version:', error);
      throw error;
    }
  }

  /**
   * Get version lineage (processing chain) for a version
   */
  async getVersionLineage(versionId: string): Promise<FileVersion[]> {
    const version = await this.getVersion(versionId);
    if (!version) {
      throw new Error(`Version not found: ${versionId}`);
    }

    const lineage: FileVersion[] = [version];
    
    // Follow the derivation chain backwards
    if (version.metadata.derivationChain) {
      for (const ancestorId of version.metadata.derivationChain.reverse()) {
        const ancestor = await this.getVersion(ancestorId);
        if (ancestor) {
          lineage.unshift(ancestor);
        }
      }
    }

    return lineage;
  }

  /**
   * Calculate quality metrics by comparing with parent version
   */
  private calculateQualityMetrics(parentVersion: FileVersion, newSize: number): Record<string, any> {
    const metrics: Record<string, any> = {
      fileSize: newSize,
    };

    if (parentVersion.size > 0) {
      metrics.compressionRatio = newSize / parentVersion.size;
      metrics.sizeDifference = newSize - parentVersion.size;
      metrics.sizeReductionPercent = ((parentVersion.size - newSize) / parentVersion.size) * 100;
    }

    return metrics;
  }

  /**
   * Store version record in DynamoDB
   */
  private async storeVersion(version: FileVersion): Promise<void> {
    try {
      await this.dynamoClient.send(new PutItemCommand({
        TableName: VERSION_TABLE_NAME,
        Item: marshall(version),
      }));
    } catch (error) {
      console.error('Error storing version:', error);
      throw error;
    }
  }

  /**
   * Update version metadata
   */
  private async updateVersionMetadata(versionId: string, metadata: Record<string, any>): Promise<void> {
    try {
      const updateExpressions: string[] = [];
      const expressionAttributeValues: Record<string, any> = {};

      Object.entries(metadata).forEach(([key, value], index) => {
        updateExpressions.push(`metadata.${key} = :val${index}`);
        expressionAttributeValues[`:val${index}`] = value;
      });

      await this.dynamoClient.send(new UpdateItemCommand({
        TableName: VERSION_TABLE_NAME,
        Key: marshall({ versionId }),
        UpdateExpression: `SET ${updateExpressions.join(', ')}`,
        ExpressionAttributeValues: marshall(expressionAttributeValues),
      }));
    } catch (error) {
      console.error('Error updating version metadata:', error);
      throw error;
    }
  }

  /**
   * Tag S3 object with version information
   */
  private async tagS3Object(bucket: string, key: string, tags: Record<string, string>): Promise<void> {
    try {
      // Get existing tags
      let existingTags: Record<string, string> = {};
      try {
        const result = await this.s3Client.send(new GetObjectTaggingCommand({
          Bucket: bucket,
          Key: key,
        }));
        
        if (result.TagSet) {
          existingTags = result.TagSet.reduce((acc, tag) => {
            if (tag.Key && tag.Value) {
              acc[tag.Key] = tag.Value;
            }
            return acc;
          }, {} as Record<string, string>);
        }
      } catch (error) {
        // Ignore error if object doesn't exist or no tags
      }

      // Merge with new tags
      const allTags = { ...existingTags, ...tags };

      // Convert to TagSet format
      const tagSet = Object.entries(allTags).map(([Key, Value]) => ({ Key, Value }));

      await this.s3Client.send(new PutObjectTaggingCommand({
        Bucket: bucket,
        Key: key,
        Tagging: { TagSet: tagSet },
      }));
    } catch (error) {
      console.error('Error tagging S3 object:', error);
      // Don't throw here as tagging is not critical
    }
  }
}