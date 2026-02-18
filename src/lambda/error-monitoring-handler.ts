import { CloudWatchLogsEvent, CloudWatchLogsDecodedData, Context } from 'aws-lambda';
import { gunzipSync } from 'zlib';
import { CriticalErrorAlertingSystem, AlertSeverity, AlertCategory, CriticalAlert } from '../utils/critical-error-alerting';
import { ServiceResilienceManager } from '../utils/service-resilience';
import { logger } from '../utils/logger';

const alertingSystem = new CriticalErrorAlertingSystem(
  process.env.ALERT_TOPIC_ARN!,
  process.env.ESCALATION_TOPIC_ARN!,
  process.env.EVENT_BUS_NAME!
);

const resilienceManager = new ServiceResilienceManager(
  process.env.PROCESSING_QUEUE_URL!,
  process.env.EVENT_BUS_NAME!,
  process.env.DLQ_URL!
);

interface LogEvent {
  id: string;
  timestamp: number;
  message: string;
  extractedFields?: Record<string, any>;
}

interface ErrorPattern {
  pattern: RegExp;
  severity: AlertSeverity;
  category: AlertCategory;
  title: string;
  description: string;
  suppressionKey: string;
  extractMetadata?: (message: string, match: RegExpMatchArray) => Record<string, any>;
}

// Define error patterns to monitor
const ERROR_PATTERNS: ErrorPattern[] = [
  {
    pattern: /Task timed out after (\d+\.\d+) seconds/i,
    severity: AlertSeverity.HIGH,
    category: AlertCategory.PERFORMANCE_DEGRADATION,
    title: 'Lambda Function Timeout',
    description: 'Lambda function exceeded execution time limit',
    suppressionKey: 'lambda-timeout',
    extractMetadata: (message, match) => ({
      timeoutDuration: parseFloat(match[1]),
      errorType: 'Task timed out'
    })
  },
  {
    pattern: /ProvisionedThroughputExceededException/i,
    severity: AlertSeverity.MEDIUM,
    category: AlertCategory.CAPACITY_LIMIT,
    title: 'DynamoDB Throttling',
    description: 'DynamoDB table is being throttled due to exceeded provisioned throughput',
    suppressionKey: 'dynamodb-throttling',
    extractMetadata: (message) => ({
      errorCode: 'ProvisionedThroughputExceededException',
      service: 'dynamodb'
    })
  },
  {
    pattern: /AccessDenied/i,
    severity: AlertSeverity.CRITICAL,
    category: AlertCategory.SECURITY_INCIDENT,
    title: 'Access Denied Error',
    description: 'Access denied error detected - potential security issue',
    suppressionKey: 'access-denied',
    extractMetadata: (message) => ({
      errorCode: 'AccessDenied',
      securityIncident: true
    })
  },
  {
    pattern: /OutOfMemoryError|JavaScript heap out of memory/i,
    severity: AlertSeverity.HIGH,
    category: AlertCategory.SYSTEM_ERROR,
    title: 'Out of Memory Error',
    description: 'Application ran out of memory',
    suppressionKey: 'out-of-memory',
    extractMetadata: (message) => ({
      errorType: 'OutOfMemoryError',
      memoryIssue: true
    })
  },
  {
    pattern: /Circuit breaker.*OPEN/i,
    severity: AlertSeverity.HIGH,
    category: AlertCategory.SERVICE_UNAVAILABLE,
    title: 'Circuit Breaker Open',
    description: 'Circuit breaker opened due to service failures',
    suppressionKey: 'circuit-breaker-open',
    extractMetadata: (message, match) => ({
      circuitBreakerState: 'OPEN',
      serviceUnavailable: true
    })
  },
  {
    pattern: /Dead letter queue.*messages/i,
    severity: AlertSeverity.HIGH,
    category: AlertCategory.SYSTEM_ERROR,
    title: 'Messages in Dead Letter Queue',
    description: 'Messages have been moved to dead letter queue',
    suppressionKey: 'dlq-messages',
    extractMetadata: (message) => ({
      queueType: 'DLQ',
      messageProcessingFailure: true
    })
  },
  {
    pattern: /File corruption|Integrity check failed|Checksum mismatch/i,
    severity: AlertSeverity.CRITICAL,
    category: AlertCategory.DATA_INTEGRITY,
    title: 'Data Integrity Issue',
    description: 'Data corruption or integrity check failure detected',
    suppressionKey: 'data-integrity',
    extractMetadata: (message) => ({
      integrityCheck: false,
      dataCorruption: true
    })
  },
  {
    pattern: /Rate exceeded|TooManyRequestsException|Throttling/i,
    severity: AlertSeverity.MEDIUM,
    category: AlertCategory.CAPACITY_LIMIT,
    title: 'Rate Limiting',
    description: 'Service rate limits exceeded',
    suppressionKey: 'rate-limiting',
    extractMetadata: (message) => ({
      rateLimitExceeded: true,
      throttling: true
    })
  },
  {
    pattern: /Connection timeout|Network timeout|Socket timeout/i,
    severity: AlertSeverity.MEDIUM,
    category: AlertCategory.PERFORMANCE_DEGRADATION,
    title: 'Network Timeout',
    description: 'Network connection timeout detected',
    suppressionKey: 'network-timeout',
    extractMetadata: (message) => ({
      networkTimeout: true,
      connectivityIssue: true
    })
  },
  {
    pattern: /ERROR.*failed.*retry/i,
    severity: AlertSeverity.MEDIUM,
    category: AlertCategory.SYSTEM_ERROR,
    title: 'Operation Failed After Retries',
    description: 'Operation failed after maximum retry attempts',
    suppressionKey: 'max-retries-exceeded',
    extractMetadata: (message) => ({
      maxRetriesExceeded: true,
      operationFailed: true
    })
  }
];

