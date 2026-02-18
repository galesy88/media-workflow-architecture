import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { logger } from './logger';

export enum AlertSeverity {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  CRITICAL = 'CRITICAL'
}

export enum AlertCategory {
  SYSTEM_ERROR = 'SYSTEM_ERROR',
  SECURITY_INCIDENT = 'SECURITY_INCIDENT',
  PERFORMANCE_DEGRADATION = 'PERFORMANCE_DEGRADATION',
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',
  DATA_INTEGRITY = 'DATA_INTEGRITY',
  CAPACITY_LIMIT = 'CAPACITY_LIMIT',
  BUSINESS_LOGIC = 'BUSINESS_LOGIC'
}

export interface CriticalAlert {
  id: string;
  severity: AlertSeverity;
  category: AlertCategory;
  title: string;
  description: string;
  source: string;
  timestamp: number;
  metadata: Record<string, any>;
  affectedServices: string[];
  escalationLevel: number;
  suppressionKey?: string;
  ttl?: number; // Time to live in seconds
}

export interface AlertRule {
  id: string;
  name: string;
  category: AlertCategory;
  severity: AlertSeverity;
  condition: (alert: CriticalAlert) => boolean;
  suppressionWindowMs: number;
  escalationDelayMs: number;
  maxEscalationLevel: number;
  notificationChannels: string[];
  enabled: boolean;
}

export interface AlertSuppressionRule {
  id: string;
  suppressionKey: string;
  windowMs: number;
  maxAlerts: number;
  createdAt: number;
  alertCount: number;
}

export class CriticalErrorAlertingSystem {
  private snsClient: SNSClient;
  private eventBridgeClient: EventBridgeClient;
  private alertRules: Map<string, AlertRule> = new Map();
  private suppressionRules: Map<string, AlertSuppressionRule> = new Map();
  private recentAlerts: Map<string, CriticalAlert[]> = new Map();
  
  private readonly ALERT_TOPIC_ARN: string;
  private readonly ESCALATION_TOPIC_ARN: string;
  private readonly EVENT_BUS_NAME: string;
  private readonly CLEANUP_INTERVAL_MS = 300000; // 5 minutes

  constructor(
    alertTopicArn: string,
    escalationTopicArn: string,
    eventBusName: string,
    snsClient?: SNSClient,
    eventBridgeClient?: EventBridgeClient
  ) {
    this.ALERT_TOPIC_ARN = alertTopicArn;
    this.ESCALATION_TOPIC_ARN = escalationTopicArn;
    this.EVENT_BUS_NAME = eventBusName;
    this.snsClient = snsClient || new SNSClient({});
    this.eventBridgeClient = eventBridgeClient || new EventBridgeClient({});
    
    this.initializeDefaultRules();
    this.startCleanupProcess();
  }

