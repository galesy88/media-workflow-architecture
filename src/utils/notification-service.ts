/**
 * Notification service for the Media Workflow Architecture
 * Handles SNS topic publishing, message formatting, and subscription management
 */

import { SNSClient, PublishCommand, SubscribeCommand, UnsubscribeCommand, ListSubscriptionsByTopicCommand } from '@aws-sdk/client-sns';
import { MediaWorkflowEvent, BaseMediaWorkflowEvent } from '../types/events';

export interface NotificationMessage {
  subject: string;
  message: string;
  attributes?: Record<string, string>;
}

export interface Subscription {
  subscriptionArn: string;
  protocol: string;
  endpoint: string;
  topicArn: string;
}

export class NotificationService {
  private snsClient: SNSClient;

  constructor(region: string = 'us-east-1', snsClient?: SNSClient) {
    this.snsClient = snsClient || new SNSClient({ region });
  }

  /**
   * Publish a notification message to an SNS topic
   */
  async publishNotification(
    topicArn: string,
    notification: NotificationMessage
  ): Promise<string> {
    const command = new PublishCommand({
      TopicArn: topicArn,
      Subject: notification.subject,
      Message: notification.message,
      MessageAttributes: notification.attributes ? this.formatMessageAttributes(notification.attributes) : undefined,
    });

    const response = await this.snsClient.send(command);
    
    if (!response.MessageId) {
      throw new Error('Failed to publish notification');
    }

    return response.MessageId;
  }

  /**
   * Subscribe to an SNS topic
   */
  async subscribe(
    topicArn: string,
    protocol: 'email' | 'sms' | 'sqs' | 'lambda' | 'http' | 'https',
    endpoint: string
  ): Promise<string> {
    const command = new SubscribeCommand({
      TopicArn: topicArn,
      Protocol: protocol,
      Endpoint: endpoint,
    });

    const response = await this.snsClient.send(command);
    
    if (!response.SubscriptionArn) {
      throw new Error('Failed to create subscription');
    }

    return response.SubscriptionArn;
  }

  /**
   * Unsubscribe from an SNS topic
   */
  async unsubscribe(subscriptionArn: string): Promise<void> {
    const command = new UnsubscribeCommand({
      SubscriptionArn: subscriptionArn,
    });

    await this.snsClient.send(command);
  }

  /**
   * List all subscriptions for a topic
   */
  async listSubscriptions(topicArn: string): Promise<Subscription[]> {
    const command = new ListSubscriptionsByTopicCommand({
      TopicArn: topicArn,
    });

    const response = await this.snsClient.send(command);
    
    if (!response.Subscriptions) {
      return [];
    }

    return response.Subscriptions.map((sub: any) => ({
      subscriptionArn: sub.SubscriptionArn!,
      protocol: sub.Protocol!,
      endpoint: sub.Endpoint!,
      topicArn: sub.TopicArn!,
    }));
  }

  /**
   * Format message attributes for SNS
   */
  private formatMessageAttributes(attributes: Record<string, string>) {
    const formatted: Record<string, any> = {};
    
    for (const [key, value] of Object.entries(attributes)) {
      formatted[key] = {
        StringValue: value,
        DataType: 'String',
      };
    }
    
    return formatted;
  }

