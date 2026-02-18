import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NotificationService, NotificationFormatter } from './notification-service';
import { MediaWorkflowEvent } from '../types/events';

// Mock AWS SDK SNS client
const mockSNSClient = {
  send: vi.fn()
};

// Mock SNSClient constructor to return our mock
vi.mock('@aws-sdk/client-sns', () => ({
  SNSClient: vi.fn().mockImplementation(() => mockSNSClient),
  PublishCommand: vi.fn((input) => ({ input, constructor: { name: 'PublishCommand' } })),
  SubscribeCommand: vi.fn((input) => ({ input, constructor: { name: 'SubscribeCommand' } })),
  UnsubscribeCommand: vi.fn((input) => ({ input, constructor: { name: 'UnsubscribeCommand' } })),
  ListSubscriptionsByTopicCommand: vi.fn((input) => ({ input, constructor: { name: 'ListSubscriptionsByTopicCommand' } }))
}));

describe('NotificationService', () => {
  let notificationService: NotificationService;
  const testTopicArn = 'arn:aws:sns:us-east-1:123456789012:test-topic';

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset the mock client methods
    mockSNSClient.send.mockReset();
    notificationService = new NotificationService('us-east-1', mockSNSClient as any);
  });

  describe('publishNotification', () => {
    it('should publish notification successfully', async () => {
      const mockMessageId = 'test-message-id-123';
      mockSNSClient.send.mockResolvedValue({ MessageId: mockMessageId });

      const notification = {
        subject: 'Test Subject',
        message: 'Test message content',
        attributes: {
          'event-type': 'test',
          'priority': 'high'
        }
      };

      const messageId = await notificationService.publishNotification(testTopicArn, notification);

      expect(messageId).toBe(mockMessageId);
      expect(mockSNSClient.send).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            TopicArn: testTopicArn,
            Subject: 'Test Subject',
            Message: 'Test message content',
            MessageAttributes: {
              'event-type': {
                StringValue: 'test',
                DataType: 'String'
              },
              'priority': {
                StringValue: 'high',
                DataType: 'String'
              }
            }
          })
        })
      );
    });

    it('should publish notification without attributes', async () => {
      const mockMessageId = 'test-message-id-456';
      mockSNSClient.send.mockResolvedValue({ MessageId: mockMessageId });

      const notification = {
        subject: 'Simple Subject',
        message: 'Simple message'
      };

      const messageId = await notificationService.publishNotification(testTopicArn, notification);

      expect(messageId).toBe(mockMessageId);
      expect(mockSNSClient.send).toHaveBeenCalledTimes(1);
    });

    it('should throw error when SNS publish fails', async () => {
      mockSNSClient.send.mockRejectedValue(new Error('SNS service unavailable'));

      const notification = {
        subject: 'Failed Subject',
        message: 'This should fail'
      };

      await expect(
        notificationService.publishNotification(testTopicArn, notification)
      ).rejects.toThrow('SNS service unavailable');
    });

    it('should throw error when MessageId is not returned', async () => {
      mockSNSClient.send.mockResolvedValue({}); // No MessageId

      const notification = {
        subject: 'No MessageId',
        message: 'This should fail'
      };

      await expect(
        notificationService.publishNotification(testTopicArn, notification)
      ).rejects.toThrow('Failed to publish notification');
    });
  });

  describe('subscribe', () => {
    it('should subscribe to topic successfully', async () => {
      const mockSubscriptionArn = 'arn:aws:sns:us-east-1:123456789012:test-topic:subscription-id';
      mockSNSClient.send.mockResolvedValue({ SubscriptionArn: mockSubscriptionArn });

      const subscriptionArn = await notificationService.subscribe(
        testTopicArn,
        'email',
        'test@example.com'
      );

      expect(subscriptionArn).toBe(mockSubscriptionArn);
      expect(mockSNSClient.send).toHaveBeenCalledTimes(1);
    });

    it('should throw error when subscription fails', async () => {
      mockSNSClient.send.mockRejectedValue(new Error('Invalid email address'));

      await expect(
        notificationService.subscribe(testTopicArn, 'email', 'invalid-email')
      ).rejects.toThrow('Invalid email address');
    });

    it('should throw error when SubscriptionArn is not returned', async () => {
      mockSNSClient.send.mockResolvedValue({}); // No SubscriptionArn

      await expect(
        notificationService.subscribe(testTopicArn, 'email', 'test@example.com')
      ).rejects.toThrow('Failed to create subscription');
    });
  });

  describe('unsubscribe', () => {
    it('should unsubscribe successfully', async () => {
      const subscriptionArn = 'arn:aws:sns:us-east-1:123456789012:test-topic:subscription-id';
      mockSNSClient.send.mockResolvedValue({});

      await notificationService.unsubscribe(subscriptionArn);

      expect(mockSNSClient.send).toHaveBeenCalledTimes(1);
    });

    it('should handle unsubscribe errors', async () => {
      const subscriptionArn = 'arn:aws:sns:us-east-1:123456789012:test-topic:subscription-id';
      mockSNSClient.send.mockRejectedValue(new Error('Subscription not found'));

      await expect(
        notificationService.unsubscribe(subscriptionArn)
      ).rejects.toThrow('Subscription not found');
    });
  });

  describe('listSubscriptions', () => {
    it('should list subscriptions successfully', async () => {
      const mockSubscriptions = [
        {
          SubscriptionArn: 'arn:aws:sns:us-east-1:123456789012:test-topic:sub1',
          Protocol: 'email',
          Endpoint: 'test1@example.com',
          TopicArn: testTopicArn
        },
        {
          SubscriptionArn: 'arn:aws:sns:us-east-1:123456789012:test-topic:sub2',
          Protocol: 'sms',
          Endpoint: '+1234567890',
          TopicArn: testTopicArn
        }
      ];

      mockSNSClient.send.mockResolvedValue({ Subscriptions: mockSubscriptions });

      const subscriptions = await notificationService.listSubscriptions(testTopicArn);

      expect(subscriptions).toHaveLength(2);
      expect(subscriptions[0]).toEqual({
        subscriptionArn: 'arn:aws:sns:us-east-1:123456789012:test-topic:sub1',
        protocol: 'email',
        endpoint: 'test1@example.com',
        topicArn: testTopicArn
      });
      expect(subscriptions[1]).toEqual({
        subscriptionArn: 'arn:aws:sns:us-east-1:123456789012:test-topic:sub2',
        protocol: 'sms',
        endpoint: '+1234567890',
        topicArn: testTopicArn
      });
    });

    it('should return empty array when no subscriptions', async () => {
      mockSNSClient.send.mockResolvedValue({}); // No Subscriptions property

      const subscriptions = await notificationService.listSubscriptions(testTopicArn);

      expect(subscriptions).toEqual([]);
    });
  });

  describe('formatEventNotification', () => {
    it('should format file upload event', () => {
      const event: MediaWorkflowEvent = {
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test-image.jpg',
        fileSize: 1024000,
        contentType: 'image/jpeg',
        bucketName: 'test-bucket',
        objectKey: 'uploads/test-image.jpg',
        uploadedBy: 'user-123',
        timestamp: '2024-01-15T10:30:00Z',
        source: 'upload-service',
        correlationId: 'corr-123'
      };

      const notification = notificationService.formatEventNotification(event);

      expect(notification.subject).toBe('File Upload Complete');
      expect(notification.message).toContain('test-image.jpg');
      expect(notification.message).toContain('test-file-123');
      expect(notification.message).toContain('test-bucket/uploads/test-image.jpg');
      expect(notification.attributes).toEqual({
        eventType: 'file.uploaded',
        fileId: 'test-file-123',
        fileName: 'test-image.jpg',
        contentType: 'image/jpeg'
      });
    });

    it('should format file classification event', () => {
      const event: MediaWorkflowEvent = {
        eventType: 'file.classified',
        fileId: 'test-file-456',
        fileName: 'document.pdf',
        mediaType: 'document',
        classification: {
          confidence: 0.95,
          tags: ['document', 'text'],
          technicalMetadata: { pages: 5 }
        },
        timestamp: '2024-01-15T10:35:00Z',
        source: 'classification-service',
        correlationId: 'corr-456'
      };

      const notification = notificationService.formatEventNotification(event);

      expect(notification.subject).toBe('File Classification Complete');
      expect(notification.message).toContain('document.pdf');
      expect(notification.message).toContain('document');
      expect(notification.message).toContain('95%');
      expect(notification.attributes).toEqual({
        eventType: 'file.classified',
        fileId: 'test-file-456',
        fileName: 'document.pdf',
        mediaType: 'document',
        confidence: '0.95'
      });
    });

    it('should format workflow error event', () => {
      const event: MediaWorkflowEvent = {
        eventType: 'error.processing',
        fileId: 'test-file-789',
        errorCode: 'PROCESSING_FAILED',
        errorMessage: 'Image processing failed due to invalid format',
        retryable: true,
        retryCount: 2,
        maxRetries: 3,
        timestamp: '2024-01-15T10:40:00Z',
        source: 'processing-service',
        correlationId: 'corr-789'
      };

      const notification = notificationService.formatEventNotification(event);

      expect(notification.subject).toBe('Error: PROCESSING');
      expect(notification.message).toContain('test-file-789');
      expect(notification.message).toContain('Image processing failed');
      expect(notification.message).toContain('Retry 2/3');
      expect(notification.attributes).toEqual({
        eventType: 'error.processing',
        fileId: 'test-file-789',
        errorCode: 'PROCESSING_FAILED',
        retryable: 'true',
        retryCount: '2'
      });
    });

    it('should format default event for unknown event types', () => {
      const event = {
        eventType: 'unknown.event',
        fileId: 'test-file-999',
        timestamp: '2024-01-15T10:45:00Z',
        source: 'unknown-service'
      } as MediaWorkflowEvent;

      const notification = notificationService.formatEventNotification(event);

      expect(notification.subject).toBe('Media Workflow Event');
      expect(notification.message).toContain('unknown.event');
      expect(notification.message).toContain('test-file-999');
      expect(notification.attributes).toEqual({
        eventType: 'unknown.event',
        fileId: 'test-file-999'
      });
    });
  });
});

