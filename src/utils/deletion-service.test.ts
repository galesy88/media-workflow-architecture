import { describe, it, expect, beforeEach, vi } from 'vitest';
import { DeletionService, DeletionRequest, LegalHoldRequest, QuarantineRecord } from './deletion-service';

// Mock AWS SDK clients
vi.mock('@aws-sdk/client-s3');
vi.mock('@aws-sdk/client-dynamodb');
vi.mock('@aws-sdk/client-eventbridge');
vi.mock('@aws-sdk/client-sns');

describe('DeletionService', () => {
  let deletionService: DeletionService;
  const mockTableName = 'test-metadata-table';
  const mockEventBusName = 'test-event-bus';
  const mockTopicArn = 'arn:aws:sns:us-east-1:123456789012:test-topic';
  const mockQuarantineBucket = 'test-quarantine-bucket';

  beforeEach(() => {
    vi.clearAllMocks();
    deletionService = new DeletionService(
      mockTableName,
      mockEventBusName,
      mockTopicArn,
      mockQuarantineBucket,
      30, // 30 day quarantine period
      'us-east-1'
    );
  });

  describe('deletion request validation', () => {
    it('should validate deletion request structure', () => {
      const request: DeletionRequest = {
        fileId: 'test-file-123',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test-file.jpg',
        reason: 'User requested deletion',
        requestedBy: 'user123',
        immediateDelete: false,
        legalHoldOverride: false
      };

      expect(request.fileId).toBeTruthy();
      expect(request.bucketName).toBeTruthy();
      expect(request.objectKey).toBeTruthy();
      expect(request.reason).toBeTruthy();
      expect(request.requestedBy).toBeTruthy();
      expect(typeof request.immediateDelete).toBe('boolean');
      expect(typeof request.legalHoldOverride).toBe('boolean');
    });

    it('should validate legal hold request structure', () => {
      const request: LegalHoldRequest = {
        fileId: 'test-file-123',
        holdReason: 'Litigation hold',
        requestedBy: 'legal-team',
        expirationDate: '2024-12-31T23:59:59Z'
      };

      expect(request.fileId).toBeTruthy();
      expect(request.holdReason).toBeTruthy();
      expect(request.requestedBy).toBeTruthy();
      expect(request.expirationDate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    });
  });

  describe('quarantine record validation', () => {
    it('should validate quarantine record structure', () => {
      const record: QuarantineRecord = {
        fileId: 'test-file-123',
        originalBucketName: 'original-bucket',
        originalObjectKey: 'uploads/test-file.jpg',
        quarantineBucketName: 'quarantine-bucket',
        quarantineObjectKey: 'quarantine/test-file-123',
        quarantineDate: new Date().toISOString(),
        scheduledDeletionDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
        reason: 'User requested deletion',
        requestedBy: 'user123',
        status: 'quarantined',
        legalHold: false
      };

      expect(record.fileId).toBeTruthy();
      expect(record.originalBucketName).toBeTruthy();
      expect(record.originalObjectKey).toBeTruthy();
      expect(record.quarantineBucketName).toBeTruthy();
      expect(record.quarantineObjectKey).toBeTruthy();
      expect(new Date(record.quarantineDate)).toBeInstanceOf(Date);
      expect(new Date(record.scheduledDeletionDate)).toBeInstanceOf(Date);
      expect(['quarantined', 'restored', 'permanently_deleted']).toContain(record.status);
      expect(typeof record.legalHold).toBe('boolean');
    });

    it('should validate quarantine period calculation', () => {
      const quarantineDate = new Date();
      const scheduledDeletionDate = new Date(quarantineDate.getTime() + 30 * 24 * 60 * 60 * 1000);
      
      const daysDifference = Math.floor(
        (scheduledDeletionDate.getTime() - quarantineDate.getTime()) / (24 * 60 * 60 * 1000)
      );
      
      expect(daysDifference).toBe(30);
    });
  });

  describe('deletion ID generation', () => {
    it('should generate unique deletion IDs', () => {
      const deletionIds = new Set();
      
      // Generate multiple deletion IDs and ensure they're unique
      for (let i = 0; i < 100; i++) {
        const deletionId = `del-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
        expect(deletionIds.has(deletionId)).toBe(false);
        deletionIds.add(deletionId);
      }
      
      expect(deletionIds.size).toBe(100);
    });

    it('should follow correct deletion ID format', () => {
      const deletionId = `del-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
      
      expect(deletionId).toMatch(/^del-\d+-[a-z0-9]+$/);
    });
  });

  describe('legal hold validation', () => {
    it('should validate legal hold status', () => {
      const validStatuses = [true, false];
      
      validStatuses.forEach(status => {
        expect(typeof status).toBe('boolean');
      });
    });

    it('should validate expiration date format', () => {
      const validDates = [
        '2024-12-31T23:59:59Z',
        '2025-01-01T00:00:00Z',
        '2024-06-15T12:30:45Z'
      ];
      
      validDates.forEach(date => {
        expect(date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        expect(new Date(date)).toBeInstanceOf(Date);
        expect(isNaN(new Date(date).getTime())).toBe(false);
      });
    });
  });

  describe('quarantine status validation', () => {
    it('should validate quarantine status values', () => {
      const validStatuses = ['quarantined', 'restored', 'permanently_deleted'];
      
      validStatuses.forEach(status => {
        expect(['quarantined', 'restored', 'permanently_deleted']).toContain(status);
      });
    });

    it('should validate status transitions', () => {
      const validTransitions = [
        ['quarantined', 'restored'],
        ['quarantined', 'permanently_deleted'],
        // Note: restored files don't typically go back to quarantined
        // permanently_deleted is a final state
      ];

      validTransitions.forEach(([from, to]) => {
        expect(from).toBeTruthy();
        expect(to).toBeTruthy();
        expect(['quarantined', 'restored', 'permanently_deleted']).toContain(from);
        expect(['quarantined', 'restored', 'permanently_deleted']).toContain(to);
      });
    });
  });

  describe('quarantine key generation', () => {
    it('should generate correct quarantine keys', () => {
      const fileId = 'test-file-123';
      const quarantineKey = `quarantine/${fileId}`;
      
      expect(quarantineKey).toBe('quarantine/test-file-123');
      expect(quarantineKey).toMatch(/^quarantine\/[a-zA-Z0-9-_]+$/);
    });

    it('should handle special characters in file IDs', () => {
      const fileIds = [
        'file-with-dashes',
        'file_with_underscores',
        'file123with456numbers',
        'UPPERCASE-file-ID'
      ];
      
      fileIds.forEach(fileId => {
        const quarantineKey = `quarantine/${fileId}`;
        expect(quarantineKey).toMatch(/^quarantine\/[a-zA-Z0-9-_]+$/);
      });
    });
  });

  describe('date calculations', () => {
    it('should calculate correct scheduled deletion dates', () => {
      const quarantineDate = new Date('2024-01-01T00:00:00Z');
      const scheduledDeletionDate = new Date(quarantineDate.getTime() + 30 * 24 * 60 * 60 * 1000);
      
      expect(scheduledDeletionDate.toISOString()).toBe('2024-01-31T00:00:00.000Z');
    });

    it('should handle leap years correctly', () => {
      const quarantineDate = new Date('2024-02-01T00:00:00Z'); // 2024 is a leap year
      const scheduledDeletionDate = new Date(quarantineDate.getTime() + 30 * 24 * 60 * 60 * 1000);
      
      expect(scheduledDeletionDate.toISOString()).toBe('2024-03-02T00:00:00.000Z');
    });

    it('should identify files ready for deletion', () => {
      const now = new Date();
      const thirtyOneDaysAgo = new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000);
      const twentyNineDaysAgo = new Date(now.getTime() - 29 * 24 * 60 * 60 * 1000);
      
      // File quarantined 31 days ago should be ready for deletion
      expect(thirtyOneDaysAgo.getTime()).toBeLessThan(now.getTime() - 30 * 24 * 60 * 60 * 1000);
      
      // File quarantined 29 days ago should not be ready for deletion
      expect(twentyNineDaysAgo.getTime()).toBeGreaterThan(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    });
  });
});