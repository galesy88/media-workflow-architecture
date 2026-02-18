import { AlertRule, AlertCategory, AlertSeverity } from './critical-error-alerting';

export interface AlertingConfiguration {
  rules: AlertRule[];
  escalationPolicies: EscalationPolicy[];
  notificationChannels: NotificationChannel[];
  suppressionRules: SuppressionRule[];
}

export interface EscalationPolicy {
  id: string;
  name: string;
  levels: EscalationLevel[];
  maxEscalationLevel: number;
}

export interface EscalationLevel {
  level: number;
  delayMs: number;
  channels: string[];
  conditions?: EscalationCondition[];
}

export interface EscalationCondition {
  type: 'time_based' | 'severity_based' | 'frequency_based';
  parameters: Record<string, any>;
}

export interface NotificationChannel {
  id: string;
  name: string;
  type: 'sns' | 'email' | 'slack' | 'pagerduty' | 'webhook';
  configuration: Record<string, any>;
  enabled: boolean;
}

export interface SuppressionRule {
  id: string;
  name: string;
  pattern: string;
  windowMs: number;
  maxAlerts: number;
  enabled: boolean;
}

export class AlertingConfigurationManager {
  private static instance: AlertingConfigurationManager;
  private configuration: AlertingConfiguration;

  private constructor() {
    this.configuration = this.getDefaultConfiguration();
  }

  public static getInstance(): AlertingConfigurationManager {
    if (!AlertingConfigurationManager.instance) {
      AlertingConfigurationManager.instance = new AlertingConfigurationManager();
    }
    return AlertingConfigurationManager.instance;
  }

  private getDefaultConfiguration(): AlertingConfiguration {
    return {
      rules: this.getDefaultAlertRules(),
      escalationPolicies: this.getDefaultEscalationPolicies(),
      notificationChannels: this.getDefaultNotificationChannels(),
      suppressionRules: this.getDefaultSuppressionRules()
    };
  }

  private getDefaultAlertRules(): AlertRule[] {
    return [
      {
        id: 'lambda-timeout',
        name: 'Lambda Function Timeout',
        category: AlertCategory.PERFORMANCE_DEGRADATION,
        severity: AlertSeverity.HIGH,
        condition: (alert) => alert.metadata.errorType === 'Task timed out',
        suppressionWindowMs: 300000, // 5 minutes
        escalationDelayMs: 600000, // 10 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['ops-team', 'dev-team'],
        enabled: true
      },
      {
        id: 'circuit-breaker-open',
        name: 'Circuit Breaker Open',
        category: AlertCategory.SERVICE_UNAVAILABLE,
        severity: AlertSeverity.HIGH,
        condition: (alert) => alert.metadata.circuitBreakerState === 'OPEN',
        suppressionWindowMs: 300000, // 5 minutes
        escalationDelayMs: 300000, // 5 minutes
        maxEscalationLevel: 3,
        notificationChannels: ['ops-team', 'on-call'],
        enabled: true
      },
      {
        id: 'data-integrity-failure',
        name: 'Data Integrity Failure',
        category: AlertCategory.DATA_INTEGRITY,
        severity: AlertSeverity.CRITICAL,
        condition: (alert) => alert.metadata.integrityCheck === false,
        suppressionWindowMs: 0, // No suppression for data integrity
        escalationDelayMs: 60000, // 1 minute
        maxEscalationLevel: 3,
        notificationChannels: ['dev-team', 'ops-team', 'management'],
        enabled: true
      },
      {
        id: 'security-incident',
        name: 'Security Incident',
        category: AlertCategory.SECURITY_INCIDENT,
        severity: AlertSeverity.CRITICAL,
        condition: (alert) => alert.category === AlertCategory.SECURITY_INCIDENT,
        suppressionWindowMs: 60000, // 1 minute
        escalationDelayMs: 120000, // 2 minutes
        maxEscalationLevel: 3,
        notificationChannels: ['security-team', 'ops-team', 'management'],
        enabled: true
      },
      {
        id: 'capacity-limit-exceeded',
        name: 'Capacity Limit Exceeded',
        category: AlertCategory.CAPACITY_LIMIT,
        severity: AlertSeverity.MEDIUM,
        condition: (alert) => alert.category === AlertCategory.CAPACITY_LIMIT,
        suppressionWindowMs: 600000, // 10 minutes
        escalationDelayMs: 1200000, // 20 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['ops-team'],
        enabled: true
      },
      {
        id: 'high-error-rate',
        name: 'High Error Rate',
        category: AlertCategory.SYSTEM_ERROR,
        severity: AlertSeverity.HIGH,
        condition: (alert) => alert.metadata.errorRate && alert.metadata.errorRate > 0.1,
        suppressionWindowMs: 300000, // 5 minutes
        escalationDelayMs: 600000, // 10 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['dev-team', 'ops-team'],
        enabled: true
      },
      {
        id: 'dlq-messages',
        name: 'Dead Letter Queue Messages',
        category: AlertCategory.SYSTEM_ERROR,
        severity: AlertSeverity.HIGH,
        condition: (alert) => alert.metadata.queueType === 'DLQ',
        suppressionWindowMs: 900000, // 15 minutes
        escalationDelayMs: 1800000, // 30 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['dev-team', 'ops-team'],
        enabled: true
      },
      {
        id: 'performance-degradation',
        name: 'Performance Degradation',
        category: AlertCategory.PERFORMANCE_DEGRADATION,
        severity: AlertSeverity.MEDIUM,
        condition: (alert) => alert.category === AlertCategory.PERFORMANCE_DEGRADATION,
        suppressionWindowMs: 600000, // 10 minutes
        escalationDelayMs: 1200000, // 20 minutes
        maxEscalationLevel: 2,
        notificationChannels: ['ops-team'],
        enabled: true
      }
    ];
  }

