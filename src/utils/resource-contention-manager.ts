import { logger } from './logger';
import { rateLimitMiddleware } from './rate-limiter';

export interface ResourceLock {
  id: string;
  resource: string;
  operation: string;
  acquiredAt: number;
  expiresAt: number;
  holder: string;
}

export interface ConcurrencyConfig {
  maxConcurrent: number;
  queueSize: number;
  timeoutMs: number;
  priority?: 'low' | 'normal' | 'high' | 'critical';
}

export interface QueuedOperation {
  id: string;
  operation: () => Promise<any>;
  priority: 'low' | 'normal' | 'high' | 'critical';
  queuedAt: number;
  timeoutMs: number;
  resolve: (value: any) => void;
  reject: (error: any) => void;
}

/**
 * Manages resource contention and concurrent access
 */
export class ResourceContentionManager {
  private locks: Map<string, ResourceLock> = new Map();
  private concurrencyLimits: Map<string, ConcurrencyConfig> = new Map();
  private activeOperations: Map<string, Set<string>> = new Map();
  private operationQueues: Map<string, QueuedOperation[]> = new Map();
  private lockTimeouts: Map<string, NodeJS.Timeout> = new Map();

  constructor() {
    this.initializeResourceLimits();
    
    // Clean up expired locks every 30 seconds
    setInterval(() => this.cleanupExpiredLocks(), 30000);
    
    // Process queued operations every 5 seconds
    setInterval(() => this.processQueues(), 5000);
  }

  private initializeResourceLimits(): void {
    // S3 operations - AWS has high limits but we want to prevent overwhelming
    this.concurrencyLimits.set('s3-read', {
      maxConcurrent: 100,
      queueSize: 200,
      timeoutMs: 30000
    });

    this.concurrencyLimits.set('s3-write', {
      maxConcurrent: 50,
      queueSize: 100,
      timeoutMs: 60000
    });

    // DynamoDB operations - more conservative due to provisioned capacity
    this.concurrencyLimits.set('dynamodb-read', {
      maxConcurrent: 25,
      queueSize: 50,
      timeoutMs: 10000
    });

    this.concurrencyLimits.set('dynamodb-write', {
      maxConcurrent: 15,
      queueSize: 30,
      timeoutMs: 15000
    });

    // EventBridge operations
    this.concurrencyLimits.set('eventbridge-publish', {
      maxConcurrent: 20,
      queueSize: 40,
      timeoutMs: 10000
    });

    // Media processing operations - CPU intensive
    this.concurrencyLimits.set('media-processing-process', {
      maxConcurrent: 5, // Limit concurrent processing to prevent memory issues
      queueSize: 20,
      timeoutMs: 300000 // 5 minutes for processing
    });

    // File upload operations
    this.concurrencyLimits.set('file-upload-direct_upload', {
      maxConcurrent: 10,
      queueSize: 25,
      timeoutMs: 120000 // 2 minutes for uploads
    });

    // Add mapping for common resource patterns
    this.concurrencyLimits.set('upload-direct_upload', {
      maxConcurrent: 10,
      queueSize: 25,
      timeoutMs: 120000
    });
  }

