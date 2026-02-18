/**
 * Unit tests for event-driven architecture components
 * Tests EventBridge events, SQS queue management, and SNS notifications
 */

import { describe, it, expect } from 'vitest';
import { 
  validateEvent, 
  createEventBridgeEvent, 
  EventPublisher,
  FileUploadEvent,
  FileClassificationEvent,
  ErrorEvent
} from '../types/events';
import { QueueManager, DLQHandler } from './queue-manager';
import { NotificationService, NotificationFormatter } from './notification-service';

describe('Event-Driven Architecture', () => {
  describe('Event Validation', () => {
    it('should validate file upload events correctly', () => {
      const uploadEvent: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      expect(() => validateEvent(uploadEvent, 'file.uploaded')).not.toThrow();
    });

    it('should validate classification events correctly', () => {
      const classificationEvent: FileClassificationEvent = {
        eventType: 'file.classified',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        mediaType: 'image',
        classification: {
          confidence: 0.95,
          tags: ['photo', 'landscape'],
          technicalMetadata: {
            width: 1920,
            height: 1080,
            format: 'JPEG',
          },
        },
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      expect(() => validateEvent(classificationEvent, 'file.classified')).not.toThrow();
    });

    it('should throw error for invalid events', () => {
      const invalidEvent = {
        eventType: 'file.uploaded',
        // Missing required fields
      };

      expect(() => validateEvent(invalidEvent, 'file.uploaded')).toThrow();
    });

    it('should throw error for unknown event types', () => {
      const event = {
        eventType: 'unknown.event',
        fileId: 'test',
        timestamp: new Date().toISOString(),
        source: 'test',
      };

      expect(() => validateEvent(event, 'unknown.event')).toThrow();
    });
  });

  describe('EventBridge Event Creation', () => {
    it('should create properly formatted EventBridge events', () => {
      const uploadEvent: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      const eventBridgeEvent = createEventBridgeEvent('File Upload', uploadEvent);

      expect(eventBridgeEvent.Source).toBe('media-workflow');
      expect(eventBridgeEvent.DetailType).toBe('File Upload');
      expect(eventBridgeEvent.Detail).toEqual(uploadEvent);
      expect(eventBridgeEvent.Time).toBeDefined();
    });
  });

  describe('Event Publisher', () => {
    it('should validate events before publishing', async () => {
      const publisher = new EventPublisher('test-bus');
      
      const validEvent: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      // Should not throw for valid event
      await expect(publisher.publishEvent('File Upload', validEvent)).resolves.not.toThrow();
    });
  });

  describe('Queue Manager', () => {
    it('should create queue manager instance', () => {
      const queueManager = new QueueManager('us-east-1');
      expect(queueManager).toBeDefined();
    });

    it('should handle message sending', async () => {
      const queueManager = new QueueManager('us-east-1');
      
      const event: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      const messageId = await queueManager.sendMessage('test-queue-url', event);
      expect(messageId).toBeDefined();
    });

    it('should handle message receiving', async () => {
      const queueManager = new QueueManager('us-east-1');
      
      const messages = await queueManager.receiveMessages('test-queue-url', 1, 0);
      expect(Array.isArray(messages)).toBe(true);
    });

    it('should get queue metrics', async () => {
      const queueManager = new QueueManager('us-east-1');
      
      const metrics = await queueManager.getQueueMetrics('test-queue-url');
      expect(metrics).toHaveProperty('approximateNumberOfMessages');
      expect(metrics).toHaveProperty('approximateNumberOfMessagesNotVisible');
      expect(metrics).toHaveProperty('approximateNumberOfMessagesDelayed');
    });
  });

  describe('Dead Letter Queue Handler', () => {
    it('should create DLQ handler instance', () => {
      const queueManager = new QueueManager('us-east-1');
      const dlqHandler = new DLQHandler(queueManager);
      expect(dlqHandler).toBeDefined();
    });

    it('should handle processing DLQ messages', async () => {
      const queueManager = new QueueManager('us-east-1');
      const dlqHandler = new DLQHandler(queueManager);
      
      // Should not throw when processing empty DLQ
      await expect(dlqHandler.handleProcessingDLQ('test-dlq-url')).resolves.not.toThrow();
    });
  });

  describe('Notification Service', () => {
    it('should create notification service instance', () => {
      const notificationService = new NotificationService('us-east-1');
      expect(notificationService).toBeDefined();
    });

    it('should format upload event notifications', () => {
      const notificationService = new NotificationService('us-east-1');
      
      const uploadEvent: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      const notification = notificationService.formatEventNotification(uploadEvent);
      
      expect(notification.subject).toBe('File Upload Complete');
      expect(notification.message).toContain('test.jpg');
      expect(notification.message).toContain('test-file-123');
      expect(notification.attributes).toHaveProperty('eventType', 'file.uploaded');
    });

    it('should format error event notifications', () => {
      const notificationService = new NotificationService('us-east-1');
      
      const errorEvent: ErrorEvent = {
        eventType: 'error.processing',
        fileId: 'test-file-123',
        errorCode: 'PROCESSING_FAILED',
        errorMessage: 'Failed to process image',
        retryable: true,
        retryCount: 1,
        maxRetries: 3,
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      const notification = notificationService.formatEventNotification(errorEvent);
      
      expect(notification.subject).toBe('Error: PROCESSING');
      expect(notification.message).toContain('Failed to process image');
      expect(notification.message).toContain('Retry 1/3');
      expect(notification.attributes).toHaveProperty('eventType', 'error.processing');
    });

    it('should publish notifications', async () => {
      const notificationService = new NotificationService('us-east-1');
      
      const notification = {
        subject: 'Test Notification',
        message: 'This is a test message',
        attributes: { test: 'value' },
      };

      const messageId = await notificationService.publishNotification('test-topic-arn', notification);
      expect(messageId).toBeDefined();
    });
  });

  describe('Notification Formatters', () => {
    it('should format notifications for email', () => {
      const uploadEvent: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      const emailNotification = NotificationFormatter.formatForEmail(uploadEvent);
      
      expect(emailNotification.message).toContain('<h2>');
      expect(emailNotification.message).toContain('<ul>');
      expect(emailNotification.message).toContain('Event Type');
    });

    it('should format notifications for SMS', () => {
      const uploadEvent: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      const smsNotification = NotificationFormatter.formatForSMS(uploadEvent);
      
      // SMS messages should be short
      expect(smsNotification.message.length).toBeLessThanOrEqual(160);
    });

    it('should format notifications for Slack', () => {
      const uploadEvent: FileUploadEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test.jpg',
        uploadedBy: 'user-123',
        timestamp: new Date().toISOString(),
        source: 'media-workflow',
      };

      const slackNotification = NotificationFormatter.formatForSlack(uploadEvent);
      
      const slackMessage = JSON.parse(slackNotification.message);
      expect(slackMessage).toHaveProperty('blocks');
      expect(slackMessage.blocks).toHaveLength(2);
    });
  });
});