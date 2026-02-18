import { describe, it, expect, beforeEach, vi } from 'vitest';
import { MetadataDAO, FileMetadataRecord } from './metadata-dao';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { marshall } from '@aws-sdk/util-dynamodb';

// Mock DynamoDB client for testing
const mockDynamoClient = {
  send: vi.fn(),
} as unknown as DynamoDBClient;

describe('MetadataDAO', () => {
  let dao: MetadataDAO;
  const tableName = 'test-metadata-table';

  beforeEach(() => {
    dao = new MetadataDAO(tableName, mockDynamoClient);
    vi.clearAllMocks();
  });

  describe('createFileMetadata', () => {
    it('should create file metadata with valid data', async () => {
      const metadata: FileMetadataRecord = {
        fileId: 'test-file-id',
        fileName: 'test.jpg',
        originalFileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        s3Bucket: 'test-bucket',
        s3Key: 'uploads/test-file-id/test.jpg',
        storageClass: 'STANDARD',
        uploadedAt: '2024-01-01T00:00:00.000Z',
        uploadedBy: 'test-user',
        mediaType: 'image',
        status: 'uploaded',
      };

      vi.mocked(mockDynamoClient.send).mockResolvedValue({});

      await dao.createFileMetadata(metadata);

      expect(mockDynamoClient.send).toHaveBeenCalledTimes(1);
    });

    it('should throw error for missing required fields', async () => {
      const invalidMetadata = {
        fileId: 'test-file-id',
        // Missing required fields
      } as FileMetadataRecord;

      await expect(dao.createFileMetadata(invalidMetadata)).rejects.toThrow('Missing required field');
    });

    it('should throw error for invalid file size', async () => {
      const metadata: FileMetadataRecord = {
        fileId: 'test-file-id',
        fileName: 'test.jpg',
        originalFileName: 'test.jpg',
        fileSize: -1, // Invalid negative size
        contentType: 'image/jpeg',
        s3Bucket: 'test-bucket',
        s3Key: 'uploads/test-file-id/test.jpg',
        storageClass: 'STANDARD',
        uploadedAt: '2024-01-01T00:00:00.000Z',
        uploadedBy: 'test-user',
        mediaType: 'image',
        status: 'uploaded',
      };

      await expect(dao.createFileMetadata(metadata)).rejects.toThrow('File size must be non-negative');
    });
  });

  describe('getFileMetadata', () => {
    it('should return file metadata when found', async () => {
      const expectedMetadata = {
        fileId: 'test-file-id',
        fileName: 'test.jpg',
        status: 'uploaded',
      };

      // Mock DynamoDB response with properly formatted Item
      vi.mocked(mockDynamoClient.send).mockResolvedValue({
        Item: marshall(expectedMetadata),
      });

      const result = await dao.getFileMetadata('test-file-id');

      expect(result).toEqual(expectedMetadata);
      expect(mockDynamoClient.send).toHaveBeenCalledTimes(1);
    });

    it('should return null when file not found', async () => {
      vi.mocked(mockDynamoClient.send).mockResolvedValue({});

      const result = await dao.getFileMetadata('non-existent-id');

      expect(result).toBeNull();
    });

    it('should return null when DynamoDB returns undefined', async () => {
      vi.mocked(mockDynamoClient.send).mockResolvedValue(undefined);

      const result = await dao.getFileMetadata('non-existent-id');

      expect(result).toBeNull();
    });

    it('should return null when DynamoDB returns null Item', async () => {
      vi.mocked(mockDynamoClient.send).mockResolvedValue({ Item: null });

      const result = await dao.getFileMetadata('non-existent-id');

      expect(result).toBeNull();
    });
  });

  describe('updateFileMetadata', () => {
    it('should update file metadata successfully', async () => {
      const updates = {
        status: 'classified' as const,
        mediaType: 'image' as const,
      };

      vi.mocked(mockDynamoClient.send).mockResolvedValue({});

      await dao.updateFileMetadata('test-file-id', updates);

      expect(mockDynamoClient.send).toHaveBeenCalledTimes(1);
    });

    it('should not update when no changes provided', async () => {
      await dao.updateFileMetadata('test-file-id', {});

      expect(mockDynamoClient.send).not.toHaveBeenCalled();
    });
  });

  describe('validation', () => {
    it('should validate storage class', async () => {
      const metadata: FileMetadataRecord = {
        fileId: 'test-file-id',
        fileName: 'test.jpg',
        originalFileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        s3Bucket: 'test-bucket',
        s3Key: 'uploads/test-file-id/test.jpg',
        storageClass: 'INVALID' as any, // Invalid storage class
        uploadedAt: '2024-01-01T00:00:00.000Z',
        uploadedBy: 'test-user',
        mediaType: 'image',
        status: 'uploaded',
      };

      await expect(dao.createFileMetadata(metadata)).rejects.toThrow('Invalid storage class');
    });

    it('should validate status', async () => {
      const metadata: FileMetadataRecord = {
        fileId: 'test-file-id',
        fileName: 'test.jpg',
        originalFileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        s3Bucket: 'test-bucket',
        s3Key: 'uploads/test-file-id/test.jpg',
        storageClass: 'STANDARD',
        uploadedAt: '2024-01-01T00:00:00.000Z',
        uploadedBy: 'test-user',
        mediaType: 'image',
        status: 'invalid' as any, // Invalid status
      };

      await expect(dao.createFileMetadata(metadata)).rejects.toThrow('Invalid status');
    });
  });
});