  /**
   * Execute operation with concurrency control
   */
  async executeWithConcurrencyControl<T>(
    resource: string,
    operation: string,
    operationFn: () => Promise<T>,
    options: {
      priority?: 'low' | 'normal' | 'high' | 'critical';
      timeoutMs?: number;
      sourceIp?: string;
      userId?: string;
    } = {}
  ): Promise<T> {
    const operationId = `${resource}-${operation}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const resourceKey = `${resource}-${operation}`;
    
    // Check rate limits first
    const rateLimitResult = await rateLimitMiddleware.checkRateLimit(
      resource,
      operation,
      options.sourceIp,
      options.userId
    );

    if (!rateLimitResult.allowed) {
      const error = rateLimitMiddleware.createRateLimitError(rateLimitResult, resource);
      logger.warn('Operation blocked by rate limit', {
        operationId,
        resource,
        operation,
        retryAfter: rateLimitResult.retryAfter
      });
      throw error;
    }

    const config = this.concurrencyLimits.get(resourceKey);
    if (!config) {
      // No concurrency limit configured, execute directly
      logger.debug('No concurrency limit configured, executing directly', {
        operationId,
        resource,
        operation
      });
      return await operationFn();
    }

    // Check if we can execute immediately
    const activeOps = this.activeOperations.get(resourceKey) || new Set();
    
    if (activeOps.size < config.maxConcurrent) {
      return await this.executeImmediately(operationId, resourceKey, operationFn, config);
    }

    // Need to queue the operation
    return await this.queueOperation(operationId, resourceKey, operationFn, options, config);
  }

  private async executeImmediately<T>(
    operationId: string,
    resourceKey: string,
    operationFn: () => Promise<T>,
    config: ConcurrencyConfig
  ): Promise<T> {
    // Add to active operations
    let activeOps = this.activeOperations.get(resourceKey);
    if (!activeOps) {
      activeOps = new Set();
      this.activeOperations.set(resourceKey, activeOps);
    }
    activeOps.add(operationId);

    logger.debug('Executing operation immediately', {
      operationId,
      resourceKey,
      activeConcurrency: activeOps.size,
      maxConcurrent: config.maxConcurrent
    });

    let timeoutHandle: NodeJS.Timeout | undefined;

    try {
      // Set timeout
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          const error = new Error(`Operation timeout after ${config.timeoutMs}ms`);
          (error as any).code = 'OPERATION_TIMEOUT';
          reject(error);
        }, config.timeoutMs);
      });

      // Execute with timeout
      const result = await Promise.race([
        operationFn(),
        timeoutPromise
      ]);

      // Clear timeout if operation completed successfully
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }

      logger.debug('Operation completed successfully', {
        operationId,
        resourceKey
      });

      return result;

    } catch (error) {
      // Clear timeout on error
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
        timeoutHandle = undefined;
      }

      logger.error('Operation failed', {
        operationId,
        resourceKey,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;

    } finally {
      // Clean up
      activeOps.delete(operationId);
      
      // Process next queued operation
      setImmediate(() => this.processNextInQueue(resourceKey));
    }
  }

  private async queueOperation<T>(
    operationId: string,
    resourceKey: string,
    operationFn: () => Promise<T>,
    options: {
      priority?: 'low' | 'normal' | 'high' | 'critical';
      timeoutMs?: number;
    },
    config: ConcurrencyConfig
  ): Promise<T> {
    const queue = this.operationQueues.get(resourceKey) || [];
    
    // Check queue size limit
    if (queue.length >= config.queueSize) {
      const error = new Error(`Queue full for resource ${resourceKey}. Current size: ${queue.length}, max: ${config.queueSize}`);
      (error as any).statusCode = 503;
      (error as any).code = 'QUEUE_FULL';
      logger.warn('Queue full, rejecting operation', {
        operationId,
        resourceKey,
        queueSize: queue.length,
        maxQueueSize: config.queueSize
      });
      throw error;
    }

    return new Promise<T>((resolve, reject) => {
      const queuedOperation: QueuedOperation = {
        id: operationId,
        operation: operationFn,
        priority: options.priority || 'normal',
        queuedAt: Date.now(),
        timeoutMs: options.timeoutMs || config.timeoutMs,
        resolve,
        reject
      };

      // Insert based on priority
      this.insertByPriority(queue, queuedOperation);
      this.operationQueues.set(resourceKey, queue);

      logger.debug('Operation queued', {
        operationId,
        resourceKey,
        priority: queuedOperation.priority,
        queuePosition: queue.indexOf(queuedOperation),
        queueSize: queue.length
      });

      // Set timeout for queued operation
      const timeout = setTimeout(() => {
        const index = queue.indexOf(queuedOperation);
        if (index !== -1) {
          queue.splice(index, 1);
          const timeoutError = new Error(`Queued operation timeout after ${queuedOperation.timeoutMs}ms`);
          (timeoutError as any).code = 'QUEUE_TIMEOUT';
          reject(timeoutError);
        }
      }, queuedOperation.timeoutMs);

      this.lockTimeouts.set(operationId, timeout);
    });
  }

  private insertByPriority(queue: QueuedOperation[], operation: QueuedOperation): void {
    const priorityOrder = { critical: 4, high: 3, normal: 2, low: 1 };
    const operationPriority = priorityOrder[operation.priority];

    // Find the correct insertion point
    let insertIndex = queue.length; // Default to end of queue
    
    for (let i = 0; i < queue.length; i++) {
      const queuedPriority = priorityOrder[queue[i].priority];
      
      // Insert before the first operation with lower priority
      if (operationPriority > queuedPriority) {
        insertIndex = i;
        break;
      }
      // If same priority, continue to maintain FIFO order within same priority
    }

    queue.splice(insertIndex, 0, operation);
    
    logger.debug('Operation inserted in queue with priority ordering', {
      operationId: operation.id,
      priority: operation.priority,
      priorityValue: operationPriority,
      insertIndex,
      queueLength: queue.length
    });
  }

  private processNextInQueue(resourceKey: string): void {
    const queue = this.operationQueues.get(resourceKey);
    if (!queue || queue.length === 0) {
      return;
    }

    const config = this.concurrencyLimits.get(resourceKey);
    if (!config) {
      return;
    }

    const activeOps = this.activeOperations.get(resourceKey) || new Set();
    if (activeOps.size >= config.maxConcurrent) {
      return; // Still at capacity
    }

    const nextOperation = queue.shift();
    if (!nextOperation) {
      return;
    }

    // Clear timeout for queued operation
    const timeout = this.lockTimeouts.get(nextOperation.id);
    if (timeout) {
      clearTimeout(timeout);
      this.lockTimeouts.delete(nextOperation.id);
    }

    logger.debug('Processing next queued operation', {
      operationId: nextOperation.id,
      resourceKey,
      queuedFor: Date.now() - nextOperation.queuedAt,
      remainingInQueue: queue.length
    });

    // Execute the operation
    this.executeImmediately(nextOperation.id, resourceKey, nextOperation.operation, config)
      .then(nextOperation.resolve)
      .catch(nextOperation.reject);
  }

  private processQueues(): void {
    // Process all queues that have pending operations
    for (const [resourceKey, queue] of this.operationQueues.entries()) {
      if (queue.length > 0) {
        const config = this.concurrencyLimits.get(resourceKey);
        if (config) {
          const activeOps = this.activeOperations.get(resourceKey) || new Set();
          // Process multiple operations if we have capacity
          while (queue.length > 0 && activeOps.size < config.maxConcurrent) {
            this.processNextInQueue(resourceKey);
            // Update activeOps reference after processing
            const updatedActiveOps = this.activeOperations.get(resourceKey) || new Set();
            if (updatedActiveOps.size >= config.maxConcurrent) {
              break;
            }
          }
        }
      }
    }
  }

  private cleanupExpiredLocks(): void {
    const now = Date.now();
    const expiredLocks: string[] = [];

    this.locks.forEach((lock, lockId) => {
      if (lock.expiresAt < now) {
        expiredLocks.push(lockId);
      }
    });

    expiredLocks.forEach(lockId => {
      this.locks.delete(lockId);
      logger.debug('Cleaned up expired lock', { lockId });
    });

    // Clean up expired timeouts and check for orphaned operations
    const expiredTimeouts: string[] = [];
    this.lockTimeouts.forEach((timeout, operationId) => {
      // Check if operation is still active in any resource
      let isActive = false;
      this.activeOperations.forEach(activeOps => {
        if (activeOps.has(operationId)) {
          isActive = true;
        }
      });

      // Check if operation is still queued
      let isQueued = false;
      this.operationQueues.forEach(queue => {
        if (queue.some(op => op.id === operationId)) {
          isQueued = true;
        }
      });

      if (!isActive && !isQueued) {
        clearTimeout(timeout);
        expiredTimeouts.push(operationId);
      }
    });

    expiredTimeouts.forEach(operationId => {
      this.lockTimeouts.delete(operationId);
    });

    if (expiredTimeouts.length > 0) {
      logger.debug('Cleaned up expired operation timeouts', { 
        count: expiredTimeouts.length 
      });
    }
  }

  /**
   * Get current resource utilization stats
   */
  getResourceStats(): Record<string, any> {
    const stats: Record<string, any> = {};

    this.concurrencyLimits.forEach((config, resourceKey) => {
      const activeOps = this.activeOperations.get(resourceKey) || new Set();
      const queue = this.operationQueues.get(resourceKey) || [];

      stats[resourceKey] = {
        maxConcurrent: config.maxConcurrent,
        activeConcurrent: activeOps.size,
        utilizationPercent: Math.round((activeOps.size / config.maxConcurrent) * 100),
        queueSize: queue.length,
        maxQueueSize: config.queueSize,
        queueUtilizationPercent: Math.round((queue.length / config.queueSize) * 100),
        timeoutMs: config.timeoutMs
      };
    });

    // Also include stats for any active operations that might not have explicit limits
    this.activeOperations.forEach((activeOps, resourceKey) => {
      if (!stats[resourceKey]) {
        const queue = this.operationQueues.get(resourceKey) || [];
        stats[resourceKey] = {
          maxConcurrent: Infinity,
          activeConcurrent: activeOps.size,
          utilizationPercent: 0,
          queueSize: queue.length,
          maxQueueSize: Infinity,
          queueUtilizationPercent: 0,
          timeoutMs: 30000 // Default timeout
        };
      }
    });

    return stats;
  }

  /**
   * Force release all locks for a resource (emergency use)
   */
  forceReleaseResource(resourceKey: string): void {
    const activeOps = this.activeOperations.get(resourceKey);
    if (activeOps) {
      activeOps.clear();
    }

    const queue = this.operationQueues.get(resourceKey);
    if (queue) {
      // Reject all queued operations
      queue.forEach(op => {
        const timeout = this.lockTimeouts.get(op.id);
        if (timeout) {
          clearTimeout(timeout);
          this.lockTimeouts.delete(op.id);
        }
        const error = new Error(`Resource ${resourceKey} force released`);
        (error as any).code = 'RESOURCE_FORCE_RELEASED';
        op.reject(error);
      });
      queue.length = 0;
    }

    // Clear any remaining timeouts for this resource
    this.lockTimeouts.forEach((timeout, operationId) => {
      if (operationId.startsWith(resourceKey)) {
        clearTimeout(timeout);
        this.lockTimeouts.delete(operationId);
      }
    });

    logger.warn('Force released resource', { resourceKey });
  }

  /**
   * Update concurrency limits dynamically
   */
  updateConcurrencyLimit(resourceKey: string, newConfig: Partial<ConcurrencyConfig>): void {
    const currentConfig = this.concurrencyLimits.get(resourceKey);
    if (currentConfig) {
      const updatedConfig = { ...currentConfig, ...newConfig };
      this.concurrencyLimits.set(resourceKey, updatedConfig);
      
      logger.info('Updated concurrency limit', {
        resourceKey,
        oldConfig: currentConfig,
        newConfig: updatedConfig
      });

      // Process queue in case we increased limits
      setImmediate(() => this.processNextInQueue(resourceKey));
    }
  }
}

// Global resource contention manager instance
export const resourceContentionManager = new ResourceContentionManager();