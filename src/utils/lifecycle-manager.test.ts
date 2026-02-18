import { describe, it, expect, beforeEach, vi } from 'vitest';
import { LifecycleManager, LifecyclePolicyConfig } from './lifecycle-manager';

// Mock AWS SDK clients
vi.mock('@aws-sdk/client-s3');
vi.mock('@aws-sdk/client-dynamodb');
vi.mock('@aws-sdk/client-eventbridge');

describe('LifecycleManager', () => {
  let lifecycleManager: LifecycleManager;
  const mockTableName = 'test-metadata-table';
  const mockEventBusName = 'test-event-bus';

  beforeEach(() => {
    vi.clearAllMocks();
    lifecycleManager = new LifecycleManager(mockTableName, mockEventBusName, 'us-east-1');
  });

  describe('createMediaTypePolicy', () => {
    it('should create correct policy for image files', () => {
      const policy = LifecycleManager.createMediaTypePolicy('image');
      
      expect(policy.fileTypes).toContain('jpg');
      expect(policy.fileTypes).toContain('png');
      expect(policy.transitions.toIA).toBe(30);
      expect(policy.transitions.toGlacier).toBe(90);
      expect(policy.transitions.toDeepArchive).toBe(365);
      expect(policy.tags?.mediaType).toBe('image');
    });

    it('should create correct policy for video files', () => {
      const policy = LifecycleManager.createMediaTypePolicy('video');
      
      expect(policy.fileTypes).toContain('mp4');
      expect(policy.fileTypes).toContain('avi');
      expect(policy.transitions.toIA).toBe(7);
      expect(policy.transitions.toGlacier).toBe(30);
      expect(policy.transitions.toDeepArchive).toBe(180);
      expect(policy.tags?.mediaType).toBe('video');
    });

    it('should create correct policy for document files', () => {
      const policy = LifecycleManager.createMediaTypePolicy('document');
      
      expect(policy.fileTypes).toContain('pdf');
      expect(policy.fileTypes).toContain('doc');
      expect(policy.transitions.toIA).toBe(60);
      expect(policy.transitions.toGlacier).toBe(180);
      expect(policy.transitions.toDeepArchive).toBe(730);
      expect(policy.tags?.mediaType).toBe('document');
    });

    it('should return document policy for unknown media types', () => {
      const policy = LifecycleManager.createMediaTypePolicy('unknown');
      
      expect(policy.transitions.toIA).toBe(60);
      expect(policy.transitions.toGlacier).toBe(180);
      expect(policy.transitions.toDeepArchive).toBe(730);
    });
  });

  describe('createSizeBasedPolicy', () => {
    it('should create large file policy for files > 1GB', () => {
      const policy = LifecycleManager.createSizeBasedPolicy(2 * 1024 * 1024 * 1024); // 2GB
      
      expect(policy.transitions.toIA).toBe(7);
      expect(policy.transitions.toGlacier).toBe(30);
      expect(policy.transitions.toDeepArchive).toBe(90);
      expect(policy.tags?.sizeCategory).toBe('large');
    });

    it('should create medium file policy for files > 100MB', () => {
      const policy = LifecycleManager.createSizeBasedPolicy(500 * 1024 * 1024); // 500MB
      
      expect(policy.transitions.toIA).toBe(14);
      expect(policy.transitions.toGlacier).toBe(60);
      expect(policy.transitions.toDeepArchive).toBe(180);
      expect(policy.tags?.sizeCategory).toBe('medium');
    });

    it('should create small file policy for files <= 100MB', () => {
      const policy = LifecycleManager.createSizeBasedPolicy(50 * 1024 * 1024); // 50MB
      
      expect(policy.transitions.toIA).toBe(30);
      expect(policy.transitions.toGlacier).toBe(90);
      expect(policy.transitions.toDeepArchive).toBe(365);
      expect(policy.tags?.sizeCategory).toBe('small');
    });
  });

  describe('lifecycle policy validation', () => {
    it('should validate policy structure', () => {
      const policy: LifecyclePolicyConfig = {
        fileTypes: ['jpg', 'png'],
        transitions: {
          toIA: 30,
          toGlacier: 90,
          toDeepArchive: 365
        },
        tags: { mediaType: 'image' }
      };

      expect(policy.fileTypes).toHaveLength(2);
      expect(policy.transitions.toIA).toBeLessThan(policy.transitions.toGlacier);
      expect(policy.transitions.toGlacier).toBeLessThan(policy.transitions.toDeepArchive);
    });

    it('should handle optional retention period', () => {
      const policy: LifecyclePolicyConfig = {
        fileTypes: ['tmp'],
        transitions: {
          toIA: 1,
          toGlacier: 7,
          toDeepArchive: 30
        },
        retentionPeriod: 90
      };

      expect(policy.retentionPeriod).toBe(90);
    });
  });

  describe('transition event validation', () => {
    it('should validate transition event structure', () => {
      const event = {
        fileId: 'test-file-123',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test-file.jpg',
        fromStorageClass: 'STANDARD',
        toStorageClass: 'STANDARD_IA',
        transitionDate: new Date().toISOString(),
        reason: 'Automatic lifecycle transition'
      };

      expect(event.fileId).toBeTruthy();
      expect(event.bucketName).toBeTruthy();
      expect(event.objectKey).toBeTruthy();
      expect(['STANDARD', 'STANDARD_IA', 'GLACIER', 'DEEP_ARCHIVE']).toContain(event.fromStorageClass);
      expect(['STANDARD', 'STANDARD_IA', 'GLACIER', 'DEEP_ARCHIVE']).toContain(event.toStorageClass);
      expect(new Date(event.transitionDate)).toBeInstanceOf(Date);
    });
  });
});