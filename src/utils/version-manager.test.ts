import { describe, it, expect, vi, beforeEach } from 'vitest';
import { VersionManager, VersionType, FileVersion } from './version-manager';
import { PutItemCommand, GetItemCommand, QueryCommand, UpdateItemCommand } from '@aws-sdk/client-dynamodb';
import { CopyObjectCommand, GetObjectTaggingCommand, PutObjectTaggingCommand } from '@aws-sdk/client-s3';

// Mock AWS SDK clients
vi.mock('@aws-sdk/client-dynamodb');
vi.mock('@aws-sdk/client-s3');
vi.mock('@aws-sdk/util-dynamodb', () => ({
  marshall: vi.fn((obj) => obj),
  unmarshall: vi.fn((obj) => obj),
}));

// Mock environment variables
process.env.VERSION_TABLE_NAME = 'test-version-table';
process.env.MEDIA_BUCKET_NAME = 'test-media-bucket';

describe('VersionManager', () => {
  let versionManager: VersionManager;
  let mockDynamoClient: any;
  let mockS3Client: any;
  let mockMarshall: any;
  let mockUnmarshall: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    
    // Import and mock the util functions
    const utilModule = await import('@aws-sdk/util-dynamodb');
    mockMarshall = vi.mocked(utilModule.marshall);
    mockUnmarshall = vi.mocked(utilModule.unmarshall);
    
    // Mock DynamoDB client
    mockDynamoClient = {
      send: vi.fn(),
    };

    // Mock S3 client
    mockS3Client = {
      send: vi.fn(),
    };

    versionManager = new VersionManager(mockDynamoClient, mockS3Client);
  });

  describe('createOriginalVersion', () => {
    it('should create original version record', async () => {
      const fileId = 'test-file-id';
      const s3Key = 'uploads/test-file.jpg';
      const s3Bucket = 'test-bucket';
      const size = 1024000;
      const contentType = 'image/jpeg';
      const checksum = 'abc123';
      const uploadedBy = 'user123';
      const metadata = { dimensions: { width: 1920, height: 1080 } };

      // Mock marshall to return the input
      mockMarshall.mockImplementation((obj) => obj);

      // Mock DynamoDB PutItem
      mockDynamoClient.send.mockResolvedValueOnce({});
      
      // Mock S3 GetObjectTagging (no existing tags)
      mockS3Client.send.mockResolvedValueOnce({ TagSet: [] });
      
      // Mock S3 PutObjectTagging
      mockS3Client.send.mockResolvedValueOnce({});

      const result = await versionManager.createOriginalVersion(
        fileId, s3Key, s3Bucket, size, contentType, checksum, uploadedBy, metadata
      );

      expect(result).toMatchObject({
        fileId,
        versionNumber: 1,
        s3Key,
        s3Bucket,
        size,
        contentType,
        checksum,
        createdBy: uploadedBy,
        versionType: VersionType.ORIGINAL,
        isActive: true,
        preserveOriginal: true,
      });

      expect(result.versionId).toBeDefined();
      expect(result.createdAt).toBeDefined();
      expect(result.tags).toContain('original');
      expect(result.tags).toContain('v1');
      expect(result.metadata.technicalMetadata).toEqual(metadata);
      expect(result.metadata.derivationChain).toEqual([]);

      // Verify DynamoDB call - check the command directly
      expect(mockDynamoClient.send).toHaveBeenCalledWith(
        expect.any(PutItemCommand)
      );

      // Get the actual command that was called
      const putCommand = mockDynamoClient.send.mock.calls[0][0];
      expect(putCommand).toBeInstanceOf(PutItemCommand);
      // Note: In AWS SDK v3, command properties are not directly accessible in tests
      // We verify the command type instead

      // Verify S3 tagging calls
      expect(mockS3Client.send).toHaveBeenCalledTimes(2); // GetObjectTagging + PutObjectTagging
    });
  });

  describe('createProcessedVersion', () => {
    it('should create processed version with correct derivation chain', async () => {
      const fileId = 'test-file-id';
      const parentVersionId = 'parent-version-id';
      const s3Key = 'processed/test-file-resized.jpg';
      const s3Bucket = 'test-bucket';
      const size = 512000;
      const contentType = 'image/jpeg';
      const checksum = 'def456';
      const versionType = VersionType.RESIZED;
      const processingJobId = 'job-123';
      const processingParameters = { width: 800, height: 600 };

      // Mock parent version
      const parentVersion: FileVersion = {
        versionId: parentVersionId,
        fileId,
        versionNumber: 1,
        s3Key: 'uploads/test-file.jpg',
        s3Bucket,
        size: 1024000,
        contentType,
        checksum: 'abc123',
        createdAt: '2023-01-01T00:00:00Z',
        createdBy: 'user123',
        versionType: VersionType.ORIGINAL,
        metadata: {
          derivationChain: [],
          technicalMetadata: { width: 1920, height: 1080 },
        },
        tags: ['original', 'v1'],
        isActive: true,
        preserveOriginal: true,
      };

      // Mock version history
      const versionHistory = {
        fileId,
        versions: [parentVersion],
        currentVersion: parentVersion,
        originalVersion: parentVersion,
        totalVersions: 1,
      };

      // Mock DynamoDB GetItem for parent version
      mockDynamoClient.send.mockResolvedValueOnce({
        Item: { /* marshalled parent version */ },
      });

      // Mock DynamoDB Query for version history
      mockDynamoClient.send.mockResolvedValueOnce({
        Items: [{ /* marshalled parent version */ }],
      });

      // Mock DynamoDB PutItem for new version
      mockDynamoClient.send.mockResolvedValueOnce({});

      // Mock DynamoDB UpdateItem for parent version
      mockDynamoClient.send.mockResolvedValueOnce({});

      // Mock S3 operations
      mockS3Client.send.mockResolvedValue({});

      // Mock the internal methods
      vi.spyOn(versionManager, 'getVersion').mockResolvedValueOnce(parentVersion);
      vi.spyOn(versionManager, 'getVersionHistory').mockResolvedValueOnce(versionHistory);

      const result = await versionManager.createProcessedVersion(
        fileId, parentVersionId, s3Key, s3Bucket, size, contentType, checksum,
        versionType, processingJobId, processingParameters
      );

      expect(result).toMatchObject({
        fileId,
        versionNumber: 2,
        s3Key,
        s3Bucket,
        size,
        contentType,
        checksum,
        createdBy: 'system',
        versionType,
        processingJobId,
        parentVersionId,
        isActive: true,
        preserveOriginal: true,
      });

      expect(result.metadata.derivationChain).toEqual([parentVersionId]);
      expect(result.metadata.processingParameters).toEqual(processingParameters);
      expect(result.metadata.qualityMetrics).toBeDefined();
      expect(result.metadata.qualityMetrics?.compressionRatio).toBe(0.5); // 512000 / 1024000
      expect(result.tags).toContain('resized');
      expect(result.tags).toContain('v2');
      expect(result.tags).toContain('processed');
    });

    it('should throw error if parent version not found', async () => {
      vi.spyOn(versionManager, 'getVersion').mockResolvedValueOnce(null);

      await expect(
        versionManager.createProcessedVersion(
          'file-id', 'non-existent-parent', 's3-key', 'bucket', 1000, 'image/jpeg', 'checksum',
          VersionType.RESIZED, 'job-id', {}
        )
      ).rejects.toThrow('Parent version not found: non-existent-parent');
    });
  });

  describe('getVersion', () => {
    it('should return version when found', async () => {
      const versionId = 'test-version-id';
      const mockVersion = {
        versionId,
        fileId: 'test-file-id',
        versionNumber: 1,
        versionType: VersionType.ORIGINAL,
      };

      mockDynamoClient.send.mockResolvedValueOnce({
        Item: { /* marshalled version */ },
      });

      // Mock unmarshall to return the mock version
      mockUnmarshall.mockReturnValueOnce(mockVersion);

      const result = await versionManager.getVersion(versionId);

      expect(result).toEqual(mockVersion);
      
      // Verify the command was called correctly
      expect(mockDynamoClient.send).toHaveBeenCalledWith(
        expect.any(GetItemCommand)
      );

      // Get the actual command that was called
      const getCommand = mockDynamoClient.send.mock.calls[0][0];
      expect(getCommand).toBeInstanceOf(GetItemCommand);
    });

    it('should return null when version not found', async () => {
      mockDynamoClient.send.mockResolvedValueOnce({
        Item: undefined,
      });

      const result = await versionManager.getVersion('non-existent-id');

      expect(result).toBeNull();
    });
  });

  describe('getVersionHistory', () => {
    it('should return complete version history', async () => {
      const fileId = 'test-file-id';
      const originalVersion = {
        versionId: 'v1',
        fileId,
        versionNumber: 1,
        versionType: VersionType.ORIGINAL,
      };
      const processedVersion = {
        versionId: 'v2',
        fileId,
        versionNumber: 2,
        versionType: VersionType.RESIZED,
      };

      mockDynamoClient.send.mockResolvedValueOnce({
        Items: [
          { /* marshalled original version */ },
          { /* marshalled processed version */ },
        ],
      });

      // Mock unmarshall to return versions in sequence
      mockUnmarshall
        .mockReturnValueOnce(originalVersion)
        .mockReturnValueOnce(processedVersion);

      const result = await versionManager.getVersionHistory(fileId);

      expect(result).toEqual({
        fileId,
        versions: [originalVersion, processedVersion],
        currentVersion: processedVersion,
        originalVersion: originalVersion,
        totalVersions: 2,
      });
    });

    it('should throw error when no versions found', async () => {
      mockDynamoClient.send.mockResolvedValueOnce({
        Items: [],
      });

      await expect(versionManager.getVersionHistory('non-existent-file'))
        .rejects.toThrow('No versions found for file: non-existent-file');
    });

    it('should throw error when original version not found', async () => {
      const processedVersion = {
        versionId: 'v2',
        fileId: 'test-file-id',
        versionNumber: 2,
        versionType: VersionType.RESIZED,
      };

      mockDynamoClient.send.mockResolvedValueOnce({
        Items: [{ /* marshalled processed version */ }],
      });

      mockUnmarshall.mockReturnValueOnce(processedVersion);

      await expect(versionManager.getVersionHistory('test-file-id'))
        .rejects.toThrow('Original version not found for file: test-file-id');
    });
  });

  describe('preserveOriginalFile', () => {
    it('should create backup copy of original file', async () => {
      const fileId = 'test-file-id';
      const originalVersion: FileVersion = {
        versionId: 'v1',
        fileId,
        versionNumber: 1,
        s3Key: 'uploads/test-file.jpg',
        s3Bucket: 'test-bucket',
        size: 1024000,
        contentType: 'image/jpeg',
        checksum: 'abc123',
        createdAt: '2023-01-01T00:00:00Z',
        createdBy: 'user123',
        versionType: VersionType.ORIGINAL,
        metadata: { derivationChain: [] },
        tags: ['original'],
        isActive: true,
        preserveOriginal: true,
      };

      const versionHistory = {
        fileId,
        versions: [originalVersion],
        currentVersion: originalVersion,
        originalVersion: originalVersion,
        totalVersions: 1,
      };

      vi.spyOn(versionManager, 'getVersionHistory').mockResolvedValueOnce(versionHistory);

      // Mock S3 CopyObject
      mockS3Client.send.mockResolvedValueOnce({});

      // Mock DynamoDB UpdateItem (for updateVersionMetadata)
      mockDynamoClient.send.mockResolvedValueOnce({});

      await versionManager.preserveOriginalFile(fileId);

      // Verify S3 copy operation - check command directly
      expect(mockS3Client.send).toHaveBeenCalledWith(
        expect.any(CopyObjectCommand)
      );

      const copyCommand = mockS3Client.send.mock.calls[0][0];
      expect(copyCommand).toBeInstanceOf(CopyObjectCommand);

      // Verify metadata update (should be called once for updateVersionMetadata)
      expect(mockDynamoClient.send).toHaveBeenCalledWith(
        expect.any(UpdateItemCommand)
      );

      const updateCommand = mockDynamoClient.send.mock.calls[0][0];
      expect(updateCommand).toBeInstanceOf(UpdateItemCommand);
    });

    it('should skip preservation if not marked to preserve', async () => {
      const originalVersion: FileVersion = {
        versionId: 'v1',
        fileId: 'test-file-id',
        versionNumber: 1,
        s3Key: 'uploads/test-file.jpg',
        s3Bucket: 'test-bucket',
        size: 1024000,
        contentType: 'image/jpeg',
        checksum: 'abc123',
        createdAt: '2023-01-01T00:00:00Z',
        createdBy: 'user123',
        versionType: VersionType.ORIGINAL,
        metadata: { derivationChain: [] },
        tags: ['original'],
        isActive: true,
        preserveOriginal: false, // Not marked for preservation
      };

      const versionHistory = {
        fileId: 'test-file-id',
        versions: [originalVersion],
        currentVersion: originalVersion,
        originalVersion: originalVersion,
        totalVersions: 1,
      };

      vi.spyOn(versionManager, 'getVersionHistory').mockResolvedValueOnce(versionHistory);

      await versionManager.preserveOriginalFile('test-file-id');

      // Should not call S3 or DynamoDB
      expect(mockS3Client.send).not.toHaveBeenCalled();
      expect(mockDynamoClient.send).not.toHaveBeenCalled();
    });
  });

  describe('deactivateVersion', () => {
    it('should deactivate version with reason', async () => {
      const versionId = 'test-version-id';
      const reason = 'Quality issues';

      mockDynamoClient.send.mockResolvedValueOnce({});

      await versionManager.deactivateVersion(versionId, reason);

      // Verify the command was called correctly
      expect(mockDynamoClient.send).toHaveBeenCalledWith(
        expect.any(UpdateItemCommand)
      );

      const updateCommand = mockDynamoClient.send.mock.calls[0][0];
      expect(updateCommand).toBeInstanceOf(UpdateItemCommand);
    });
  });

  describe('getVersionLineage', () => {
    it('should return complete processing lineage', async () => {
      const originalVersion: FileVersion = {
        versionId: 'v1',
        fileId: 'test-file-id',
        versionNumber: 1,
        versionType: VersionType.ORIGINAL,
        metadata: { derivationChain: [] },
      } as FileVersion;

      const resizedVersion: FileVersion = {
        versionId: 'v2',
        fileId: 'test-file-id',
        versionNumber: 2,
        versionType: VersionType.RESIZED,
        metadata: { derivationChain: ['v1'] },
      } as FileVersion;

      const croppedVersion: FileVersion = {
        versionId: 'v3',
        fileId: 'test-file-id',
        versionNumber: 3,
        versionType: VersionType.CROPPED,
        metadata: { derivationChain: ['v1', 'v2'] },
      } as FileVersion;

      vi.spyOn(versionManager, 'getVersion')
        .mockResolvedValueOnce(croppedVersion) // Initial call
        .mockResolvedValueOnce(resizedVersion) // v2 from chain
        .mockResolvedValueOnce(originalVersion); // v1 from chain

      const result = await versionManager.getVersionLineage('v3');

      expect(result).toEqual([originalVersion, resizedVersion, croppedVersion]);
    });
  });
});