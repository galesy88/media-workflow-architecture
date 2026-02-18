import { logger } from './logger';

export enum CircuitBreakerState {
  CLOSED = 'CLOSED',
  OPEN = 'OPEN',
  HALF_OPEN = 'HALF_OPEN'
}

export interface CircuitBreakerConfig {
  failureThreshold: number;
  recoveryTimeout: number;
  monitoringPeriod: number;
  expectedErrors?: string[];
  name: string;
}

export interface CircuitBreakerMetrics {
  totalRequests: number;
  failedRequests: number;
  successfulRequests: number;
  lastFailureTime?: number;
  lastSuccessTime?: number;
  state: CircuitBreakerState;
  stateChangedAt: number;
  monitoringWindowStart: number;  // Track when current monitoring window started
}

export class CircuitBreaker {
  private config: CircuitBreakerConfig;
  private metrics: CircuitBreakerMetrics;
  private stateChangeCallbacks: Array<(state: CircuitBreakerState, metrics: CircuitBreakerMetrics) => void> = [];

  constructor(config: CircuitBreakerConfig) {
    this.config = {
      ...config,
      failureThreshold: config.failureThreshold ?? 5,
      recoveryTimeout: config.recoveryTimeout ?? 60000, // 1 minute
      monitoringPeriod: config.monitoringPeriod ?? 300000, // 5 minutes
      expectedErrors: config.expectedErrors ?? []
    };

    this.metrics = {
      totalRequests: 0,
      failedRequests: 0,
      successfulRequests: 0,
      state: CircuitBreakerState.CLOSED,
      stateChangedAt: Date.now(),
      monitoringWindowStart: Date.now()
    };

    logger.info('Circuit breaker initialized', {
      name: this.config.name,
      config: this.config
    });
  }

  async execute<T>(operation: () => Promise<T>, fallback?: () => Promise<T>): Promise<T> {
    if (this.shouldReject()) {
      logger.warn('Circuit breaker is OPEN, rejecting request', {
        name: this.config.name,
        state: this.metrics.state
      });

      if (fallback) {
        logger.info('Executing fallback operation', { name: this.config.name });
        return await fallback();
      }

      throw new CircuitBreakerOpenError(
        `Circuit breaker ${this.config.name} is OPEN. Service may be unavailable.`
      );
    }

    const startTime = Date.now();
    
    try {
      const result = await operation();
      this.onSuccess(Date.now() - startTime);
      return result;
    } catch (error) {
      this.onFailure(error, Date.now() - startTime);
      throw error;
    }
  }

  private shouldReject(): boolean {
    const now = Date.now();

    // Clean up old metrics
    this.cleanupOldMetrics(now);

    switch (this.metrics.state) {
      case CircuitBreakerState.CLOSED:
        return false;

      case CircuitBreakerState.OPEN:
        // Check if recovery timeout has passed
        if (now - this.metrics.stateChangedAt >= this.config.recoveryTimeout) {
          this.changeState(CircuitBreakerState.HALF_OPEN);
          return false;
        }
        return true;

      case CircuitBreakerState.HALF_OPEN:
        // Allow one request to test if service has recovered
        return false;

      default:
        return false;
    }
  }

  private onSuccess(responseTime: number): void {
    this.metrics.totalRequests++;
    this.metrics.successfulRequests++;
    this.metrics.lastSuccessTime = Date.now();

    logger.debug('Circuit breaker operation succeeded', {
      name: this.config.name,
      responseTime,
      state: this.metrics.state
    });

    // If we're in HALF_OPEN state and got a success, close the circuit
    if (this.metrics.state === CircuitBreakerState.HALF_OPEN) {
      this.changeState(CircuitBreakerState.CLOSED);
      this.resetMetrics();
    }
  }

  private onFailure(error: any, responseTime: number): void {
    this.metrics.totalRequests++;
    this.metrics.failedRequests++;
    this.metrics.lastFailureTime = Date.now();

    const isExpectedError = this.isExpectedError(error);

    logger.warn('Circuit breaker operation failed', {
      name: this.config.name,
      error: error instanceof Error ? error.message : String(error),
      responseTime,
      state: this.metrics.state,
      isExpectedError,
      failureRate: this.getFailureRate()
    });

    // Don't count expected errors towards circuit breaker state
    if (isExpectedError) {
      return;
    }

    // If we're in HALF_OPEN state and got a failure, open the circuit
    if (this.metrics.state === CircuitBreakerState.HALF_OPEN) {
      this.changeState(CircuitBreakerState.OPEN);
      return;
    }

    // Check if we should open the circuit
    if (this.metrics.state === CircuitBreakerState.CLOSED && this.shouldOpenCircuit()) {
      this.changeState(CircuitBreakerState.OPEN);
    }
  }