  /**
   * Format a media workflow event as a notification message
   */
  formatEventNotification(event: MediaWorkflowEvent): NotificationMessage {
    switch (event.eventType) {
      case 'file.uploaded':
        return {
          subject: 'File Upload Complete',
          message: `File "${event.fileName}" (${event.fileId}) has been successfully uploaded to ${event.bucketName}/${event.objectKey}`,
          attributes: {
            eventType: event.eventType,
            fileId: event.fileId,
            fileName: event.fileName,
            contentType: event.contentType,
          },
        };

      case 'file.classified':
        return {
          subject: 'File Classification Complete',
          message: `File "${event.fileName}" (${event.fileId}) has been classified as ${event.mediaType} with ${Math.round(event.classification.confidence * 100)}% confidence`,
          attributes: {
            eventType: event.eventType,
            fileId: event.fileId,
            fileName: event.fileName,
            mediaType: event.mediaType,
            confidence: event.classification.confidence.toString(),
          },
        };

      case 'file.processed':
        return {
          subject: 'File Processing Complete',
          message: `File "${event.fileName}" (${event.fileId}) has been processed using ${event.processingType}. Output available at ${event.outputLocation}`,
          attributes: {
            eventType: event.eventType,
            fileId: event.fileId,
            fileName: event.fileName,
            processingType: event.processingType,
            processingTime: event.processingTime.toString(),
          },
        };

      case 'file.archive':
        return {
          subject: 'File Archive Scheduled',
          message: `File "${event.fileName}" (${event.fileId}) has been scheduled for archival from ${event.fromStorageClass} to ${event.toStorageClass}`,
          attributes: {
            eventType: event.eventType,
            fileId: event.fileId,
            fileName: event.fileName,
            fromStorageClass: event.fromStorageClass,
            toStorageClass: event.toStorageClass,
            reason: event.reason,
          },
        };

      case 'workflow.started':
      case 'workflow.completed':
      case 'workflow.failed':
        return {
          subject: `Workflow ${event.eventType.split('.')[1].toUpperCase()}`,
          message: `Workflow ${event.workflowId} for file ${event.fileId} has ${event.eventType.split('.')[1]}${event.errorDetails ? `: ${event.errorDetails.errorMessage}` : ''}`,
          attributes: {
            eventType: event.eventType,
            fileId: event.fileId,
            workflowId: event.workflowId,
            workflowType: event.workflowType,
          },
        };

      case 'error.processing':
      case 'error.classification':
      case 'error.upload':
      case 'error.archive':
        return {
          subject: `Error: ${event.eventType.split('.')[1].toUpperCase()}`,
          message: `Error occurred during ${event.eventType.split('.')[1]} for file ${event.fileId}: ${event.errorMessage}${event.retryable ? ` (Retry ${event.retryCount}/${event.maxRetries})` : ' (Not retryable)'}`,
          attributes: {
            eventType: event.eventType,
            fileId: event.fileId,
            errorCode: event.errorCode,
            retryable: event.retryable.toString(),
            retryCount: event.retryCount.toString(),
          },
        };

      default:
        const defaultEvent = event as BaseMediaWorkflowEvent;
        return {
          subject: 'Media Workflow Event',
          message: `Event ${defaultEvent.eventType} occurred for file ${defaultEvent.fileId}`,
          attributes: {
            eventType: defaultEvent.eventType,
            fileId: defaultEvent.fileId,
          },
        };
    }
  }
}

/**
 * Notification topic configuration
 */
export const NotificationTopics = {
  general: 'MediaWorkflow-Notifications',
  errors: 'MediaWorkflow-ErrorNotifications',
  workflows: 'MediaWorkflow-WorkflowNotifications',
  archive: 'MediaWorkflow-ArchiveNotifications',
};

/**
 * Notification formatter for different channels
 */
export class NotificationFormatter {
  /**
   * Format notification for email
   */
  static formatForEmail(event: MediaWorkflowEvent): NotificationMessage {
    const baseNotification = new NotificationService().formatEventNotification(event);
    
    // Add HTML formatting for email
    const htmlMessage = `
      <h2>${baseNotification.subject}</h2>
      <p>${baseNotification.message}</p>
      <h3>Event Details:</h3>
      <ul>
        <li><strong>Event Type:</strong> ${event.eventType}</li>
        <li><strong>File ID:</strong> ${event.fileId}</li>
        <li><strong>Timestamp:</strong> ${event.timestamp}</li>
        <li><strong>Source:</strong> ${event.source}</li>
      </ul>
    `;

    return {
      ...baseNotification,
      message: htmlMessage,
    };
  }

  /**
   * Format notification for SMS
   */
  static formatForSMS(event: MediaWorkflowEvent): NotificationMessage {
    const baseNotification = new NotificationService().formatEventNotification(event);
    
    // Truncate message for SMS (160 character limit)
    const shortMessage = baseNotification.message.length > 140 
      ? baseNotification.message.substring(0, 137) + '...'
      : baseNotification.message;

    return {
      ...baseNotification,
      message: shortMessage,
    };
  }

  /**
   * Format notification for Slack
   */
  static formatForSlack(event: MediaWorkflowEvent): NotificationMessage {
    const baseNotification = new NotificationService().formatEventNotification(event);
    
    // Format as Slack message with blocks
    const slackMessage = {
      blocks: [
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `*${baseNotification.subject}*\n${baseNotification.message}`,
          },
        },
        {
          type: 'context',
          elements: [
            {
              type: 'mrkdwn',
              text: `Event: ${event.eventType} | File: ${event.fileId} | Time: ${event.timestamp}`,
            },
          ],
        },
      ],
    };

    return {
      ...baseNotification,
      message: JSON.stringify(slackMessage),
    };
  }
}