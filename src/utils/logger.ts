import { CloudWatchLogsClient, CreateLogStreamCommand, PutLogEventsCommand, DescribeLogStreamsCommand } from '@aws-sdk/client-cloudwatch-logs';

export enum LogLevel {
  DEBUG = 'DEBUG',
  INFO = 'INFO',
  WARN = 'WARN',
  ERROR = 'ERROR',
  CRITICAL = 'CRITICAL'
}

export interface LogContext {
  requestId?: string;
  fileId?: string;
  userId?: string;
  operation?: string;
  correlationId?: string;
  sessionId?: string;
  [key: string]: any;
}

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  message: string;
  context: LogContext;
  service: string;
  version: string;
  environment: string;
  error?: {
    name: string;
    message: string;
    stack?: string;
    code?: string;
  };
  metrics?: {
    duration?: number;
    memoryUsed?: number;
    [key: string]: any;
  };
  audit?: {
    action: string;
    resource: string;
    result: 'success' | 'failure';
    details?: any;
  };
}

export class Logger {
  private static instance: Logger;
  private cloudWatchLogs: CloudWatchLogsClient;
  private logGroupName: string;
  private logStreamName: string;
  private service: string;
  private version: string;
  private environment: string;
  private sequenceToken?: string;
  private logBuffer: LogEntry[] = [];
  private flushInterval: NodeJS.Timeout | null = null;