  private shouldOpenCircuit(): boolean {
    // Circuit should open when failure count reaches threshold
    // This matches the design spec: "X failures in Y seconds"
    return this.metrics.failedRequests >= this.config.failureThreshold;
  }

  private getFailureRate(): number {
    if (this.metrics.totalRequests === 0) {
      return 0;
    }
    return this.metrics.failedRequests / this.metrics.totalRequests;
  }

  private isExpectedError(error: any): boolean {
    if (!this.config.expectedErrors || this.config.expectedErrors.length === 0) {
      return false;
    }

    const errorMessage = error instanceof Error ? error.message : String(error);
    const errorName = error instanceof Error ? error.constructor.name : 'Unknown';
    const errorCode = error?.name || error?.$metadata?.httpStatusCode || '';

    return this.config.expectedErrors.some(expectedError => 
      errorMessage.includes(expectedError) || 
      errorName.includes(expectedError) ||
      errorCode.includes(expectedError)
    );
  }

  private changeState(newState: CircuitBreakerState): void {
    const oldState = this.metrics.state;
    this.metrics.state = newState;
    this.metrics.stateChangedAt = Date.now();

    logger.info('Circuit breaker state changed', {
      name: this.config.name,
      oldState,
      newState,
      metrics: this.getMetrics()
    });

    // Notify callbacks
    this.stateChangeCallbacks.forEach(callback => {
      try {
        callback(newState, this.getMetrics());
      } catch (error) {
        logger.error('Error in circuit breaker state change callback', {
          name: this.config.name,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    });
  }

  private cleanupOldMetrics(now: number): void {
    // Reset metrics if monitoring period has passed since window started
    // This ensures we only count failures within the monitoring window
    if (now - this.metrics.monitoringWindowStart > this.config.monitoringPeriod) {
      this.resetMetrics();
      this.metrics.monitoringWindowStart = now;
    }
  }

  private resetMetrics(): void {
    this.metrics.totalRequests = 0;
    this.metrics.failedRequests = 0;
    this.metrics.successfulRequests = 0;
    this.metrics.lastFailureTime = undefined;
    this.metrics.lastSuccessTime = undefined;
    // Note: monitoringWindowStart is updated separately in cleanupOldMetrics
  }

  public getMetrics(): CircuitBreakerMetrics {
    return { ...this.metrics };
  }

  public getState(): CircuitBreakerState {
    return this.metrics.state;
  }

  public onStateChange(callback: (state: CircuitBreakerState, metrics: CircuitBreakerMetrics) => void): void {
    this.stateChangeCallbacks.push(callback);
  }

  public forceOpen(): void {
    this.changeState(CircuitBreakerState.OPEN);
  }

  public forceClose(): void {
    this.changeState(CircuitBreakerState.CLOSED);
    this.resetMetrics();
  }

  public forceHalfOpen(): void {
    this.changeState(CircuitBreakerState.HALF_OPEN);
  }
}

export class CircuitBreakerOpenError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CircuitBreakerOpenError';
  }
}

// Circuit breaker registry for managing multiple circuit breakers
export class CircuitBreakerRegistry {
  private static instance: CircuitBreakerRegistry;
  private circuitBreakers: Map<string, CircuitBreaker> = new Map();

  private constructor() {}

  public static getInstance(): CircuitBreakerRegistry {
    if (!CircuitBreakerRegistry.instance) {
      CircuitBreakerRegistry.instance = new CircuitBreakerRegistry();
    }
    return CircuitBreakerRegistry.instance;
  }

  public getOrCreate(name: string, config?: Partial<CircuitBreakerConfig>): CircuitBreaker {
    if (!this.circuitBreakers.has(name)) {
      const fullConfig: CircuitBreakerConfig = {
        name,
        failureThreshold: 5,
        recoveryTimeout: 60000,
        monitoringPeriod: 300000,
        expectedErrors: [],
        ...config
      };

      this.circuitBreakers.set(name, new CircuitBreaker(fullConfig));
    }

    return this.circuitBreakers.get(name)!;
  }

  public get(name: string): CircuitBreaker | undefined {
    return this.circuitBreakers.get(name);
  }

  public getAllMetrics(): Record<string, CircuitBreakerMetrics> {
    const metrics: Record<string, CircuitBreakerMetrics> = {};
    
    this.circuitBreakers.forEach((breaker, name) => {
      metrics[name] = breaker.getMetrics();
    });

    return metrics;
  }

  public remove(name: string): boolean {
    return this.circuitBreakers.delete(name);
  }

  public clear(): void {
    this.circuitBreakers.clear();
  }

