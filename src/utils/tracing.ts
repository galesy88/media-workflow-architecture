import * as AWSXRay from 'aws-xray-sdk-core';
import { Subsegment } from 'aws-xray-sdk-core';

// Configure X-Ray - handle gracefully if not available or mocked
let xrayConfigured = false;
try {
  // Skip X-Ray configuration in test environments
  if (process.env.NODE_ENV !== 'test') {
    if (AWSXRay.config && typeof AWSXRay.config === 'function') {
      AWSXRay.config([
        AWSXRay.plugins?.ECSPlugin,
        AWSXRay.plugins?.EC2Plugin,
      ].filter(Boolean));
      xrayConfigured = true;
    }
  }
} catch (error) {
  // In test environments or when X-Ray is not available, silently ignore
  if (process.env.NODE_ENV !== 'test') {
    console.warn('X-Ray configuration failed, continuing without X-Ray configuration');
  }
}

// Capture AWS SDK calls - handle gracefully if aws-sdk is not available
// Note: AWS SDK v3 uses different capture mechanism
try {
  // Skip AWS SDK capture in test environments
  if (process.env.NODE_ENV !== 'test' && xrayConfigured) {
    // Try to capture AWS SDK v2 if available
    try {
      AWSXRay.captureAWS(require('aws-sdk'));
    } catch (sdkError) {
      // AWS SDK v2 not available, which is expected with v3
      // X-Ray capture for AWS SDK v3 is handled differently via middleware
    }
  }
} catch (error) {
  if (process.env.NODE_ENV !== 'test') {
    console.warn('AWS SDK capture configuration failed, continuing without SDK capture');
  }
}

export interface TraceContext {
  traceId?: string;
  segmentId?: string;
  parentId?: string;
  correlationId?: string;
  userId?: string;
  fileId?: string;
  operation?: string;
  [key: string]: any;
}

export class TracingService {
  private static instance: TracingService;

  private constructor() {}

  public static getInstance(): TracingService {
    if (!TracingService.instance) {
      TracingService.instance = new TracingService();
    }
    return TracingService.instance;
  }

  /**
   * Create a custom subsegment for business operations
   */
  public createSubsegment(name: string, context: TraceContext = {}): Subsegment | null {
    try {
      // In test environments, return a mock subsegment
      if (process.env.NODE_ENV === 'test') {
        return {
          addMetadata: () => {},
          addAnnotation: () => {},
          addError: () => {},
          close: () => {},
          start_time: Date.now(),
          id: 'test-subsegment-id',
          name: name,
          trace_id: 'test-trace-id',
          parent_id: 'test-parent-id'
        } as any;
      }
      
      // Check if X-Ray SDK is properly initialized
      if (!AWSXRay.getSegment || typeof AWSXRay.getSegment !== 'function') {
        return null;
      }
      
      const segment = AWSXRay.getSegment();
      if (!segment) {
        // In environments where X-Ray is not available, return null silently
        return null;
      }

      const subsegment = segment.addNewSubsegment(name);
      
      // Add metadata with error handling
      try {
        subsegment.addMetadata('context', context);
        subsegment.addMetadata('service', 'media-workflow');
        subsegment.addMetadata('timestamp', new Date().toISOString());
      } catch (metadataError) {
        // Continue even if metadata addition fails
      }

      // Add annotations for filtering with error handling
      try {
        if (context.operation) {
          subsegment.addAnnotation('operation', context.operation);
        }
        if (context.fileId) {
          subsegment.addAnnotation('fileId', context.fileId);
        }
        if (context.userId) {
          subsegment.addAnnotation('userId', context.userId);
        }
        if (context.correlationId) {
          subsegment.addAnnotation('correlationId', context.correlationId);
        }
      } catch (annotationError) {
        // Continue even if annotation addition fails
      }

      return subsegment;
    } catch (error) {
      // In test environments or when X-Ray is not available, return mock subsegment
      if (process.env.NODE_ENV === 'test') {
        return {
          addMetadata: () => {},
          addAnnotation: () => {},
          addError: () => {},
          close: () => {},
          start_time: Date.now(),
          id: 'test-subsegment-id',
          name: name,
          trace_id: 'test-trace-id',
          parent_id: 'test-parent-id'
        } as any;
      }
      return null;
    }
  }

