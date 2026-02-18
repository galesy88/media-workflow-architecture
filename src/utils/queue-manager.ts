/**
 * Queue management utilities for the Media Workflow Architecture
 * Handles SQS queue operations, dead letter queue processing, and message handling
 */

// Mock AWS SDK types for development
interface MockSQSClient {
  send(command: any): Promise<any>;
}

// Mock implementations
class MockSQSClientImpl implements MockSQSClient {
  async send(command: any): Promise<any> {
    // Mock implementation for development
    return { 
      MessageId: 'mock-message-id',
      Messages: [],
      Attributes: {
        ApproximateNumberOfMessages: '0',
        ApproximateNumberOfMessagesNotVisible: '0',
        ApproximateNumberOfMessagesDelayed: '0',
        CreatedTimestamp: '0',
        LastModifiedTimestamp: '0',
      }
    };
  }
}

class MockSendMessageCommand {
  constructor(public params: any) {}
}

class MockReceiveMessageCommand {
  constructor(public params: any) {}
}

class MockDeleteMessageCommand {
  constructor(public params: any) {}
}

class MockGetQueueAttributesCommand {
  constructor(public params: any) {}
}

import { MediaWorkflowEvent } from '../types/events';

export interface QueueMessage {
  messageId: string;
  receiptHandle: string;
  body: string;
  attributes?: Record<string, string>;
  messageAttributes?: Record<string, any>;
}

export interface QueueMetrics {
  approximateNumberOfMessages: number;
  approximateNumberOfMessagesNotVisible: number;
  approximateNumberOfMessagesDelayed: number;
  createdTimestamp: number;
  lastModifiedTimestamp: number;
}

export class QueueManager {
  private sqsClient: MockSQSClient;

  constructor(region: string = 'us-east-1') {
    this.sqsClient = new MockSQSClientImpl();
  }

  /**
   * Send a message to an SQS queue
   */
  async sendMessage(
    queueUrl: string,
    message: MediaWorkflowEvent,
    messageGroupId?: string,
    deduplicationId?: string
  ): Promise<string> {
    const command = new MockSendMessageCommand({
      QueueUrl: queueUrl,
      MessageBody: JSON.stringify(message),
      MessageGroupId: messageGroupId,
      MessageDeduplicationId: deduplicationId,
      MessageAttributes: {
        eventType: {
          StringValue: message.eventType,
          DataType: 'String',
        },
        fileId: {
          StringValue: message.fileId,
          DataType: 'String',
        },
        timestamp: {
          StringValue: message.timestamp,
          DataType: 'String',
        },
      },
    });

    const response = await this.sqsClient.send(command);
    
    if (!response.MessageId) {
      throw new Error('Failed to send message to queue');
    }

    return response.MessageId;
  }

  /**
   * Receive messages from an SQS queue
   */
  async receiveMessages(
    queueUrl: string,
    maxMessages: number = 1,
    waitTimeSeconds: number = 20
  ): Promise<QueueMessage[]> {
    const command = new MockReceiveMessageCommand({
      QueueUrl: queueUrl,
      MaxNumberOfMessages: maxMessages,
      WaitTimeSeconds: waitTimeSeconds,
      MessageAttributeNames: ['All'],
      AttributeNames: ['All'],
    });

    const response = await this.sqsClient.send(command);
    
    if (!response.Messages) {
      return [];
    }

    return response.Messages.map((msg: any) => ({
      messageId: msg.MessageId!,
      receiptHandle: msg.ReceiptHandle!,
      body: msg.Body!,
      attributes: msg.Attributes,
      messageAttributes: msg.MessageAttributes,
    }));
  }

  /**
   * Delete a message from an SQS queue
   */
  async deleteMessage(queueUrl: string, receiptHandle: string): Promise<void> {
    const command = new MockDeleteMessageCommand({
      QueueUrl: queueUrl,
      ReceiptHandle: receiptHandle,
    });

    await this.sqsClient.send(command);
  }

  /**
   * Get queue metrics and attributes
   */
  async getQueueMetrics(queueUrl: string): Promise<QueueMetrics> {
    const command = new MockGetQueueAttributesCommand({
      QueueUrl: queueUrl,
      AttributeNames: [
        'ApproximateNumberOfMessages',
        'ApproximateNumberOfMessagesNotVisible',
        'ApproximateNumberOfMessagesDelayed',
        'CreatedTimestamp',
        'LastModifiedTimestamp',
      ],
    });

    const response = await this.sqsClient.send(command);
    
    if (!response.Attributes) {
      throw new Error('Failed to get queue attributes');
    }

    return {
      approximateNumberOfMessages: parseInt(response.Attributes.ApproximateNumberOfMessages || '0'),
      approximateNumberOfMessagesNotVisible: parseInt(response.Attributes.ApproximateNumberOfMessagesNotVisible || '0'),
      approximateNumberOfMessagesDelayed: parseInt(response.Attributes.ApproximateNumberOfMessagesDelayed || '0'),
      createdTimestamp: parseInt(response.Attributes.CreatedTimestamp || '0'),
      lastModifiedTimestamp: parseInt(response.Attributes.LastModifiedTimestamp || '0'),
    };
  }

