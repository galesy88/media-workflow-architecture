import { describe, it, expect, beforeEach } from 'vitest';
import { 
  AlertingConfigurationManager,
  AlertingConfiguration,
  EscalationPolicy,
  NotificationChannel,
  SuppressionRule
} from './alerting-config';
import { AlertRule, AlertCategory, AlertSeverity } from './critical-error-alerting';

describe('AlertingConfigurationManager', () => {
  let configManager: AlertingConfigurationManager;

  beforeEach(() => {
    // Reset singleton instance for each test
    (AlertingConfigurationManager as any).instance = undefined;
    configManager = AlertingConfigurationManager.getInstance();
  });

  describe('singleton pattern', () => {
    it('should return the same instance', () => {
      const instance1 = AlertingConfigurationManager.getInstance();
      const instance2 = AlertingConfigurationManager.getInstance();
      
      expect(instance1).toBe(instance2);
    });
  });

  describe('initialization', () => {
    it('should initialize with default configuration', () => {
      const config = configManager.getConfiguration();
      
      expect(config.rules).toBeDefined();
      expect(config.rules.length).toBeGreaterThan(0);
      expect(config.escalationPolicies).toBeDefined();
      expect(config.escalationPolicies.length).toBeGreaterThan(0);
      expect(config.notificationChannels).toBeDefined();
      expect(config.notificationChannels.length).toBeGreaterThan(0);
      expect(config.suppressionRules).toBeDefined();
      expect(config.suppressionRules.length).toBeGreaterThan(0);
    });

    it('should have expected default alert rules', () => {
      const config = configManager.getConfiguration();
      const ruleIds = config.rules.map(rule => rule.id);
      
      expect(ruleIds).toContain('lambda-timeout');
      expect(ruleIds).toContain('circuit-breaker-open');
      expect(ruleIds).toContain('data-integrity-failure');
      expect(ruleIds).toContain('security-incident');
      expect(ruleIds).toContain('capacity-limit-exceeded');
      expect(ruleIds).toContain('high-error-rate');
      expect(ruleIds).toContain('dlq-messages');
      expect(ruleIds).toContain('performance-degradation');
    });

    it('should have expected default escalation policies', () => {
      const config = configManager.getConfiguration();
      const policyIds = config.escalationPolicies.map(policy => policy.id);
      
      expect(policyIds).toContain('standard-escalation');
      expect(policyIds).toContain('security-escalation');
      expect(policyIds).toContain('data-integrity-escalation');
    });

    it('should have expected default notification channels', () => {
      const config = configManager.getConfiguration();
      const channelIds = config.notificationChannels.map(channel => channel.id);
      
      expect(channelIds).toContain('ops-team');
      expect(channelIds).toContain('dev-team');
      expect(channelIds).toContain('security-team');
      expect(channelIds).toContain('on-call');
      expect(channelIds).toContain('management');
    });
  });

  describe('alert rule management', () => {
    it('should add new alert rule', () => {
      const newRule: AlertRule = {
        id: 'test-rule',
        name: 'Test Rule',
        category: AlertCategory.BUSINESS_LOGIC,
        severity: AlertSeverity.MEDIUM,
        condition: (alert) => alert.source === 'test-service',
        suppressionWindowMs: 300000,
        escalationDelayMs: 600000,
        maxEscalationLevel: 1,
        notificationChannels: ['ops-team'],
        enabled: true
      };

      configManager.addAlertRule(newRule);
      
      const retrievedRule = configManager.getAlertRule('test-rule');
      expect(retrievedRule).toEqual(newRule);
    });

    it('should update existing alert rule', () => {
      const existingRuleId = 'lambda-timeout';
      const originalRule = configManager.getAlertRule(existingRuleId);
      expect(originalRule).toBeDefined();

      const updatedRule: AlertRule = {
        ...originalRule!,
        name: 'Updated Lambda Timeout Rule',
        maxEscalationLevel: 3
      };

      configManager.addAlertRule(updatedRule);
      
      const retrievedRule = configManager.getAlertRule(existingRuleId);
      expect(retrievedRule?.name).toBe('Updated Lambda Timeout Rule');
      expect(retrievedRule?.maxEscalationLevel).toBe(3);
    });

    it('should remove alert rule', () => {
      const ruleId = 'lambda-timeout';
      expect(configManager.getAlertRule(ruleId)).toBeDefined();

      const removed = configManager.removeAlertRule(ruleId);
      expect(removed).toBe(true);
      expect(configManager.getAlertRule(ruleId)).toBeUndefined();
    });

    it('should return false when removing non-existent rule', () => {
      const removed = configManager.removeAlertRule('non-existent-rule');
      expect(removed).toBe(false);
    });

    it('should enable alert rule', () => {
      const ruleId = 'lambda-timeout';
      const rule = configManager.getAlertRule(ruleId);
      expect(rule).toBeDefined();

      // Disable first
      rule!.enabled = false;
      configManager.addAlertRule(rule!);
      expect(configManager.getAlertRule(ruleId)?.enabled).toBe(false);

      // Then enable
      const enabled = configManager.enableAlertRule(ruleId);
      expect(enabled).toBe(true);
      expect(configManager.getAlertRule(ruleId)?.enabled).toBe(true);
    });

    it('should disable alert rule', () => {
      const ruleId = 'lambda-timeout';
      const rule = configManager.getAlertRule(ruleId);
      expect(rule).toBeDefined();
      expect(rule?.enabled).toBe(true);

      const disabled = configManager.disableAlertRule(ruleId);
      expect(disabled).toBe(true);
      expect(configManager.getAlertRule(ruleId)?.enabled).toBe(false);
    });

    it('should return false when enabling/disabling non-existent rule', () => {
      expect(configManager.enableAlertRule('non-existent')).toBe(false);
      expect(configManager.disableAlertRule('non-existent')).toBe(false);
    });
  });

  describe('notification channel management', () => {
    it('should get notification channel', () => {
      const channel = configManager.getNotificationChannel('ops-team');
      expect(channel).toBeDefined();
      expect(channel?.id).toBe('ops-team');
      expect(channel?.name).toBe('Operations Team');
      expect(channel?.type).toBe('sns');
    });

    it('should enable notification channel', () => {
      const channelId = 'ops-team';
      const channel = configManager.getNotificationChannel(channelId);
      expect(channel).toBeDefined();

      // Disable first
      channel!.enabled = false;
      const config = configManager.getConfiguration();
      const channelIndex = config.notificationChannels.findIndex(c => c.id === channelId);
      config.notificationChannels[channelIndex] = channel!;
      configManager.updateConfiguration({ notificationChannels: config.notificationChannels });

      expect(configManager.getNotificationChannel(channelId)?.enabled).toBe(false);

      // Then enable
      const enabled = configManager.enableNotificationChannel(channelId);
      expect(enabled).toBe(true);
      expect(configManager.getNotificationChannel(channelId)?.enabled).toBe(true);
    });

    it('should disable notification channel', () => {
      const channelId = 'ops-team';
      const channel = configManager.getNotificationChannel(channelId);
      expect(channel).toBeDefined();
      expect(channel?.enabled).toBe(true);

      const disabled = configManager.disableNotificationChannel(channelId);
      expect(disabled).toBe(true);
      expect(configManager.getNotificationChannel(channelId)?.enabled).toBe(false);
    });

    it('should return false when enabling/disabling non-existent channel', () => {
      expect(configManager.enableNotificationChannel('non-existent')).toBe(false);
      expect(configManager.disableNotificationChannel('non-existent')).toBe(false);
    });
  });

  describe('escalation policy management', () => {
    it('should get escalation policy', () => {
      const policy = configManager.getEscalationPolicy('standard-escalation');
      expect(policy).toBeDefined();
      expect(policy?.id).toBe('standard-escalation');
      expect(policy?.name).toBe('Standard Escalation Policy');
      expect(policy?.levels).toBeDefined();
      expect(policy?.levels.length).toBeGreaterThan(0);
    });

    it('should return undefined for non-existent escalation policy', () => {
      const policy = configManager.getEscalationPolicy('non-existent-policy');
      expect(policy).toBeUndefined();
    });
  });

  describe('active rules and channels', () => {
    it('should get active alert rules', () => {
      const activeRules = configManager.getActiveAlertRules();
      expect(activeRules.length).toBeGreaterThan(0);
      expect(activeRules.every(rule => rule.enabled)).toBe(true);
    });

    it('should get active notification channels', () => {
      const activeChannels = configManager.getActiveNotificationChannels();
      expect(activeChannels.length).toBeGreaterThan(0);
      expect(activeChannels.every(channel => channel.enabled)).toBe(true);
    });

    it('should filter out disabled rules and channels', () => {
      // Disable a rule
      configManager.disableAlertRule('lambda-timeout');
      const activeRules = configManager.getActiveAlertRules();
      expect(activeRules.find(rule => rule.id === 'lambda-timeout')).toBeUndefined();

      // Disable a channel
      configManager.disableNotificationChannel('ops-team');
      const activeChannels = configManager.getActiveNotificationChannels();
      expect(activeChannels.find(channel => channel.id === 'ops-team')).toBeUndefined();
    });
  });

  describe('configuration validation', () => {
    it('should validate valid configuration', () => {
      const validation = configManager.validateConfiguration();
      expect(validation.isValid).toBe(true);
      expect(validation.errors).toHaveLength(0);
    });

    it('should detect invalid alert rule configuration', () => {
      const invalidRule: AlertRule = {
        id: '', // Invalid: empty ID
        name: '',
        category: AlertCategory.SYSTEM_ERROR,
        severity: AlertSeverity.HIGH,
        condition: () => true,
        suppressionWindowMs: -1, // Invalid: negative suppression window
        escalationDelayMs: 600000,
        maxEscalationLevel: 10, // Invalid: too high escalation level
        notificationChannels: ['ops-team'],
        enabled: true
      };

      configManager.addAlertRule(invalidRule);
      const validation = configManager.validateConfiguration();
      
      expect(validation.isValid).toBe(false);
      expect(validation.errors.length).toBeGreaterThan(0);
      expect(validation.errors.some(error => error.includes('missing id or name'))).toBe(true);
      expect(validation.errors.some(error => error.includes('Invalid escalation level'))).toBe(true);
      expect(validation.errors.some(error => error.includes('Invalid suppression window'))).toBe(true);
    });

    it('should detect invalid notification channel configuration', () => {
      const config = configManager.getConfiguration();
      const invalidChannel: NotificationChannel = {
        id: '', // Invalid: empty ID
        name: '',
        type: 'sns',
        configuration: {}, // Missing required configuration
        enabled: true
      };

      config.notificationChannels.push(invalidChannel);
      configManager.updateConfiguration({ notificationChannels: config.notificationChannels });

      const validation = configManager.validateConfiguration();
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some(error => error.includes('missing required fields'))).toBe(true);
    });

    it('should detect invalid escalation policy configuration', () => {
      const config = configManager.getConfiguration();
      const invalidPolicy: EscalationPolicy = {
        id: '', // Invalid: empty ID
        name: '',
        maxEscalationLevel: 3,
        levels: [] // Invalid: no levels
      };

      config.escalationPolicies.push(invalidPolicy);
      configManager.updateConfiguration({ escalationPolicies: config.escalationPolicies });

      const validation = configManager.validateConfiguration();
      expect(validation.isValid).toBe(false);
      expect(validation.errors.some(error => error.includes('missing required fields'))).toBe(true);
    });
  });

  describe('configuration import/export', () => {
    it('should export configuration as JSON', () => {
      const configJson = configManager.exportConfiguration();
      expect(configJson).toBeDefined();
      expect(() => JSON.parse(configJson)).not.toThrow();

      const parsedConfig = JSON.parse(configJson);
      expect(parsedConfig.rules).toBeDefined();
      expect(parsedConfig.escalationPolicies).toBeDefined();
      expect(parsedConfig.notificationChannels).toBeDefined();
      expect(parsedConfig.suppressionRules).toBeDefined();
    });

    it('should import valid configuration', () => {
      const originalConfig = configManager.getConfiguration();
      const configJson = configManager.exportConfiguration();

      // Modify configuration
      configManager.removeAlertRule('lambda-timeout');
      expect(configManager.getAlertRule('lambda-timeout')).toBeUndefined();

      // Import original configuration
      const result = configManager.importConfiguration(configJson);
      expect(result.success).toBe(true);
      expect(result.errors).toHaveLength(0);

      // Verify rule is restored
      expect(configManager.getAlertRule('lambda-timeout')).toBeDefined();
    });

    it('should reject invalid JSON configuration', () => {
      const invalidJson = '{ invalid json }';
      const result = configManager.importConfiguration(invalidJson);
      
      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain('Failed to parse configuration');
    });

    it('should reject configuration that fails validation', () => {
      const invalidConfig = {
        rules: [{
          id: '', // Invalid
          name: '',
          category: 'INVALID_CATEGORY',
          severity: 'INVALID_SEVERITY'
        }],
        escalationPolicies: [],
        notificationChannels: [],
        suppressionRules: []
      };

      const result = configManager.importConfiguration(JSON.stringify(invalidConfig));
      expect(result.success).toBe(false);
      expect(result.errors.length).toBeGreaterThan(0);
    });
  });

  describe('configuration updates', () => {
    it('should update partial configuration', () => {
      const originalRuleCount = configManager.getConfiguration().rules.length;
      
      const newRule: AlertRule = {
        id: 'partial-update-rule',
        name: 'Partial Update Rule',
        category: AlertCategory.BUSINESS_LOGIC,
        severity: AlertSeverity.LOW,
        condition: () => true,
        suppressionWindowMs: 300000,
        escalationDelayMs: 600000,
        maxEscalationLevel: 1,
        notificationChannels: ['ops-team'],
        enabled: true
      };

      configManager.updateConfiguration({
        rules: [...configManager.getConfiguration().rules, newRule]
      });

      expect(configManager.getConfiguration().rules.length).toBe(originalRuleCount + 1);
      expect(configManager.getAlertRule('partial-update-rule')).toBeDefined();
    });
  });
});