  /**
   * Trace a function execution
   */
  public async traceFunction<T>(
    name: string,
    fn: () => Promise<T>,
    context: TraceContext = {}
  ): Promise<T> {
    const subsegment = this.createSubsegment(name, context);
    const startTime = Date.now();
    
    try {
      const result = await fn();
      const duration = Date.now() - startTime;

      if (subsegment) {
        try {
          subsegment.addMetadata('performance', {
            duration,
            success: true,
          });
          if (typeof subsegment.close === 'function') {
            subsegment.close();
          }
        } catch (subsegmentError) {
          // Continue even if subsegment operations fail
        }
      }

      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      
      if (subsegment) {
        try {
          if (typeof subsegment.addError === 'function') {
            subsegment.addError(error as Error);
          }
          subsegment.addMetadata('performance', {
            duration,
            success: false,
            error: (error as Error).message,
          });
          if (typeof subsegment.close === 'function') {
            subsegment.close(error as Error);
          }
        } catch (subsegmentError) {
          // Continue even if subsegment operations fail
        }
      }

      throw error;
    }
  }

  /**
   * Trace a synchronous function execution
   */
  public traceSync<T>(
    name: string,
    fn: () => T,
    context: TraceContext = {}
  ): T {
    const subsegment = this.createSubsegment(name, context);
    const startTime = Date.now();
    
    try {
      const result = fn();
      const duration = Date.now() - startTime;

      if (subsegment) {
        try {
          subsegment.addMetadata('performance', {
            duration,
            success: true,
          });
          if (typeof subsegment.close === 'function') {
            subsegment.close();
          }
        } catch (subsegmentError) {
          // Continue even if subsegment operations fail
        }
      }

      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      
      if (subsegment) {
        try {
          if (typeof subsegment.addError === 'function') {
            subsegment.addError(error as Error);
          }
          subsegment.addMetadata('performance', {
            duration,
            success: false,
            error: (error as Error).message,
          });
          if (typeof subsegment.close === 'function') {
            subsegment.close(error as Error);
          }
        } catch (subsegmentError) {
          // Continue even if subsegment operations fail
        }
      }

      throw error;
    }
  }

  /**
   * Add custom annotation to current segment
   */
  public addAnnotation(key: string, value: string | number | boolean): void {
    try {
      // Skip X-Ray operations in test environment
      if (process.env.NODE_ENV === 'test') {
        return;
      }
      
      // Check if X-Ray SDK is properly initialized
      if (!AWSXRay.getSegment || typeof AWSXRay.getSegment !== 'function') {
        return;
      }
      
      const segment = AWSXRay.getSegment();
      if (segment && typeof segment.addAnnotation === 'function') {
        segment.addAnnotation(key, value);
      }
    } catch (error) {
      // In test environments or when X-Ray is not available, silently ignore
      // console.error('Error adding X-Ray annotation:', error);
    }
  }

  /**
   * Add custom metadata to current segment
   */
  public addMetadata(namespace: string, data: any): void {
    try {
      // Skip X-Ray operations in test environment
      if (process.env.NODE_ENV === 'test') {
        return;
      }
      
      // Check if X-Ray SDK is properly initialized
      if (!AWSXRay.getSegment || typeof AWSXRay.getSegment !== 'function') {
        return;
      }
      
      const segment = AWSXRay.getSegment();
      if (segment && typeof segment.addMetadata === 'function') {
        segment.addMetadata(namespace, data);
      }
    } catch (error) {
      // In test environments or when X-Ray is not available, silently ignore
      // console.error('Error adding X-Ray metadata:', error);
    }
  }

  /**
   * Get current trace ID
   */
  public getTraceId(): string | null {
    try {
      // Return mock trace ID in test environment
      if (process.env.NODE_ENV === 'test') {
        return 'test-trace-id';
      }
      
      // Check if X-Ray SDK is properly initialized
      if (!AWSXRay.getSegment || typeof AWSXRay.getSegment !== 'function') {
        return null;
      }
      
      const segment = AWSXRay.getSegment();
      return segment ? (segment as any).trace_id : null;
    } catch (error) {
      // In test environments or when X-Ray is not available, return null
      return process.env.NODE_ENV === 'test' ? 'test-trace-id' : null;
    }
  }

