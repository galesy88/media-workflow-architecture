/**
 * Data Access Object for media file metadata operations
 */

import { DynamoDBClient, PutItemCommand, GetItemCommand, UpdateItemCommand, DeleteItemCommand, QueryCommand, ScanCommand } from '@aws-sdk/client-dynamodb';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';

export interface FileMetadataRecord {
  // Primary Key
  fileId: string;
  
  // File Information
  fileName: string;
  originalFileName: string;
  fileSize: number;
  contentType: string;
  checksum?: string;
  
  // Storage Information
  s3Bucket: string;
  s3Key: string;
  storageClass: 'STANDARD' | 'STANDARD_IA' | 'GLACIER' | 'DEEP_ARCHIVE';
  
  // Lifecycle Information
  uploadedAt: string;
  uploadedBy: string;
  lastAccessedAt?: string;
  archivedAt?: string;
  expiresAt?: string;
  
  // Classification Results
  mediaType: 'image' | 'video' | 'document' | 'audio' | 'unknown';
  technicalMetadata?: {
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
  contentMetadata?: {
    tags: string[];
    confidence: number;
    extractedText?: string;
    faces?: number;
    objects?: string[];
    labels?: Array<{ name: string; confidence: number }>;
  };
  
  // Processing History
  versions?: FileVersion[];
  processingHistory?: ProcessingRecord[];
  
  // Audit Information
  createdBy?: string;
  lastModifiedBy?: string;
  lastModifiedAt?: string;
  
  // Status and Flags
  status: 'uploading' | 'uploaded' | 'classified' | 'processing' | 'ready' | 'archived' | 'error' | 'validation_failed';
  isDeleted?: boolean;
  legalHold?: boolean;
  
  // Classification specific
  classifiedAt?: string;
  processedAt?: string;
  tags?: string[];
  
  // Processing Results
  processingResults?: Record<string, any>;
  
  // Error handling
  errorMessage?: string;
  validationErrors?: string[];
}

export interface FileVersion {
  versionId: string;
  s3Key: string;
  createdAt: string;
  operations: ProcessingOperation[];
  fileSize: number;
}

export interface ProcessingRecord {
  processingId: string;
  startTime: string;
  endTime?: string;
  operations: ProcessingOperation[];
  status: 'pending' | 'processing' | 'completed' | 'failed';
  errorMessage?: string;
}

export interface ProcessingOperation {
  type: 'resize' | 'crop' | 'convert' | 'trim' | 'thumbnail';
  parameters: Record<string, any>;
}

export interface QueryOptions {
  limit?: number;
  exclusiveStartKey?: Record<string, any>;
  scanIndexForward?: boolean;
}

export interface QueryResult<T> {
  items: T[];
  lastEvaluatedKey?: Record<string, any>;
  count: number;
}

export class MetadataDAO {
  private dynamoClient: DynamoDBClient;
  private tableName: string;

  constructor(tableName: string, dynamoClient?: DynamoDBClient) {
    this.tableName = tableName;
    this.dynamoClient = dynamoClient || new DynamoDBClient({});
  }

  /**
   * Create a new file metadata record
   */
  async createFileMetadata(metadata: FileMetadataRecord): Promise<void> {
    // Validate required fields
    this.validateFileMetadata(metadata);

    await this.dynamoClient.send(new PutItemCommand({
      TableName: this.tableName,
      Item: marshall(metadata),
      ConditionExpression: 'attribute_not_exists(fileId)', // Prevent overwrites
    }));
  }

  /**
   * Get file metadata by fileId
   */
  async getFileMetadata(fileId: string): Promise<FileMetadataRecord | null> {
    const result = await this.dynamoClient.send(new GetItemCommand({
      TableName: this.tableName,
      Key: marshall({ fileId }),
    }));

    // Handle undefined result or missing Item property
    if (!result || !result.Item) {
      console.warn(`File metadata not found for fileId: ${fileId}`);
      return null;
    }

    return unmarshall(result.Item) as FileMetadataRecord;
  }