  private getDefaultEscalationPolicies(): EscalationPolicy[] {
    return [
      {
        id: 'standard-escalation',
        name: 'Standard Escalation Policy',
        maxEscalationLevel: 3,
        levels: [
          {
            level: 0,
            delayMs: 0,
            channels: ['ops-team']
          },
          {
            level: 1,
            delayMs: 600000, // 10 minutes
            channels: ['ops-team', 'on-call']
          },
          {
            level: 2,
            delayMs: 1200000, // 20 minutes
            channels: ['ops-team', 'on-call', 'management']
          },
          {
            level: 3,
            delayMs: 1800000, // 30 minutes
            channels: ['ops-team', 'on-call', 'management', 'executive']
          }
        ]
      },
      {
        id: 'security-escalation',
        name: 'Security Incident Escalation',
        maxEscalationLevel: 3,
        levels: [
          {
            level: 0,
            delayMs: 0,
            channels: ['security-team', 'ops-team']
          },
          {
            level: 1,
            delayMs: 120000, // 2 minutes
            channels: ['security-team', 'ops-team', 'management']
          },
          {
            level: 2,
            delayMs: 300000, // 5 minutes
            channels: ['security-team', 'ops-team', 'management', 'executive']
          },
          {
            level: 3,
            delayMs: 600000, // 10 minutes
            channels: ['security-team', 'ops-team', 'management', 'executive', 'board']
          }
        ]
      },
      {
        id: 'data-integrity-escalation',
        name: 'Data Integrity Escalation',
        maxEscalationLevel: 3,
        levels: [
          {
            level: 0,
            delayMs: 0,
            channels: ['dev-team', 'ops-team']
          },
          {
            level: 1,
            delayMs: 60000, // 1 minute
            channels: ['dev-team', 'ops-team', 'data-team']
          },
          {
            level: 2,
            delayMs: 300000, // 5 minutes
            channels: ['dev-team', 'ops-team', 'data-team', 'management']
          },
          {
            level: 3,
            delayMs: 600000, // 10 minutes
            channels: ['dev-team', 'ops-team', 'data-team', 'management', 'executive']
          }
        ]
      }
    ];
  }