  /**
   * Get current segment ID
   */
  public getSegmentId(): string | null {
    try {
      // Return mock segment ID in test environment
      if (process.env.NODE_ENV === 'test') {
        return 'test-segment-id';
      }
      
      // Check if X-Ray SDK is properly initialized
      if (!AWSXRay.getSegment || typeof AWSXRay.getSegment !== 'function') {
        return null;
      }
      
      const segment = AWSXRay.getSegment();
      return segment ? segment.id : null;
    } catch (error) {
      // In test environments or when X-Ray is not available, return null
      return process.env.NODE_ENV === 'test' ? 'test-segment-id' : null;
    }
  }

  /**
   * Trace file operations
   */
  public async traceFileOperation<T>(
    operation: string,
    fileId: string,
    fileName: string,
    fn: () => Promise<T>,
    additionalContext: TraceContext = {}
  ): Promise<T> {
    return this.traceFunction(
      `file_${operation}`,
      fn,
      {
        operation,
        fileId,
        fileName,
        ...additionalContext,
      }
    );
  }

  /**
   * Trace workflow operations
   */
  public async traceWorkflowOperation<T>(
    workflowType: string,
    workflowId: string,
    step: string,
    fn: () => Promise<T>,
    additionalContext: TraceContext = {}
  ): Promise<T> {
    return this.traceFunction(
      `workflow_${step}`,
      fn,
      {
        operation: `${workflowType}_${step}`,
        workflowId,
        workflowType,
        step,
        ...additionalContext,
      }
    );
  }

  /**
   * Trace database operations
   */
  public async traceDatabaseOperation<T>(
    operation: string,
    tableName: string,
    key: string,
    fn: () => Promise<T>,
    additionalContext: TraceContext = {}
  ): Promise<T> {
    return this.traceFunction(
      `db_${operation}`,
      fn,
      {
        operation: `database_${operation}`,
        tableName,
        key,
        ...additionalContext,
      }
    );
  }

  /**
   * Trace external service calls
   */
  public async traceExternalCall<T>(
    serviceName: string,
    operation: string,
    fn: () => Promise<T>,
    additionalContext: TraceContext = {}
  ): Promise<T> {
    return this.traceFunction(
      `external_${serviceName}_${operation}`,
      fn,
      {
        operation: `external_${serviceName}_${operation}`,
        serviceName,
        ...additionalContext,
      }
    );
  }