  /**
   * Update file metadata
   */
  async updateFileMetadata(fileId: string, updates: Partial<FileMetadataRecord>): Promise<void> {
    // Remove fileId from updates to prevent key modification
    const { fileId: _, ...updateData } = updates;

    if (Object.keys(updateData).length === 0) {
      return; // No updates to apply
    }

    // Build update expression dynamically
    const updateExpression: string[] = [];
    const expressionAttributeNames: Record<string, string> = {};
    const expressionAttributeValues: Record<string, any> = {};

    Object.entries(updateData).forEach(([key, value], index) => {
      const nameKey = `#attr${index}`;
      const valueKey = `:val${index}`;
      
      updateExpression.push(`${nameKey} = ${valueKey}`);
      expressionAttributeNames[nameKey] = key;
      expressionAttributeValues[valueKey] = value;
    });

    // Always update lastModifiedAt
    const lastModifiedKey = `#lastModified`;
    const lastModifiedValue = `:lastModified`;
    updateExpression.push(`${lastModifiedKey} = ${lastModifiedValue}`);
    expressionAttributeNames[lastModifiedKey] = 'lastModifiedAt';
    expressionAttributeValues[lastModifiedValue] = new Date().toISOString();

    try {
      await this.dynamoClient.send(new UpdateItemCommand({
        TableName: this.tableName,
        Key: marshall({ fileId }),
        UpdateExpression: `SET ${updateExpression.join(', ')}`,
        ExpressionAttributeNames: expressionAttributeNames,
        ExpressionAttributeValues: marshall(expressionAttributeValues),
        ConditionExpression: 'attribute_exists(fileId)', // Ensure record exists
      }));
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
        throw new Error(`File metadata not found for fileId: ${fileId}`);
      }
      throw error;
    }
  }