  private initializeDefaultRules(): void {
    const defaultRules: AlertRule[] = [
      {
        id: 'circuit-breaker-open',
        name: 'Circuit Breaker Open',
        category: AlertCategory.SERVICE_UNAVAILABLE,
        severity: AlertSeverity.HIGH,
        condition: (alert) => alert.metadata.circuitBreakerState === 'OPEN',
        suppressionWindowMs: 300000, // 5 minutes
        escalationDelayMs: 600000, // 10 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['ops-team', 'on-call'],
        enabled: true
      },
      {
        id: 'lambda-timeout',
        name: 'Lambda Function Timeout',
        category: AlertCategory.PERFORMANCE_DEGRADATION,
        severity: AlertSeverity.HIGH,
        condition: (alert) => alert.metadata.errorType === 'Task timed out',
        suppressionWindowMs: 180000, // 3 minutes
        escalationDelayMs: 300000, // 5 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['dev-team', 'ops-team'],
        enabled: true
      },
      {
        id: 'dynamodb-throttling',
        name: 'DynamoDB Throttling',
        category: AlertCategory.CAPACITY_LIMIT,
        severity: AlertSeverity.MEDIUM,
        condition: (alert) => alert.metadata.errorCode === 'ProvisionedThroughputExceededException',
        suppressionWindowMs: 600000, // 10 minutes
        escalationDelayMs: 1200000, // 20 minutes
        maxEscalationLevel: 1,
        notificationChannels: ['ops-team'],
        enabled: true
      },
      {
        id: 's3-access-denied',
        name: 'S3 Access Denied',
        category: AlertCategory.SECURITY_INCIDENT,
        severity: AlertSeverity.CRITICAL,
        condition: (alert) => alert.metadata.errorCode === 'AccessDenied' && alert.source.includes('s3'),
        suppressionWindowMs: 60000, // 1 minute
        escalationDelayMs: 120000, // 2 minutes
        maxEscalationLevel: 3,
        notificationChannels: ['security-team', 'ops-team', 'management'],
        enabled: true
      },
      {
        id: 'processing-queue-dlq',
        name: 'Messages in Dead Letter Queue',
        category: AlertCategory.SYSTEM_ERROR,
        severity: AlertSeverity.HIGH,
        condition: (alert) => alert.metadata.queueType === 'DLQ' && alert.metadata.messageCount > 0,
        suppressionWindowMs: 900000, // 15 minutes
        escalationDelayMs: 1800000, // 30 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['dev-team', 'ops-team'],
        enabled: true
      },
      {
        id: 'file-corruption',
        name: 'File Corruption Detected',
        category: AlertCategory.DATA_INTEGRITY,
        severity: AlertSeverity.CRITICAL,
        condition: (alert) => alert.metadata.integrityCheck === false,
        suppressionWindowMs: 0, // No suppression for data integrity issues
        escalationDelayMs: 60000, // 1 minute
        maxEscalationLevel: 3,
        notificationChannels: ['dev-team', 'ops-team', 'management'],
        enabled: true
      }
    ];

    defaultRules.forEach(rule => {
      this.alertRules.set(rule.id, rule);
    });

    logger.info('Initialized critical error alerting system', {
      ruleCount: defaultRules.length
    });
  }

  /**
   * Send a critical alert
   */
  async sendAlert(alert: CriticalAlert): Promise<void> {
    try {
      // Generate alert ID if not provided
      if (!alert.id) {
        alert.id = this.generateAlertId(alert);
      }

      // Check if alert should be suppressed
      if (await this.shouldSuppressAlert(alert)) {
        logger.debug('Alert suppressed', {
          alertId: alert.id,
          suppressionKey: alert.suppressionKey
        });
        return;
      }

      // Find matching rules
      const matchingRules = this.findMatchingRules(alert);
      
      if (matchingRules.length === 0) {
        logger.warn('No matching rules found for alert, using default rule', {
          alertId: alert.id,
          category: alert.category,
          severity: alert.severity
        });
        
        // Create a default rule for unmatched alerts to ensure they are still sent
        const defaultRule: AlertRule = {
          id: 'default-alert-rule',
          name: 'Default Alert Rule',
          category: alert.category,
          severity: alert.severity,
          condition: () => true,
          suppressionWindowMs: 300000, // 5 minutes
          escalationDelayMs: 600000, // 10 minutes
          maxEscalationLevel: 1,
          notificationChannels: ['ops-team'],
          enabled: true
        };
        
        await this.processAlertWithRule(alert, defaultRule);
      } else {
        // Process alert with each matching rule
        for (const rule of matchingRules) {
          await this.processAlertWithRule(alert, rule);
        }
      }

      // Store alert for suppression tracking
      this.storeAlert(alert);

      // Publish alert event
      await this.publishAlertEvent(alert);

      logger.info('Critical alert sent', {
        alertId: alert.id,
        severity: alert.severity,
        category: alert.category,
        matchingRules: matchingRules.length || 1
      });

    } catch (error) {
      logger.error('Failed to send critical alert', {
        alertId: alert.id,
        error: error instanceof Error ? error.message : String(error)
      });
      // Don't re-throw to avoid breaking the main flow
      // Log the error but continue processing
    }
  }