  /**
   * Create a correlation ID for request tracking
   */
  public generateCorrelationId(): string {
    return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`;
  }

  /**
   * Extract trace context from Lambda event
   */
  public extractTraceContext(event: any): TraceContext {
    const context: TraceContext = {};

    // Extract from API Gateway event
    if (event.requestContext) {
      context.correlationId = event.requestContext.requestId;
    }

    // Extract from SQS event
    if (event.Records && event.Records[0] && event.Records[0].messageId) {
      context.correlationId = event.Records[0].messageId;
    }

    // Extract from EventBridge event
    if (event.id) {
      context.correlationId = event.id;
    }

    // Extract file ID from various sources
    if (event.pathParameters && event.pathParameters.fileId) {
      context.fileId = event.pathParameters.fileId;
    }

    if (event.detail && event.detail.fileId) {
      context.fileId = event.detail.fileId;
    }

    // Add trace ID if available
    const traceId = this.getTraceId();
    const segmentId = this.getSegmentId();
    
    if (traceId) {
      context.traceId = traceId;
    }
    if (segmentId) {
      context.segmentId = segmentId;
    }

    return context;
  }

  /**
   * Set up tracing for Lambda handler
   */
  public setupLambdaTracing(handlerName: string, event: any, context?: any): TraceContext {
    const traceContext = this.extractTraceContext(event);
    
    try {
      // Add Lambda-specific annotations
      this.addAnnotation('handler', handlerName);
      
      // Handle undefined context gracefully (e.g., in test environments)
      if (context) {
        if (context.functionName) {
          this.addAnnotation('functionName', context.functionName);
        }
        if (context.functionVersion) {
          this.addAnnotation('functionVersion', context.functionVersion);
        }
      }
      
      if (traceContext.correlationId) {
        this.addAnnotation('correlationId', traceContext.correlationId);
      }
      
      if (traceContext.fileId) {
        this.addAnnotation('fileId', traceContext.fileId);
      }

      // Add Lambda-specific metadata (handle undefined context)
      if (context) {
        this.addMetadata('lambda', {
          functionName: context.functionName || 'unknown-function',
          functionVersion: context.functionVersion || '$LATEST',
          requestId: context.awsRequestId || 'unknown-request-id',
          remainingTimeInMillis: context.getRemainingTimeInMillis ? context.getRemainingTimeInMillis() : 30000,
          memoryLimitInMB: context.memoryLimitInMB || 128,
        });
      } else {
        // Test environment metadata
        this.addMetadata('lambda', {
          functionName: 'test-function',
          functionVersion: '$LATEST',
          requestId: 'test-request-id',
          remainingTimeInMillis: 30000,
          memoryLimitInMB: 128,
          testEnvironment: true,
        });
      }

      // Add event metadata (sanitized)
      this.addMetadata('event', {
        source: event?.source || 'api-gateway',
        eventType: event?.Records ? 'sqs' : 'api-gateway',
        httpMethod: event?.httpMethod,
        resource: event?.resource,
      });
    } catch (error) {
      // Continue even if tracing setup fails
      if (process.env.NODE_ENV !== 'test') {
        console.warn('Lambda tracing setup failed:', error);
      }
    }

    return traceContext;
  }
}

// Export singleton instance
export const tracing = TracingService.getInstance();

// Export X-Ray SDK for direct use if needed
export { AWSXRay };

/**
 * Utility function to create X-Ray middleware for AWS SDK v3 clients
 * This helps with tracing AWS SDK v3 calls since captureAWS doesn't work with v3
 */
export function createXRayMiddleware(serviceName: string) {
  return {
    applyToStack: (clientStack: any) => {
      clientStack.add(
        (next: any) => async (args: any) => {
          // Skip X-Ray middleware in test environments
          if (process.env.NODE_ENV === 'test') {
            return next(args);
          }

          const subsegment = tracing.createSubsegment(`aws_${serviceName}`, {
            operation: `aws_${serviceName}_${args.input?.constructor?.name || 'unknown'}`,
            serviceName,
          });

          try {
            const result = await next(args);
            
            if (subsegment) {
              try {
                subsegment.addMetadata('aws', {
                  service: serviceName,
                  operation: args.input?.constructor?.name || 'unknown',
                  region: args.input?.region || process.env.AWS_REGION,
                });
                if (typeof subsegment.close === 'function') {
                  subsegment.close();
                }
              } catch (subsegmentError) {
                // Continue even if subsegment operations fail
              }
            }
            
            return result;
          } catch (error) {
            if (subsegment) {
              try {
                if (typeof subsegment.addError === 'function') {
                  subsegment.addError(error as Error);
                }
                subsegment.addMetadata('aws', {
                  service: serviceName,
                  operation: args.input?.constructor?.name || 'unknown',
                  region: args.input?.region || process.env.AWS_REGION,
                  error: (error as Error).message,
                });
                if (typeof subsegment.close === 'function') {
                  subsegment.close(error as Error);
                }
              } catch (subsegmentError) {
                // Continue even if subsegment operations fail
              }
            }
            throw error;
          }
        },
        {
          step: 'build',
          name: 'xrayMiddleware',
          priority: 'high',
        }
      );
    },
  };
}

// Utility function to wrap Lambda handlers with tracing
export function withTracing<TEvent, TResult>(
  handlerName: string,
  handler: (event: TEvent, context?: any) => Promise<TResult>
) {
  return async (event: TEvent, context?: any): Promise<TResult> => {
    // Handle undefined context gracefully (e.g., in test environments)
    const traceContext = tracing.setupLambdaTracing(handlerName, event, context);
    
    return tracing.traceFunction(
      `lambda_${handlerName}`,
      () => handler(event, context),
      traceContext
    );
  };
}