  public reset(): void {
    // Reset all circuit breakers to closed state
    this.circuitBreakers.forEach(breaker => {
      breaker.forceClose();
    });
  }
}

// Utility function to create common circuit breaker configurations
export const createCircuitBreakerConfigs = () => ({
  // AWS service circuit breakers - matching design document specifications
  's3-operations': {
    name: 's3-operations',
    failureThreshold: 5,        // 5 failures before opening
    recoveryTimeout: 30000,     // 30 seconds recovery timeout
    monitoringPeriod: 60000,    // 60 seconds monitoring window
    expectedErrors: ['NoSuchKey', 'AccessDenied', 'InvalidObjectState', 'NotFound']
  },
  
  's3': {
    name: 's3-operations',
    failureThreshold: 5,        // 5 failures before opening
    recoveryTimeout: 30000,     // 30 seconds recovery timeout
    monitoringPeriod: 60000,    // 60 seconds monitoring window
    expectedErrors: ['NoSuchKey', 'AccessDenied', 'InvalidObjectState', 'NotFound']
  },
  
  'dynamodb-operations': {
    name: 'dynamodb-operations',
    failureThreshold: 3,        // 3 failures before opening
    recoveryTimeout: 15000,     // 15 seconds recovery timeout (design says 15s, not 60s)
    monitoringPeriod: 30000,    // 30 seconds monitoring window
    expectedErrors: ['ConditionalCheckFailedException', 'ItemCollectionSizeLimitExceededException', 'ValidationException']
  },
  
  'dynamodb': {
    name: 'dynamodb-operations',
    failureThreshold: 3,        // 3 failures before opening
    recoveryTimeout: 15000,     // 15 seconds recovery timeout
    monitoringPeriod: 30000,    // 30 seconds monitoring window
    expectedErrors: ['ConditionalCheckFailedException', 'ItemCollectionSizeLimitExceededException', 'ValidationException']
  },
  
  'rekognition-operations': {
    name: 'rekognition-operations',
    failureThreshold: 10,       // 10 failures before opening
    recoveryTimeout: 60000,     // 60 seconds (1 minute) recovery timeout
    monitoringPeriod: 300000,   // 300 seconds (5 minutes) monitoring window
    expectedErrors: ['InvalidImageFormatException', 'ImageTooLargeException', 'InvalidParameterException']
  },
  
  'rekognition': {
    name: 'rekognition-operations',
    failureThreshold: 10,       // 10 failures before opening
    recoveryTimeout: 60000,     // 60 seconds recovery timeout
    monitoringPeriod: 300000,   // 300 seconds monitoring window
    expectedErrors: ['InvalidImageFormatException', 'ImageTooLargeException', 'InvalidParameterException']
  },
  
  'textract-operations': {
    name: 'textract-operations',
    failureThreshold: 10,       // 10 failures before opening (same as Rekognition)
    recoveryTimeout: 60000,     // 60 seconds recovery timeout
    monitoringPeriod: 300000,   // 300 seconds monitoring window
    expectedErrors: ['UnsupportedDocumentException', 'DocumentTooLargeException', 'InvalidParameterException']
  },
  
  'textract': {
    name: 'textract-operations',
    failureThreshold: 10,       // 10 failures before opening
    recoveryTimeout: 60000,     // 60 seconds recovery timeout
    monitoringPeriod: 300000,   // 300 seconds monitoring window
    expectedErrors: ['UnsupportedDocumentException', 'DocumentTooLargeException', 'InvalidParameterException']
  },
  
  'eventbridge-operations': {
    name: 'eventbridge-operations',
    failureThreshold: 5,        // 5 failures before opening
    recoveryTimeout: 30000,     // 30 seconds recovery timeout
    monitoringPeriod: 60000,    // 60 seconds monitoring window
    expectedErrors: ['InvalidParameterException']
  },
  
  'eventbridge': {
    name: 'eventbridge-operations',
    failureThreshold: 5,        // 5 failures before opening
    recoveryTimeout: 30000,     // 30 seconds recovery timeout
    monitoringPeriod: 60000,    // 60 seconds monitoring window
    expectedErrors: ['InvalidParameterException']
  },
  
  'sns-operations': {
    name: 'sns-operations',
    failureThreshold: 5,        // 5 failures before opening
    recoveryTimeout: 30000,     // 30 seconds recovery timeout
    monitoringPeriod: 60000,    // 60 seconds monitoring window
    expectedErrors: ['InvalidParameter', 'InvalidParameterValue']
  },
  
  'sns': {
    name: 'sns-operations',
    failureThreshold: 5,        // 5 failures before opening
    recoveryTimeout: 30000,     // 30 seconds recovery timeout
    monitoringPeriod: 60000,    // 60 seconds monitoring window
    expectedErrors: ['InvalidParameter', 'InvalidParameterValue']
  }
});