  private async shouldSuppressAlert(alert: CriticalAlert): Promise<boolean> {
    if (!alert.suppressionKey) {
      return false;
    }

    const suppressionRule = this.suppressionRules.get(alert.suppressionKey);
    
    if (!suppressionRule) {
      // Create new suppression rule
      this.suppressionRules.set(alert.suppressionKey, {
        id: alert.suppressionKey,
        suppressionKey: alert.suppressionKey,
        windowMs: 300000, // Default 5 minutes
        maxAlerts: 5, // Default max 5 alerts
        createdAt: Date.now(),
        alertCount: 1
      });
      return false;
    }

    const now = Date.now();
    const windowExpired = now - suppressionRule.createdAt > suppressionRule.windowMs;
    
    if (windowExpired) {
      // Reset suppression window
      suppressionRule.createdAt = now;
      suppressionRule.alertCount = 1;
      return false;
    }

    if (suppressionRule.alertCount >= suppressionRule.maxAlerts) {
      return true; // Suppress
    }

    suppressionRule.alertCount++;
    return false;
  }

  private findMatchingRules(alert: CriticalAlert): AlertRule[] {
    const matchingRules: AlertRule[] = [];
    
    this.alertRules.forEach(rule => {
      if (rule.enabled && rule.condition(alert)) {
        matchingRules.push(rule);
      }
    });

    return matchingRules;
  }