  private constructor() {
    // In test environment, disable CloudWatch logging
    if (process.env.NODE_ENV === 'test' || process.env.DISABLE_CLOUDWATCH_LOGS === 'true') {
      this.cloudWatchLogs = null as any; // Disable CloudWatch in tests
    } else {
      this.cloudWatchLogs = new CloudWatchLogsClient({
        region: process.env.AWS_REGION || 'us-east-1'
      });
    }
    
    this.logGroupName = process.env.LOG_GROUP_NAME || '/mediaworkflow/application';
    this.service = process.env.AWS_LAMBDA_FUNCTION_NAME || 'unknown-service';
    this.version = process.env.AWS_LAMBDA_FUNCTION_VERSION || '1.0.0';
    this.environment = process.env.ENVIRONMENT || process.env.NODE_ENV || 'development';
    this.logStreamName = `${this.service}-${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
    
    // Only initialize CloudWatch in non-test environments
    if (this.cloudWatchLogs) {
      this.initializeLogStream();
      this.startFlushInterval();
    }
  }

  public static getInstance(): Logger {
    if (!Logger.instance) {
      Logger.instance = new Logger();
    }
    return Logger.instance;
  }

  private async initializeLogStream(): Promise<void> {
    // Skip CloudWatch operations in test environment
    if (!this.cloudWatchLogs || process.env.NODE_ENV === 'test') {
      return;
    }
    
    try {
      await this.cloudWatchLogs.send(new CreateLogStreamCommand({
        logGroupName: this.logGroupName,
        logStreamName: this.logStreamName
      }));
    } catch (error: any) {
      if (error.name !== 'ResourceAlreadyExistsException') {
        console.error('Failed to create log stream:', error);
      }
    }
  }

  private startFlushInterval(): void {
    // Skip flush interval in test environment
    if (process.env.NODE_ENV === 'test') {
      return;
    }
    
    this.flushInterval = setInterval(() => {
      this.flush();
    }, 5000); // Flush every 5 seconds
  }

  private createLogEntry(
    level: LogLevel,
    message: string,
    context: LogContext = {},
    error?: Error,
    metrics?: any,
    audit?: any
  ): LogEntry {
    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      message,
      context: {
        ...context,
        requestId: context.requestId || process.env.AWS_REQUEST_ID,
      },
      service: this.service,
      version: this.version,
      environment: this.environment,
    };

    if (error) {
      entry.error = {
        name: error.name,
        message: error.message,
        stack: error.stack,
        code: (error as any).code,
      };
    }

    if (metrics) {
      entry.metrics = metrics;
    }

    if (audit) {
      entry.audit = audit;
    }

    return entry;
  }

  public debug(message: string, context: LogContext = {}): void {
    if (process.env.LOG_LEVEL === 'DEBUG') {
      const entry = this.createLogEntry(LogLevel.DEBUG, message, context);
      this.addToBuffer(entry);
    }
  }

  public info(message: string, context: LogContext = {}): void {
    const entry = this.createLogEntry(LogLevel.INFO, message, context);
    this.addToBuffer(entry);
  }

  public warn(message: string, context: LogContext = {}, error?: Error): void {
    const entry = this.createLogEntry(LogLevel.WARN, message, context, error);
    this.addToBuffer(entry);
  }

  public error(message: string, context: LogContext = {}, error?: Error): void {
    const entry = this.createLogEntry(LogLevel.ERROR, message, context, error);
    this.addToBuffer(entry);
  }

  public critical(message: string, context: LogContext = {}, error?: Error): void {
    const entry = this.createLogEntry(LogLevel.CRITICAL, message, context, error);
    this.addToBuffer(entry);
    // Immediately flush critical errors
    this.flush();
  }

  public metric(metricName: string, value: number, unit: string = 'Count', context: LogContext = {}): void {
    const entry = this.createLogEntry(
      LogLevel.INFO,
      `Metric: ${metricName}`,
      context,
      undefined,
      {
        metricName,
        value,
        unit,
        timestamp: Date.now(),
      }
    );
    this.addToBuffer(entry);
  }

  public audit(
    action: string,
    resource: string,
    result: 'success' | 'failure',
    context: LogContext = {},
    details?: any
  ): void {
    const entry = this.createLogEntry(
      LogLevel.INFO,
      `Audit: ${action} on ${resource} - ${result}`,
      context,
      undefined,
      undefined,
      {
        action,
        resource,
        result,
        details,
      }
    );
    this.addToBuffer(entry);
  }

  public performance(
    operation: string,
    duration: number,
    context: LogContext = {},
    additionalMetrics?: any
  ): void {
    const entry = this.createLogEntry(
      LogLevel.INFO,
      `Performance: ${operation} completed in ${duration}ms`,
      { ...context, operation },
      undefined,
      {
        operation,
        duration,
        ...additionalMetrics,
      }
    );
    this.addToBuffer(entry);
  }

  private addToBuffer(entry: LogEntry): void {
    // Always log to console in test environment for test verification
    // Also log to console for local development
    if (this.environment === 'test' || process.env.NODE_ENV === 'test') {
      console.log(JSON.stringify(entry, null, 2));
    } else if (this.environment === 'development') {
      console.log(JSON.stringify(entry, null, 2));
    }

    this.logBuffer.push(entry);

    // If buffer is getting large, flush immediately
    if (this.logBuffer.length >= 100) {
      this.flush();
    }
  }

  public async flush(): Promise<void> {
    // Skip CloudWatch operations in test environment
    if (!this.cloudWatchLogs || process.env.NODE_ENV === 'test' || this.logBuffer.length === 0) {
      // In test environment, just clear the buffer and log to console
      if (process.env.NODE_ENV === 'test' && this.logBuffer.length > 0) {
        this.logBuffer.forEach(entry => {
          console.log(`[${entry.level}] ${entry.message}`, entry.context);
        });
      }
      this.logBuffer = [];
      return;
    }

    const events = this.logBuffer.map(entry => ({
      timestamp: new Date(entry.timestamp).getTime(),
      message: JSON.stringify(entry),
    }));

    try {
      const params: any = {
        logGroupName: this.logGroupName,
        logStreamName: this.logStreamName,
        logEvents: events,
      };

      if (this.sequenceToken) {
        params.sequenceToken = this.sequenceToken;
      }

      const result = await this.cloudWatchLogs.send(new PutLogEventsCommand(params));
      this.sequenceToken = result.nextSequenceToken;
      this.logBuffer = [];
    } catch (error: any) {
      console.error('Failed to send logs to CloudWatch:', error);
      
      // If sequence token is invalid, try to get the correct one
      if (error.name === 'InvalidSequenceTokenException') {
        try {
          const result = await this.cloudWatchLogs.send(new DescribeLogStreamsCommand({
            logGroupName: this.logGroupName,
            logStreamNamePrefix: this.logStreamName,
          }));

          const stream = result.logStreams?.find(s => s.logStreamName === this.logStreamName);
          if (stream) {
            this.sequenceToken = stream.uploadSequenceToken;
            // Retry with correct sequence token
            await this.flush();
          }
        } catch (retryError) {
          console.error('Failed to retry log upload:', retryError);
        }
      }
    }
  }

  public async close(): Promise<void> {
    if (this.flushInterval) {
      clearInterval(this.flushInterval);
      this.flushInterval = null;
    }
    await this.flush();
  }

  // Utility methods for common logging patterns
  public logLambdaStart(event: any, context: any): void {
    this.info('Lambda function started', {
      requestId: context.awsRequestId,
      functionName: context.functionName,
      functionVersion: context.functionVersion,
      remainingTimeInMillis: context.getRemainingTimeInMillis(),
      eventType: event.Records ? 'SQS/SNS' : 'API Gateway',
    });
  }

  public logLambdaEnd(context: any, duration: number): void {
    this.info('Lambda function completed', {
      requestId: context.awsRequestId,
      duration,
      remainingTimeInMillis: context.getRemainingTimeInMillis(),
    });
  }

  public logLambdaError(error: Error, context: any): void {
    this.error('Lambda function error', {
      requestId: context.awsRequestId,
      functionName: context.functionName,
    }, error);
  }

  public logFileOperation(
    operation: string,
    fileId: string,
    fileName: string,
    result: 'success' | 'failure',
    context: LogContext = {},
    error?: Error
  ): void {
    this.audit(
      operation,
      `file:${fileId}`,
      result,
      { ...context, fileId, fileName },
      { fileName, error: error?.message }
    );
  }

  public logWorkflowEvent(
    workflowId: string,
    event: string,
    status: string,
    context: LogContext = {}
  ): void {
    this.info(`Workflow ${event}: ${workflowId} - ${status}`, {
      ...context,
      workflowId,
      event,
      status,
    });
  }

  public logBusinessMetric(
    metricName: string,
    value: number,
    dimensions: Record<string, string> = {},
    context: LogContext = {}
  ): void {
    this.metric(metricName, value, 'Count', {
      ...context,
      dimensions,
      namespace: 'MediaWorkflow/Business',
    });
  }
}

// Export singleton instance
export const logger = Logger.getInstance();

// Graceful shutdown handler
process.on('beforeExit', async () => {
  await logger.close();
});

process.on('SIGTERM', async () => {
  await logger.close();
  process.exit(0);
});

process.on('SIGINT', async () => {
  await logger.close();
  process.exit(0);
});