  /**
   * Process messages from a queue with error handling
   */
  async processMessages<T extends MediaWorkflowEvent>(
    queueUrl: string,
    processor: (message: T) => Promise<void>,
    maxMessages: number = 10
  ): Promise<void> {
    const messages = await this.receiveMessages(queueUrl, maxMessages);

    for (const message of messages) {
      try {
        const parsedMessage = JSON.parse(message.body) as T;
        await processor(parsedMessage);
        await this.deleteMessage(queueUrl, message.receiptHandle);
      } catch (error) {
        // Log error but don't delete message - it will be retried or sent to DLQ
        throw new Error(`Failed to process message ${message.messageId}: ${error}`);
      }
    }
  }

  /**
   * Handle dead letter queue messages
   */
  async processDLQMessages(
    dlqUrl: string,
    handler: (message: QueueMessage) => Promise<boolean>
  ): Promise<void> {
    const messages = await this.receiveMessages(dlqUrl, 10, 0); // No wait time for DLQ

    for (const message of messages) {
      try {
        const shouldDelete = await handler(message);
        if (shouldDelete) {
          await this.deleteMessage(dlqUrl, message.receiptHandle);
        }
      } catch (error) {
        // Log error for DLQ processing failure
        throw new Error(`Failed to process DLQ message ${message.messageId}: ${error}`);
      }
    }
  }
}

/**
 * Queue configuration for different event types
 */
export const QueueConfig = {
  processing: {
    visibilityTimeoutSeconds: 900, // 15 minutes
    messageRetentionPeriod: 1209600, // 14 days
    maxReceiveCount: 3,
  },
  classification: {
    visibilityTimeoutSeconds: 600, // 10 minutes
    messageRetentionPeriod: 1209600, // 14 days
    maxReceiveCount: 3,
  },
  archive: {
    visibilityTimeoutSeconds: 1800, // 30 minutes
    messageRetentionPeriod: 1209600, // 14 days
    maxReceiveCount: 3,
  },
};

/**
 * Dead letter queue handler for different error types
 */
export class DLQHandler {
  constructor(private queueManager: QueueManager) {}

  /**
   * Handle processing DLQ messages
   */
  async handleProcessingDLQ(dlqUrl: string): Promise<void> {
    await this.queueManager.processDLQMessages(dlqUrl, async (message) => {
      try {
        const parsedMessage = JSON.parse(message.body);
        
        // Log the failed message for investigation
        const errorLog = {
          messageId: message.messageId,
          eventType: parsedMessage.eventType,
          fileId: parsedMessage.fileId,
          timestamp: new Date().toISOString(),
          originalMessage: parsedMessage,
          attributes: message.attributes,
        };

        // In a real implementation, this would be sent to CloudWatch or a logging service
        // For now, we'll just validate the structure
        if (errorLog.messageId && errorLog.eventType && errorLog.fileId) {
          return true; // Delete the message after logging
        }
        
        return false; // Keep the message for further investigation
      } catch (error) {
        // If we can't parse the message, log it and delete it
        return true;
      }
    });
  }

  /**
   * Handle classification DLQ messages
   */
  async handleClassificationDLQ(dlqUrl: string): Promise<void> {
    await this.queueManager.processDLQMessages(dlqUrl, async (message) => {
      try {
        const parsedMessage = JSON.parse(message.body);
        
        // For classification failures, we might want to retry with different parameters
        // or mark the file as unclassifiable
        const errorLog = {
          messageId: message.messageId,
          eventType: parsedMessage.eventType,
          fileId: parsedMessage.fileId,
          timestamp: new Date().toISOString(),
          failureReason: 'classification_failed',
          originalMessage: parsedMessage,
        };

        // Log and delete
        return true;
      } catch (error) {
        return true;
      }
    });
  }

  /**
   * Handle archive DLQ messages
   */
  async handleArchiveDLQ(dlqUrl: string): Promise<void> {
    await this.queueManager.processDLQMessages(dlqUrl, async (message) => {
      try {
        const parsedMessage = JSON.parse(message.body);
        
        // For archive failures, we might want to schedule a retry later
        const errorLog = {
          messageId: message.messageId,
          eventType: parsedMessage.eventType,
          fileId: parsedMessage.fileId,
          timestamp: new Date().toISOString(),
          failureReason: 'archive_failed',
          originalMessage: parsedMessage,
        };

        // Log and delete
        return true;
      } catch (error) {
        return true;
      }
    });
  }
}