  private getDefaultNotificationChannels(): NotificationChannel[] {
    return [
      {
        id: 'ops-team',
        name: 'Operations Team',
        type: 'sns',
        configuration: {
          topicArn: process.env.OPS_TEAM_TOPIC_ARN || '',
          messageFormat: 'json'
        },
        enabled: true
      },
      {
        id: 'dev-team',
        name: 'Development Team',
        type: 'sns',
        configuration: {
          topicArn: process.env.DEV_TEAM_TOPIC_ARN || '',
          messageFormat: 'json'
        },
        enabled: true
      },
      {
        id: 'security-team',
        name: 'Security Team',
        type: 'sns',
        configuration: {
          topicArn: process.env.SECURITY_TEAM_TOPIC_ARN || '',
          messageFormat: 'json'
        },
        enabled: true
      },
      {
        id: 'on-call',
        name: 'On-Call Engineer',
        type: 'sns',
        configuration: {
          topicArn: process.env.ON_CALL_TOPIC_ARN || '',
          messageFormat: 'urgent'
        },
        enabled: true
      },
      {
        id: 'management',
        name: 'Management Team',
        type: 'email',
        configuration: {
          recipients: (process.env.MANAGEMENT_EMAILS || '').split(','),
          subject: '[ALERT] Media Workflow System'
        },
        enabled: true
      },
      {
        id: 'executive',
        name: 'Executive Team',
        type: 'email',
        configuration: {
          recipients: (process.env.EXECUTIVE_EMAILS || '').split(','),
          subject: '[CRITICAL] Media Workflow System'
        },
        enabled: false // Only enabled for critical escalations
      },
      {
        id: 'slack-ops',
        name: 'Slack Operations Channel',
        type: 'webhook',
        configuration: {
          url: process.env.SLACK_WEBHOOK_URL || '',
          channel: '#operations',
          username: 'AlertBot'
        },
        enabled: Boolean(process.env.SLACK_WEBHOOK_URL)
      }
    ];
  }

  private getDefaultSuppressionRules(): SuppressionRule[] {
    return [
      {
        id: 'lambda-timeout-suppression',
        name: 'Lambda Timeout Suppression',
        pattern: 'lambda-timeout',
        windowMs: 300000, // 5 minutes
        maxAlerts: 3,
        enabled: true
      },
      {
        id: 'circuit-breaker-suppression',
        name: 'Circuit Breaker Suppression',
        pattern: 'circuit-breaker-*',
        windowMs: 600000, // 10 minutes
        maxAlerts: 2,
        enabled: true
      },
      {
        id: 'capacity-limit-suppression',
        name: 'Capacity Limit Suppression',
        pattern: 'capacity-*',
        windowMs: 900000, // 15 minutes
        maxAlerts: 5,
        enabled: true
      },
      {
        id: 'network-timeout-suppression',
        name: 'Network Timeout Suppression',
        pattern: 'network-timeout',
        windowMs: 180000, // 3 minutes
        maxAlerts: 10,
        enabled: true
      }
    ];
  }

  public getConfiguration(): AlertingConfiguration {
    return this.configuration;
  }

  public updateConfiguration(config: Partial<AlertingConfiguration>): void {
    this.configuration = {
      ...this.configuration,
      ...config
    };
  }

  public addAlertRule(rule: AlertRule): void {
    const existingIndex = this.configuration.rules.findIndex(r => r.id === rule.id);
    if (existingIndex >= 0) {
      this.configuration.rules[existingIndex] = rule;
    } else {
      this.configuration.rules.push(rule);
    }
  }