  /**
   * Delete file metadata
   */
  async deleteFileMetadata(fileId: string): Promise<void> {
    try {
      await this.dynamoClient.send(new DeleteItemCommand({
        TableName: this.tableName,
        Key: marshall({ fileId }),
        ConditionExpression: 'attribute_exists(fileId)',
      }));
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
        throw new Error(`File metadata not found for fileId: ${fileId}`);
      }
      throw error;
    }
  }

  /**
   * Query files by upload date (using GSI)
   */
  async queryFilesByUploadDate(
    uploadedBy: string,
    startDate?: string,
    endDate?: string,
    options: QueryOptions = {}
  ): Promise<QueryResult<FileMetadataRecord>> {
    let keyConditionExpression = 'uploadedBy = :uploadedBy';
    const expressionAttributeValues: Record<string, any> = {
      ':uploadedBy': uploadedBy,
    };

    if (startDate && endDate) {
      keyConditionExpression += ' AND uploadedAt BETWEEN :startDate AND :endDate';
      expressionAttributeValues[':startDate'] = startDate;
      expressionAttributeValues[':endDate'] = endDate;
    } else if (startDate) {
      keyConditionExpression += ' AND uploadedAt >= :startDate';
      expressionAttributeValues[':startDate'] = startDate;
    } else if (endDate) {
      keyConditionExpression += ' AND uploadedAt <= :endDate';
      expressionAttributeValues[':endDate'] = endDate;
    }

    try {
      const result = await this.dynamoClient.send(new QueryCommand({
        TableName: this.tableName,
        IndexName: 'UploadDateIndex',
        KeyConditionExpression: keyConditionExpression,
        ExpressionAttributeValues: marshall(expressionAttributeValues),
        Limit: options.limit,
        ExclusiveStartKey: options.exclusiveStartKey ? marshall(options.exclusiveStartKey) : undefined,
        ScanIndexForward: options.scanIndexForward !== false,
      }));

      return {
        items: result.Items?.map(item => unmarshall(item) as FileMetadataRecord) || [],
        lastEvaluatedKey: result.LastEvaluatedKey ? unmarshall(result.LastEvaluatedKey) : undefined,
        count: result.Count || 0,
      };
    } catch (error) {
      console.error('Error querying files by upload date:', error);
      throw error;
    }
  }

  /**
   * Query files by status
   */
  async queryFilesByStatus(
    status: FileMetadataRecord['status'],
    options: QueryOptions = {}
  ): Promise<QueryResult<FileMetadataRecord>> {
    try {
      const result = await this.dynamoClient.send(new QueryCommand({
        TableName: this.tableName,
        IndexName: 'StatusIndex',
        KeyConditionExpression: '#status = :status',
        ExpressionAttributeNames: {
          '#status': 'status',
        },
        ExpressionAttributeValues: marshall({
          ':status': status,
        }),
        Limit: options.limit,
        ExclusiveStartKey: options.exclusiveStartKey ? marshall(options.exclusiveStartKey) : undefined,
        ScanIndexForward: options.scanIndexForward !== false,
      }));

      return {
        items: result.Items?.map(item => unmarshall(item) as FileMetadataRecord) || [],
        lastEvaluatedKey: result.LastEvaluatedKey ? unmarshall(result.LastEvaluatedKey) : undefined,
        count: result.Count || 0,
      };
    } catch (error) {
      console.error('Error querying files by status:', error);
      throw error;
    }
  }

  /**
   * Query files by media type
   */
  async queryFilesByMediaType(
    mediaType: FileMetadataRecord['mediaType'],
    options: QueryOptions = {}
  ): Promise<QueryResult<FileMetadataRecord>> {
    try {
      const result = await this.dynamoClient.send(new QueryCommand({
        TableName: this.tableName,
        IndexName: 'MediaTypeIndex',
        KeyConditionExpression: 'mediaType = :mediaType',
        ExpressionAttributeValues: marshall({
          ':mediaType': mediaType,
        }),
        Limit: options.limit,
        ExclusiveStartKey: options.exclusiveStartKey ? marshall(options.exclusiveStartKey) : undefined,
        ScanIndexForward: options.scanIndexForward !== false,
      }));

      return {
        items: result.Items?.map(item => unmarshall(item) as FileMetadataRecord) || [],
        lastEvaluatedKey: result.LastEvaluatedKey ? unmarshall(result.LastEvaluatedKey) : undefined,
        count: result.Count || 0,
      };
    } catch (error) {
      console.error('Error querying files by media type:', error);
      throw error;
    }
  }

  /**
   * Search files by tags
   */
  async searchFilesByTags(
    tags: string[],
    options: QueryOptions = {}
  ): Promise<QueryResult<FileMetadataRecord>> {
    if (tags.length === 0) {
      return { items: [], count: 0 };
    }

    // Build filter expression for tags
    const filterExpressions: string[] = [];
    const expressionAttributeValues: Record<string, any> = {};

    tags.forEach((tag, index) => {
      const valueKey = `:tag${index}`;
      filterExpressions.push(`contains(tags, ${valueKey})`);
      expressionAttributeValues[valueKey] = tag;
    });

    try {
      const result = await this.dynamoClient.send(new ScanCommand({
        TableName: this.tableName,
        FilterExpression: filterExpressions.join(' OR '),
        ExpressionAttributeValues: marshall(expressionAttributeValues),
        Limit: options.limit,
        ExclusiveStartKey: options.exclusiveStartKey ? marshall(options.exclusiveStartKey) : undefined,
      }));

      return {
        items: result.Items?.map(item => unmarshall(item) as FileMetadataRecord) || [],
        lastEvaluatedKey: result.LastEvaluatedKey ? unmarshall(result.LastEvaluatedKey) : undefined,
        count: result.Count || 0,
      };
    } catch (error) {
      console.error('Error searching files by tags:', error);
      throw error;
    }
  }

  /**
   * Get files that need archival (based on age and access patterns)
   */
  async getFilesForArchival(
    daysSinceLastAccess: number,
    currentStorageClass: string = 'STANDARD',
    options: QueryOptions = {}
  ): Promise<QueryResult<FileMetadataRecord>> {
    const cutoffDate = new Date();
    cutoffDate.setDate(cutoffDate.getDate() - daysSinceLastAccess);
    const cutoffDateString = cutoffDate.toISOString();

    try {
      const result = await this.dynamoClient.send(new QueryCommand({
        TableName: this.tableName,
        IndexName: 'StorageClassIndex',
        KeyConditionExpression: 'storageClass = :storageClass AND lastAccessedAt < :cutoffDate',
        ExpressionAttributeValues: marshall({
          ':storageClass': currentStorageClass,
          ':cutoffDate': cutoffDateString,
        }),
        Limit: options.limit,
        ExclusiveStartKey: options.exclusiveStartKey ? marshall(options.exclusiveStartKey) : undefined,
        ScanIndexForward: options.scanIndexForward !== false,
      }));

      return {
        items: result.Items?.map(item => unmarshall(item) as FileMetadataRecord) || [],
        lastEvaluatedKey: result.LastEvaluatedKey ? unmarshall(result.LastEvaluatedKey) : undefined,
        count: result.Count || 0,
      };
    } catch (error) {
      console.error('Error getting files for archival:', error);
      throw error;
    }
  }

  /**
   * Update file access timestamp
   */
  async updateLastAccessTime(fileId: string): Promise<void> {
    try {
      await this.dynamoClient.send(new UpdateItemCommand({
        TableName: this.tableName,
        Key: marshall({ fileId }),
        UpdateExpression: 'SET lastAccessedAt = :timestamp',
        ExpressionAttributeValues: marshall({
          ':timestamp': new Date().toISOString(),
        }),
        ConditionExpression: 'attribute_exists(fileId)',
      }));
    } catch (error) {
      if (error instanceof Error && error.name === 'ConditionalCheckFailedException') {
        throw new Error(`File metadata not found for fileId: ${fileId}`);
      }
      throw error;
    }
  }

  /**
   * Validate file metadata before operations
   */
  private validateFileMetadata(metadata: FileMetadataRecord): void {
    const requiredFields = ['fileId', 'fileName', 'originalFileName', 'fileSize', 'contentType', 's3Bucket', 's3Key', 'uploadedAt', 'uploadedBy', 'mediaType', 'status'];
    
    for (const field of requiredFields) {
      if (!metadata[field as keyof FileMetadataRecord]) {
        throw new Error(`Missing required field: ${field}`);
      }
    }

    // Validate file size
    if (metadata.fileSize < 0) {
      throw new Error('File size must be non-negative');
    }

    // Validate storage class
    const validStorageClasses = ['STANDARD', 'STANDARD_IA', 'GLACIER', 'DEEP_ARCHIVE'];
    if (metadata.storageClass && !validStorageClasses.includes(metadata.storageClass)) {
      throw new Error(`Invalid storage class: ${metadata.storageClass}`);
    }

    // Validate media type
    const validMediaTypes = ['image', 'video', 'document', 'audio', 'unknown'];
    if (!validMediaTypes.includes(metadata.mediaType)) {
      throw new Error(`Invalid media type: ${metadata.mediaType}`);
    }

    // Validate status
    const validStatuses = ['uploading', 'uploaded', 'classified', 'processing', 'ready', 'archived', 'error', 'validation_failed'];
    if (!validStatuses.includes(metadata.status)) {
      throw new Error(`Invalid status: ${metadata.status}`);
    }
  }

  /**
   * Check if an error is retryable (kept for reference but not used internally)
   */
  private isRetryableError(error: any): boolean {
    if (!error) return false;

    const errorName = error.name || error.constructor?.name || '';
    const errorMessage = error.message || String(error);

    // DynamoDB specific retryable errors
    const retryableErrors = [
      'ProvisionedThroughputExceededException',
      'ThrottlingException',
      'RequestLimitExceeded',
      'ServiceUnavailable',
      'InternalServerError',
      'UnknownError',
      'NetworkingError',
      'TimeoutError'
    ];

    // Check error name
    if (retryableErrors.some(retryableError => errorName.includes(retryableError))) {
      return true;
    }

    // Check error message
    const retryableMessages = [
      'provisioned throughput exceeded',
      'throttling',
      'service unavailable',
      'internal server error',
      'timeout',
      'network error'
    ];

    const lowerMessage = errorMessage.toLowerCase();
    if (retryableMessages.some(message => lowerMessage.includes(message))) {
      return true;
    }

    // Check HTTP status codes
    const statusCode = error.$metadata?.httpStatusCode || error.statusCode;
    const retryableStatusCodes = [429, 500, 502, 503, 504];
    if (statusCode && retryableStatusCodes.includes(statusCode)) {
      return true;
    }

    return false;
  }
}

// Export a default instance for convenience
export const createMetadataDAO = (tableName: string, dynamoClient?: DynamoDBClient): MetadataDAO => {
  return new MetadataDAO(tableName, dynamoClient);
};