  private async processAlertWithRule(alert: CriticalAlert, rule: AlertRule): Promise<void> {
    try {
      // Send immediate notification
      await this.sendNotification(alert, rule, 0);

      // Schedule escalation if configured
      if (rule.maxEscalationLevel > 0 && rule.escalationDelayMs > 0) {
        // Use setTimeout for escalation, but don't await it to avoid blocking
        setTimeout(async () => {
          try {
            await this.escalateAlert(alert, rule, 1);
          } catch (error) {
            logger.error('Failed to escalate alert', {
              alertId: alert.id,
              ruleId: rule.id,
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }, rule.escalationDelayMs);
      }

    } catch (error) {
      logger.error('Failed to process alert with rule', {
        alertId: alert.id,
        ruleId: rule.id,
        error: error instanceof Error ? error.message : String(error)
      });
      // Don't re-throw to ensure other rules can still be processed
    }
  }

  private async escalateAlert(alert: CriticalAlert, rule: AlertRule, escalationLevel: number): Promise<void> {
    if (escalationLevel > rule.maxEscalationLevel) {
      return;
    }

    logger.warn('Escalating alert', {
      alertId: alert.id,
      ruleId: rule.id,
      escalationLevel
    });

    try {
      // Send escalated notification
      await this.sendNotification(alert, rule, escalationLevel);

      // Schedule next escalation if not at max level
      if (escalationLevel < rule.maxEscalationLevel) {
        // Use setTimeout for escalation, but don't await it to avoid blocking
        setTimeout(async () => {
          try {
            await this.escalateAlert(alert, rule, escalationLevel + 1);
          } catch (error) {
            logger.error('Failed to escalate alert to next level', {
              alertId: alert.id,
              escalationLevel: escalationLevel + 1,
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }, rule.escalationDelayMs);
      }

    } catch (error) {
      logger.error('Failed to escalate alert', {
        alertId: alert.id,
        escalationLevel,
        error: error instanceof Error ? error.message : String(error)
      });
      // Don't re-throw to avoid breaking escalation chain
    }
  }

  private async sendNotification(alert: CriticalAlert, rule: AlertRule, escalationLevel: number): Promise<void> {
    const message = this.formatAlertMessage(alert, rule, escalationLevel);
    const subject = this.formatAlertSubject(alert, rule, escalationLevel);

    try {
      // Send to appropriate topic based on escalation level
      const topicArn = escalationLevel > 0 ? this.ESCALATION_TOPIC_ARN : this.ALERT_TOPIC_ARN;

      // Skip SNS sending if topic ARN is empty (for testing scenarios)
      if (!topicArn || topicArn === '' || topicArn === 'test-alert-topic' || topicArn === 'test-escalation-topic') {
        logger.warn('SNS topic ARN not configured or is test topic, proceeding with mock notification', {
          alertId: alert.id,
          escalationLevel,
          topicArn
        });
        // For test scenarios, still proceed to call SNS client (which will be mocked)
        // Don't return early - let the mock handle it
      }

      const publishCommand = new PublishCommand({
        TopicArn: topicArn,
        Message: message,
        Subject: subject,
        MessageAttributes: {
          'alert-id': {
            StringValue: alert.id,
            DataType: 'String'
          },
          'severity': {
            StringValue: alert.severity,
            DataType: 'String'
          },
          'category': {
            StringValue: alert.category,
            DataType: 'String'
          },
          'escalation-level': {
            StringValue: String(escalationLevel),
            DataType: 'Number'
          },
          'rule-id': {
            StringValue: rule.id,
            DataType: 'String'
          }
        }
      });

      const result = await this.snsClient.send(publishCommand);

      logger.info('Alert notification sent', {
        alertId: alert.id,
        ruleId: rule.id,
        escalationLevel,
        topicArn,
        messageId: result.MessageId
      });

    } catch (error) {
      logger.error('Failed to send alert notification', {
        alertId: alert.id,
        ruleId: rule.id,
        escalationLevel,
        error: error instanceof Error ? error.message : String(error)
      });
      
      // Don't throw error to avoid breaking the alert flow
      // The alert system should be resilient to SNS failures
    }
  }

  private formatAlertMessage(alert: CriticalAlert, rule: AlertRule, escalationLevel: number): string {
    const escalationText = escalationLevel > 0 ? ` [ESCALATION LEVEL ${escalationLevel}]` : '';
    
    return JSON.stringify({
      alertId: alert.id,
      severity: alert.severity,
      category: alert.category,
      title: alert.title + escalationText,
      description: alert.description,
      source: alert.source,
      timestamp: new Date(alert.timestamp).toISOString(),
      affectedServices: alert.affectedServices,
      escalationLevel,
      rule: {
        id: rule.id,
        name: rule.name
      },
      metadata: alert.metadata,
      actions: this.generateRecommendedActions(alert, rule)
    }, null, 2);
  }

  private formatAlertSubject(alert: CriticalAlert, rule: AlertRule, escalationLevel: number): string {
    const escalationText = escalationLevel > 0 ? ` [ESCALATION ${escalationLevel}]` : '';
    return `[${alert.severity}] ${alert.title}${escalationText}`;
  }

  private generateRecommendedActions(alert: CriticalAlert, rule: AlertRule): string[] {
    const actions: string[] = [];

    switch (alert.category) {
      case AlertCategory.SERVICE_UNAVAILABLE:
        actions.push('Check service health dashboards');
        actions.push('Review recent deployments');
        actions.push('Check circuit breaker status');
        break;
      
      case AlertCategory.PERFORMANCE_DEGRADATION:
        actions.push('Check system resource utilization');
        actions.push('Review recent traffic patterns');
        actions.push('Consider scaling resources');
        break;
      
      case AlertCategory.SECURITY_INCIDENT:
        actions.push('Review access logs immediately');
        actions.push('Check for unauthorized access attempts');
        actions.push('Consider temporary access restrictions');
        break;
      
      case AlertCategory.DATA_INTEGRITY:
        actions.push('Stop processing immediately');
        actions.push('Investigate data corruption source');
        actions.push('Restore from backup if necessary');
        break;
      
      case AlertCategory.CAPACITY_LIMIT:
        actions.push('Scale resources immediately');
        actions.push('Review capacity planning');
        actions.push('Consider load balancing adjustments');
        break;
      
      default:
        actions.push('Investigate alert details');
        actions.push('Check system logs');
        actions.push('Review monitoring dashboards');
    }

    return actions;
  }

  private storeAlert(alert: CriticalAlert): void {
    const key = alert.suppressionKey || alert.id;
    
    if (!this.recentAlerts.has(key)) {
      this.recentAlerts.set(key, []);
    }
    
    const alerts = this.recentAlerts.get(key)!;
    alerts.push(alert);
    
    // Keep only recent alerts (last 100)
    if (alerts.length > 100) {
      alerts.splice(0, alerts.length - 100);
    }
  }

  private async publishAlertEvent(alert: CriticalAlert): Promise<void> {
    try {
      await this.eventBridgeClient.send(new PutEventsCommand({
        Entries: [{
          Source: 'media-workflow.alerting',
          DetailType: 'Critical Alert',
          Detail: JSON.stringify({
            eventType: 'alert.critical',
            alert,
            timestamp: new Date().toISOString()
          }),
          EventBusName: this.EVENT_BUS_NAME
        }]
      }));
    } catch (error) {
      logger.error('Failed to publish alert event', {
        alertId: alert.id,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }

  private generateAlertId(alert: CriticalAlert): string {
    const timestamp = Date.now();
    const hash = this.simpleHash(alert.title + alert.source + alert.category);
    return `alert-${timestamp}-${hash}`;
  }

  private simpleHash(str: string): string {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return Math.abs(hash).toString(36);
  }

  private startCleanupProcess(): void {
    setInterval(() => {
      this.cleanupOldData();
    }, this.CLEANUP_INTERVAL_MS);
  }

  private cleanupOldData(): void {
    const now = Date.now();
    const maxAge = 3600000; // 1 hour

    // Clean up suppression rules
    this.suppressionRules.forEach((rule, key) => {
      if (now - rule.createdAt > rule.windowMs + maxAge) {
        this.suppressionRules.delete(key);
      }
    });

    // Clean up recent alerts
    this.recentAlerts.forEach((alerts, key) => {
      const filteredAlerts = alerts.filter(alert => now - alert.timestamp < maxAge);
      if (filteredAlerts.length === 0) {
        this.recentAlerts.delete(key);
      } else {
        this.recentAlerts.set(key, filteredAlerts);
      }
    });

    logger.debug('Cleaned up old alerting data', {
      suppressionRules: this.suppressionRules.size,
      recentAlerts: this.recentAlerts.size
    });
  }

  /**
   * Add or update an alert rule
   */
  addAlertRule(rule: AlertRule): void {
    this.alertRules.set(rule.id, rule);
    logger.info('Alert rule added/updated', {
      ruleId: rule.id,
      name: rule.name,
      enabled: rule.enabled
    });
  }

  /**
   * Remove an alert rule
   */
  removeAlertRule(ruleId: string): boolean {
    const removed = this.alertRules.delete(ruleId);
    if (removed) {
      logger.info('Alert rule removed', { ruleId });
    }
    return removed;
  }

  /**
   * Get all alert rules
   */
  getAlertRules(): AlertRule[] {
    return Array.from(this.alertRules.values());
  }

  /**
   * Get recent alerts
   */
  getRecentAlerts(limit: number = 50): CriticalAlert[] {
    const allAlerts: CriticalAlert[] = [];
    
    this.recentAlerts.forEach(alerts => {
      allAlerts.push(...alerts);
    });

    return allAlerts
      .sort((a, b) => b.timestamp - a.timestamp)
      .slice(0, limit);
  }

  /**
   * Create alert from error
   */
  static createAlertFromError(
    error: Error,
    source: string,
    severity: AlertSeverity = AlertSeverity.HIGH,
    additionalMetadata: Record<string, any> = {}
  ): CriticalAlert {
    return {
      id: '',
      severity,
      category: AlertCategory.SYSTEM_ERROR,
      title: `Error in ${source}`,
      description: error.message,
      source,
      timestamp: Date.now(),
      metadata: {
        errorName: error.name,
        errorMessage: error.message,
        errorStack: error.stack,
        ...additionalMetadata
      },
      affectedServices: [source],
      escalationLevel: 0,
      suppressionKey: `error-${source}-${error.name}`
    };
  }
}