  public removeAlertRule(ruleId: string): boolean {
    const initialLength = this.configuration.rules.length;
    this.configuration.rules = this.configuration.rules.filter(r => r.id !== ruleId);
    return this.configuration.rules.length < initialLength;
  }

  public getAlertRule(ruleId: string): AlertRule | undefined {
    return this.configuration.rules.find(r => r.id === ruleId);
  }

  public getEscalationPolicy(policyId: string): EscalationPolicy | undefined {
    return this.configuration.escalationPolicies.find(p => p.id === policyId);
  }

  public getNotificationChannel(channelId: string): NotificationChannel | undefined {
    return this.configuration.notificationChannels.find(c => c.id === channelId);
  }

  public enableAlertRule(ruleId: string): boolean {
    const rule = this.getAlertRule(ruleId);
    if (rule) {
      rule.enabled = true;
      return true;
    }
    return false;
  }

  public disableAlertRule(ruleId: string): boolean {
    const rule = this.getAlertRule(ruleId);
    if (rule) {
      rule.enabled = false;
      return true;
    }
    return false;
  }

  public enableNotificationChannel(channelId: string): boolean {
    const channel = this.getNotificationChannel(channelId);
    if (channel) {
      channel.enabled = true;
      return true;
    }
    return false;
  }

  public disableNotificationChannel(channelId: string): boolean {
    const channel = this.getNotificationChannel(channelId);
    if (channel) {
      channel.enabled = false;
      return true;
    }
    return false;
  }

  public getActiveAlertRules(): AlertRule[] {
    return this.configuration.rules.filter(r => r.enabled);
  }

  public getActiveNotificationChannels(): NotificationChannel[] {
    return this.configuration.notificationChannels.filter(c => c.enabled);
  }

  public validateConfiguration(): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Validate alert rules
    for (const rule of this.configuration.rules) {
      if (!rule.id || !rule.name) {
        errors.push(`Alert rule missing id or name: ${JSON.stringify(rule)}`);
      }
      
      if (rule.maxEscalationLevel < 0 || rule.maxEscalationLevel > 5) {
        errors.push(`Invalid escalation level for rule ${rule.id}: ${rule.maxEscalationLevel}`);
      }
      
      if (rule.suppressionWindowMs < 0) {
        errors.push(`Invalid suppression window for rule ${rule.id}: ${rule.suppressionWindowMs}`);
      }
    }

    // Validate notification channels
    for (const channel of this.configuration.notificationChannels) {
      if (!channel.id || !channel.name || !channel.type) {
        errors.push(`Notification channel missing required fields: ${JSON.stringify(channel)}`);
      }
      
      if (!channel.configuration) {
        errors.push(`Notification channel ${channel.id} missing configuration`);
      }
    }

    // Validate escalation policies
    for (const policy of this.configuration.escalationPolicies) {
      if (!policy.id || !policy.name || !policy.levels || policy.levels.length === 0) {
        errors.push(`Escalation policy missing required fields: ${JSON.stringify(policy)}`);
      }
      
      for (const level of policy.levels) {
        if (level.level < 0 || level.delayMs < 0) {
          errors.push(`Invalid escalation level configuration in policy ${policy.id}`);
        }
      }
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }

  public exportConfiguration(): string {
    return JSON.stringify(this.configuration, null, 2);
  }

  public importConfiguration(configJson: string): { success: boolean; errors: string[] } {
    try {
      const config: AlertingConfiguration = JSON.parse(configJson);
      
      // Temporarily store the parsed config to validate it
      const originalConfig = this.configuration;
      this.configuration = config;
      
      const validation = this.validateConfiguration();
      
      if (validation.isValid) {
        // Keep the new configuration
        return { success: true, errors: [] };
      } else {
        // Restore original configuration
        this.configuration = originalConfig;
        return { success: false, errors: validation.errors };
      }
    } catch (error) {
      return { 
        success: false, 
        errors: [`Failed to parse configuration: ${error instanceof Error ? error.message : String(error)}`] 
      };
    }
  }
}