export const handler = async (event: CloudWatchLogsEvent, context: Context): Promise<void> => {
  logger.info('Error monitoring handler invoked', {
    requestId: context.awsRequestId,
    logGroup: event.awslogs.data ? 'present' : 'missing'
  });

  try {
    // Decode and decompress CloudWatch Logs data
    const compressedData = Buffer.from(event.awslogs.data, 'base64');
    const decompressedData = gunzipSync(compressedData);
    const logData: CloudWatchLogsDecodedData = JSON.parse(decompressedData.toString());

    logger.info('Processing log events', {
      logGroup: logData.logGroup,
      logStream: logData.logStream,
      eventCount: logData.logEvents.length
    });

    // Process each log event
    const alerts: CriticalAlert[] = [];
    
    for (const logEvent of logData.logEvents) {
      const detectedAlerts = await analyzeLogEvent(logEvent, logData.logGroup, logData.logStream);
      alerts.push(...detectedAlerts);
    }

    // Send alerts
    for (const alert of alerts) {
      try {
        await alertingSystem.sendAlert(alert);
        logger.info('Alert sent for log event', {
          alertId: alert.id,
          severity: alert.severity,
          category: alert.category
        });
      } catch (error) {
        logger.error('Failed to send alert', {
          alertId: alert.id,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    logger.info('Error monitoring completed', {
      processedEvents: logData.logEvents.length,
      alertsSent: alerts.length
    });

  } catch (error) {
    logger.error('Error monitoring handler failed', {
      error: error instanceof Error ? error.message : String(error)
    });
    throw error;
  }
};

async function analyzeLogEvent(
  logEvent: LogEvent, 
  logGroup: string, 
  logStream: string
): Promise<CriticalAlert[]> {
  const alerts: CriticalAlert[] = [];
  const message = logEvent.message;

  // Check each error pattern
  for (const pattern of ERROR_PATTERNS) {
    const match = message.match(pattern.pattern);
    
    if (match) {
      logger.debug('Error pattern matched', {
        pattern: pattern.title,
        logEventId: logEvent.id,
        message: message.substring(0, 200) // First 200 chars
      });

      // Extract metadata using pattern-specific function
      let metadata: Record<string, any> = {
        logGroup,
        logStream,
        logEventId: logEvent.id,
        logTimestamp: logEvent.timestamp,
        originalMessage: message.substring(0, 1000) // First 1000 chars
      };

      if (pattern.extractMetadata) {
        try {
          const extractedMetadata = pattern.extractMetadata(message, match);
          metadata = { ...metadata, ...extractedMetadata };
        } catch (error) {
          logger.warn('Failed to extract metadata from log event', {
            pattern: pattern.title,
            error: error instanceof Error ? error.message : String(error)
          });
        }
      }

      // Determine affected services based on log group
      const affectedServices = determineAffectedServices(logGroup, metadata);

      const alert: CriticalAlert = {
        id: '',
        severity: pattern.severity,
        category: pattern.category,
        title: pattern.title,
        description: `${pattern.description} - ${message.substring(0, 200)}`,
        source: 'error-monitoring',
        timestamp: logEvent.timestamp,
        metadata,
        affectedServices,
        escalationLevel: 0,
        suppressionKey: pattern.suppressionKey
      };

      alerts.push(alert);

      // Update service status if needed
      await updateServiceStatusFromError(pattern, metadata, affectedServices);
    }
  }

  // Check for custom application errors
  if (message.includes('ERROR') || message.includes('FATAL')) {
    const customAlert = await analyzeCustomError(logEvent, logGroup, logStream);
    if (customAlert) {
      alerts.push(customAlert);
    }
  }

  return alerts;
}

function determineAffectedServices(logGroup: string, metadata: Record<string, any>): string[] {
  const services: string[] = [];

  // Determine services based on log group name
  if (logGroup.includes('classification')) {
    services.push('classification-service');
  }
  if (logGroup.includes('processing') || logGroup.includes('media-processor')) {
    services.push('media-processor-service');
  }
  if (logGroup.includes('archive')) {
    services.push('archive-service');
  }
  if (logGroup.includes('upload')) {
    services.push('upload-service');
  }

  // Determine services based on error metadata
  if (metadata.service) {
    services.push(metadata.service);
  }
  if (metadata.errorCode === 'ProvisionedThroughputExceededException') {
    services.push('dynamodb');
  }
  if (metadata.errorCode === 'AccessDenied') {
    services.push('s3', 'iam');
  }
  if (metadata.circuitBreakerState === 'OPEN') {
    // Circuit breaker errors affect multiple services
    services.push('circuit-breaker', 'service-resilience');
  }

  return services.length > 0 ? services : ['unknown'];
}

async function updateServiceStatusFromError(
  pattern: ErrorPattern,
  metadata: Record<string, any>,
  affectedServices: string[]
): Promise<void> {
  // Update service status based on error patterns
  if (pattern.category === AlertCategory.SERVICE_UNAVAILABLE) {
    for (const service of affectedServices) {
      try {
        resilienceManager.markServiceUnhealthy(service, pattern.description);
        logger.info('Marked service as unhealthy', {
          service,
          reason: pattern.description
        });
      } catch (error) {
        logger.error('Failed to update service status', {
          service,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  }
}

async function analyzeCustomError(
  logEvent: LogEvent,
  logGroup: string,
  logStream: string
): Promise<CriticalAlert | null> {
  const message = logEvent.message;

  // Skip if already handled by patterns
  if (ERROR_PATTERNS.some(pattern => pattern.pattern.test(message))) {
    return null;
  }

  // Analyze severity based on keywords
  let severity = AlertSeverity.MEDIUM;
  let category = AlertCategory.SYSTEM_ERROR;

  if (message.includes('FATAL') || message.includes('CRITICAL')) {
    severity = AlertSeverity.CRITICAL;
  } else if (message.includes('ERROR')) {
    severity = AlertSeverity.HIGH;
  } else if (message.includes('WARN')) {
    severity = AlertSeverity.MEDIUM;
  } else {
    return null; // Not an error worth alerting
  }

  // Determine category based on content
  if (message.includes('security') || message.includes('unauthorized') || message.includes('forbidden')) {
    category = AlertCategory.SECURITY_INCIDENT;
    severity = AlertSeverity.CRITICAL;
  } else if (message.includes('performance') || message.includes('slow') || message.includes('timeout')) {
    category = AlertCategory.PERFORMANCE_DEGRADATION;
  } else if (message.includes('capacity') || message.includes('limit') || message.includes('quota')) {
    category = AlertCategory.CAPACITY_LIMIT;
  } else if (message.includes('data') || message.includes('corruption') || message.includes('integrity')) {
    category = AlertCategory.DATA_INTEGRITY;
    severity = AlertSeverity.CRITICAL;
  }

  const alert: CriticalAlert = {
    id: '',
    severity,
    category,
    title: 'Custom Application Error',
    description: `Application error detected: ${message.substring(0, 200)}`,
    source: 'error-monitoring',
    timestamp: logEvent.timestamp,
    metadata: {
      logGroup,
      logStream,
      logEventId: logEvent.id,
      logTimestamp: logEvent.timestamp,
      originalMessage: message.substring(0, 1000),
      customError: true
    },
    affectedServices: determineAffectedServices(logGroup, {}),
    escalationLevel: 0,
    suppressionKey: `custom-error-${logGroup}`
  };

  return alert;
}

// Utility function to create CloudWatch Logs subscription filter patterns
export const getLogFilterPatterns = (): string[] => {
  return [
    '[timestamp, requestId, level="ERROR", ...]',
    '[timestamp, requestId, level="FATAL", ...]',
    '[timestamp, requestId, level="CRITICAL", ...]',
    '{ $.level = "ERROR" }',
    '{ $.level = "FATAL" }',
    '{ $.level = "CRITICAL" }',
    '"Task timed out"',
    '"ProvisionedThroughputExceededException"',
    '"AccessDenied"',
    '"OutOfMemoryError"',
    '"Circuit breaker"',
    '"Dead letter queue"',
    '"File corruption"',
    '"Rate exceeded"',
    '"Connection timeout"'
  ];
};