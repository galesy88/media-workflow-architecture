import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { 
  CriticalErrorAlertingSystem, 
  AlertSeverity, 
  AlertCategory, 
  CriticalAlert,
  AlertRule
} from './critical-error-alerting';

// Mock AWS SDK clients
const mockSNSClient = {
  send: vi.fn()
};

const mockEventBridgeClient = {
  send: vi.fn()
};

// Mock AWS SDK
vi.mock('@aws-sdk/client-sns', () => ({
  SNSClient: vi.fn(() => mockSNSClient),
  PublishCommand: vi.fn((input) => ({ input, constructor: { name: 'PublishCommand' } }))
}));

vi.mock('@aws-sdk/client-eventbridge', () => ({
  EventBridgeClient: vi.fn(() => mockEventBridgeClient),
  PutEventsCommand: vi.fn((input) => ({ input, constructor: { name: 'PutEventsCommand' } }))
}));

// Mock logger
vi.mock('./logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  }
}));

describe('CriticalErrorAlertingSystem', () => {
  let alertingSystem: CriticalErrorAlertingSystem;
  const mockAlertTopicArn = 'arn:aws:sns:us-east-1:123456789012:alerts';
  const mockEscalationTopicArn = 'arn:aws:sns:us-east-1:123456789012:escalation';
  const mockEventBusName = 'media-workflow-events';

  beforeEach(() => {
    vi.clearAllMocks();
    
    // Mock successful SNS responses
    mockSNSClient.send.mockResolvedValue({
      MessageId: 'test-message-id-123'
    });
    
    // Mock successful EventBridge responses
    mockEventBridgeClient.send.mockResolvedValue({
      Entries: [{ EventId: 'test-event-id-123' }]
    });

    alertingSystem = new CriticalErrorAlertingSystem(
      mockAlertTopicArn,
      mockEscalationTopicArn,
      mockEventBusName,
      mockSNSClient as any,
      mockEventBridgeClient as any
    );
  });

  afterEach(() => {
    vi.clearAllTimers();
  });

  describe('initialization', () => {
    it('should initialize with default alert rules', () => {
      const rules = alertingSystem.getAlertRules();
      expect(rules.length).toBeGreaterThan(0);
      
      // Check for some expected default rules
      const ruleIds = rules.map(rule => rule.id);
      expect(ruleIds).toContain('circuit-breaker-open');
      expect(ruleIds).toContain('lambda-timeout');
      expect(ruleIds).toContain('s3-access-denied');
    });

    it('should initialize with proper configuration', () => {
      expect(alertingSystem).toBeDefined();
      expect(alertingSystem.getAlertRules()).toBeDefined();
    });
  });

  describe('sendAlert', () => {
    it('should send alert successfully with matching rule', async () => {
      const alert: CriticalAlert = {
        id: 'test-alert-1',
        severity: AlertSeverity.HIGH,
        category: AlertCategory.SYSTEM_ERROR,
        title: 'Test Alert',
        description: 'This is a test alert',
        source: 'test-service',
        timestamp: Date.now(),
        metadata: { errorType: 'Task timed out' },
        affectedServices: ['test-service'],
        escalationLevel: 0
      };

      await alertingSystem.sendAlert(alert);

      // Should send SNS notification
      expect(mockSNSClient.send).toHaveBeenCalledTimes(1);

      // Should publish event to EventBridge
      expect(mockEventBridgeClient.send).toHaveBeenCalledTimes(1);
    });

    it('should use default rule when no matching rules found', async () => {
      const alert: CriticalAlert = {
        id: 'test-alert-2',
        severity: AlertSeverity.MEDIUM,
        category: AlertCategory.BUSINESS_LOGIC,
        title: 'Unmatched Alert',
        description: 'This alert has no matching rules',
        source: 'unknown-service',
        timestamp: Date.now(),
        metadata: {},
        affectedServices: ['unknown-service'],
        escalationLevel: 0
      };

      await alertingSystem.sendAlert(alert);

      // Should still send notification using default rule
      expect(mockSNSClient.send).toHaveBeenCalled();
      expect(mockEventBridgeClient.send).toHaveBeenCalled();
    });

    it('should handle SNS send failure gracefully', async () => {
      // Mock SNS failure
      mockSNSClient.send.mockRejectedValueOnce(new Error('SNS service unavailable'));

      const alert: CriticalAlert = {
        id: 'test-alert-3',
        severity: AlertSeverity.CRITICAL,
        category: AlertCategory.SYSTEM_ERROR,
        title: 'Test Alert with SNS Failure',
        description: 'This alert should handle SNS failure',
        source: 'test-service',
        timestamp: Date.now(),
        metadata: {},
        affectedServices: ['test-service'],
        escalationLevel: 0
      };

      // Should not throw error even if SNS fails
      await expect(alertingSystem.sendAlert(alert)).resolves.not.toThrow();

      // Should still try to publish event to EventBridge
      expect(mockEventBridgeClient.send).toHaveBeenCalled();
    });

    it('should generate alert ID if not provided', async () => {
      const alert: CriticalAlert = {
        id: '', // Empty ID should be generated
        severity: AlertSeverity.LOW,
        category: AlertCategory.PERFORMANCE_DEGRADATION,
        title: 'Alert without ID',
        description: 'This alert needs an ID generated',
        source: 'test-service',
        timestamp: Date.now(),
        metadata: {},
        affectedServices: ['test-service'],
        escalationLevel: 0
      };

      await alertingSystem.sendAlert(alert);

      expect(mockSNSClient.send).toHaveBeenCalledTimes(1);
    });
  });

  describe('alert suppression', () => {
    it('should suppress duplicate alerts within suppression window', async () => {
      const alert: CriticalAlert = {
        id: 'test-alert-4',
        severity: AlertSeverity.HIGH,
        category: AlertCategory.SYSTEM_ERROR,
        title: 'Lambda Timeout Alert',
        description: 'This alert should be suppressed',
        source: 'test-service',
        timestamp: Date.now(),
        metadata: { errorType: 'Task timed out' }, // This will match the lambda-timeout rule
        affectedServices: ['test-service'],
        escalationLevel: 0,
        suppressionKey: 'lambda-timeout-test'
      };

      // Send first alert
      await alertingSystem.sendAlert(alert);
      expect(mockSNSClient.send).toHaveBeenCalledTimes(1);

      // Reset mock to count only subsequent calls
      mockSNSClient.send.mockClear();

      // Send 4 more alerts (total of 5, which is the limit)
      for (let i = 0; i < 4; i++) {
        const nextAlert = { 
          ...alert, 
          id: `test-alert-${5 + i}`,
          timestamp: Date.now() + (i + 1) * 1000
        };
        await alertingSystem.sendAlert(nextAlert);
      }
      
      // Should have sent 4 more notifications (total 5 allowed)
      expect(mockSNSClient.send).toHaveBeenCalledTimes(4);
      
      // Reset and send one more - this should be suppressed
      mockSNSClient.send.mockClear();
      
      const suppressedAlert = { 
        ...alert, 
        id: 'test-alert-suppressed',
        timestamp: Date.now() + 10000
      };
      await alertingSystem.sendAlert(suppressedAlert);
      
      // This should be suppressed (6th alert exceeds limit of 5)
      expect(mockSNSClient.send).toHaveBeenCalledTimes(0);
    });
  });

  describe('escalation', () => {
    it('should schedule escalation for alerts with escalation configured', async () => {
      vi.useFakeTimers();

      const alert: CriticalAlert = {
        id: 'test-alert-escalation',
        severity: AlertSeverity.CRITICAL,
        category: AlertCategory.SECURITY_INCIDENT,
        title: 'Security Alert',
        description: 'This alert should escalate',
        source: 'security-service',
        timestamp: Date.now(),
        metadata: {},
        affectedServices: ['security-service'],
        escalationLevel: 0
      };

      await alertingSystem.sendAlert(alert);

      // Initial alert should be sent
      expect(mockSNSClient.send).toHaveBeenCalledTimes(1);

      // Fast-forward time to trigger escalation
      vi.advanceTimersByTime(120000); // 2 minutes
      await vi.runAllTimersAsync();

      // Escalation should be sent to escalation topic
      expect(mockSNSClient.send).toHaveBeenCalledTimes(2); // Initial + escalation

      vi.useRealTimers();
    });
  });

  describe('alert rule management', () => {
    it('should add new alert rule', () => {
      const newRule: AlertRule = {
        id: 'custom-rule',
        name: 'Custom Test Rule',
        category: AlertCategory.BUSINESS_LOGIC,
        severity: AlertSeverity.MEDIUM,
        condition: (alert) => alert.source === 'custom-service',
        suppressionWindowMs: 300000,
        escalationDelayMs: 600000,
        maxEscalationLevel: 1,
        notificationChannels: ['ops-team'],
        enabled: true
      };

      alertingSystem.addAlertRule(newRule);
      
      const rules = alertingSystem.getAlertRules();
      expect(rules.find(rule => rule.id === 'custom-rule')).toBeDefined();
    });

    it('should remove alert rule', () => {
      const initialRuleCount = alertingSystem.getAlertRules().length;
      
      const removed = alertingSystem.removeAlertRule('circuit-breaker-open');
      expect(removed).toBe(true);
      
      const finalRuleCount = alertingSystem.getAlertRules().length;
      expect(finalRuleCount).toBe(initialRuleCount - 1);
    });

    it('should return false when removing non-existent rule', () => {
      const removed = alertingSystem.removeAlertRule('non-existent-rule');
      expect(removed).toBe(false);
    });
  });

  describe('createAlertFromError', () => {
    it('should create alert from error with proper metadata', () => {
      const error = new Error('Test error message');
      error.name = 'TestError';
      
      const alert = CriticalErrorAlertingSystem.createAlertFromError(
        error,
        'test-service',
        AlertSeverity.HIGH,
        { customField: 'customValue' }
      );

      expect(alert.severity).toBe(AlertSeverity.HIGH);
      expect(alert.category).toBe(AlertCategory.SYSTEM_ERROR);
      expect(alert.title).toBe('Error in test-service');
      expect(alert.description).toBe('Test error message');
      expect(alert.source).toBe('test-service');
      expect(alert.metadata.errorName).toBe('TestError');
      expect(alert.metadata.errorMessage).toBe('Test error message');
      expect(alert.metadata.customField).toBe('customValue');
      expect(alert.suppressionKey).toBe('error-test-service-TestError');
    });
  });

  describe('recent alerts tracking', () => {
    it('should track recent alerts', async () => {
      const alert: CriticalAlert = {
        id: 'recent-alert-1',
        severity: AlertSeverity.MEDIUM,
        category: AlertCategory.PERFORMANCE_DEGRADATION,
        title: 'Recent Alert',
        description: 'This alert should be tracked',
        source: 'test-service',
        timestamp: Date.now(),
        metadata: {},
        affectedServices: ['test-service'],
        escalationLevel: 0
      };

      await alertingSystem.sendAlert(alert);

      const recentAlerts = alertingSystem.getRecentAlerts(10);
      expect(recentAlerts.length).toBeGreaterThan(0);
      expect(recentAlerts.find(a => a.id === 'recent-alert-1')).toBeDefined();
    });

    it('should limit recent alerts to specified count', async () => {
      // Send multiple alerts
      for (let i = 0; i < 5; i++) {
        const alert: CriticalAlert = {
          id: `bulk-alert-${i}`,
          severity: AlertSeverity.LOW,
          category: AlertCategory.SYSTEM_ERROR,
          title: `Bulk Alert ${i}`,
          description: `Bulk alert number ${i}`,
          source: 'bulk-service',
          timestamp: Date.now() + i,
          metadata: {},
          affectedServices: ['bulk-service'],
          escalationLevel: 0
        };
        await alertingSystem.sendAlert(alert);
      }

      const recentAlerts = alertingSystem.getRecentAlerts(3);
      expect(recentAlerts.length).toBeLessThanOrEqual(3);
    });
  });
});