describe('NotificationFormatter', () => {
  describe('formatForEmail', () => {
    it('should format notification for email with HTML', () => {
      const event: MediaWorkflowEvent = {
        eventType: 'file.uploaded',
        fileId: 'email-test-123',
        fileName: 'email-test.jpg',
        fileSize: 2048000,
        contentType: 'image/jpeg',
        bucketName: 'email-bucket',
        objectKey: 'uploads/email-test.jpg',
        uploadedBy: 'email-user',
        timestamp: '2024-01-15T11:00:00Z',
        source: 'email-service'
      };

      const notification = NotificationFormatter.formatForEmail(event);

      expect(notification.subject).toBe('File Upload Complete');
      expect(notification.message).toContain('<h2>File Upload Complete</h2>');
      expect(notification.message).toContain('<li><strong>Event Type:</strong> file.uploaded</li>');
      expect(notification.message).toContain('<li><strong>File ID:</strong> email-test-123</li>');
      expect(notification.message).toContain('<li><strong>Source:</strong> email-service</li>');
    });
  });

  describe('formatForSMS', () => {
    it('should format notification for SMS with truncation', () => {
      const event: MediaWorkflowEvent = {
        eventType: 'file.uploaded',
        fileId: 'sms-test-123',
        fileName: 'very-long-filename-that-should-be-truncated-in-sms-message.jpg',
        fileSize: 3072000,
        contentType: 'image/jpeg',
        bucketName: 'sms-bucket-with-very-long-name',
        objectKey: 'uploads/very-long-path/very-long-filename-that-should-be-truncated-in-sms-message.jpg',
        uploadedBy: 'sms-user',
        timestamp: '2024-01-15T11:05:00Z',
        source: 'sms-service'
      };

      const notification = NotificationFormatter.formatForSMS(event);

      expect(notification.subject).toBe('File Upload Complete');
      expect(notification.message.length).toBeLessThanOrEqual(140);
      expect(notification.message).toMatch(/\.\.\.$/); // Should end with ellipsis if truncated
    });

    it('should not truncate short SMS messages', () => {
      const event: MediaWorkflowEvent = {
        eventType: 'file.uploaded',
        fileId: 'short-123',
        fileName: 'short.jpg',
        fileSize: 1024,
        contentType: 'image/jpeg',
        bucketName: 'bucket',
        objectKey: 'short.jpg',
        uploadedBy: 'user',
        timestamp: '2024-01-15T11:10:00Z',
        source: 'service'
      };

      const notification = NotificationFormatter.formatForSMS(event);

      expect(notification.message.length).toBeLessThanOrEqual(140);
      expect(notification.message).not.toMatch(/\.\.\.$/); // Should not end with ellipsis
    });
  });

  describe('formatForSlack', () => {
    it('should format notification for Slack with blocks', () => {
      const event: MediaWorkflowEvent = {
        eventType: 'workflow.failed',
        fileId: 'slack-test-123',
        workflowId: 'workflow-456',
        workflowType: 'image-processing',
        errorDetails: {
          errorCode: 'PROCESSING_TIMEOUT',
          errorMessage: 'Workflow timed out after 15 minutes'
        },
        timestamp: '2024-01-15T11:15:00Z',
        source: 'workflow-service'
      };

      const notification = NotificationFormatter.formatForSlack(event);

      expect(notification.subject).toBe('Workflow FAILED');
      
      const slackMessage = JSON.parse(notification.message);
      expect(slackMessage.blocks).toBeDefined();
      expect(slackMessage.blocks).toHaveLength(2);
      
      // Check main content block
      expect(slackMessage.blocks[0].type).toBe('section');
      expect(slackMessage.blocks[0].text.text).toContain('*Workflow FAILED*');
      
      // Check context block
      expect(slackMessage.blocks[1].type).toBe('context');
      expect(slackMessage.blocks[1].elements[0].text).toContain('Event: workflow.failed');
      expect(slackMessage.blocks[1].elements[0].text).toContain('File: slack-test-123');
    });
  });
});