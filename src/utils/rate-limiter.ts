import { logger } from './logger';

export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  burstLimit?: number;
  burstWindowMs?: number;
  keyGenerator?: (context: any) => string;
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetTime: number;
  retryAfter?: number;
}

export interface RequestContext {
  sourceIp?: string;
  userId?: string;
  operation?: string;
  resource?: string;
}

/**
 * Token bucket rate limiter with burst support
 */
export class TokenBucketRateLimiter {
  private buckets: Map<string, TokenBucket> = new Map();
  private config: RateLimitConfig;

  constructor(config: RateLimitConfig) {
    this.config = {
      windowMs: config.windowMs || 60000, // 1 minute default
      maxRequests: config.maxRequests || 100, // 100 requests per minute default
      burstLimit: config.burstLimit || Math.floor((config.maxRequests || 100) * 0.2), // 20% of max for burst
      burstWindowMs: config.burstWindowMs || 10000, // 10 seconds for burst window
      keyGenerator: config.keyGenerator || ((ctx: any) => ctx.sourceIp || 'default')
    };

    // Clean up old buckets every 5 minutes
    setInterval(() => this.cleanup(), 5 * 60 * 1000);
  }

  async checkLimit(context: RequestContext): Promise<RateLimitResult> {
    const key = this.config.keyGenerator!(context);
    const now = Date.now();
    
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = new TokenBucket(this.config, now);
      this.buckets.set(key, bucket);
    }

    const result = bucket.consume(now);
    
    logger.debug('Rate limit check', {
      key,
      allowed: result.allowed,
      remaining: result.remaining,
      resetTime: result.resetTime,
      operation: context.operation,
      resource: context.resource
    });

    if (!result.allowed) {
      logger.warn('Rate limit exceeded', {
        key,
        operation: context.operation,
        resource: context.resource,
        retryAfter: result.retryAfter
      });
    }

    return result;
  }

  private cleanup(): void {
    const now = Date.now();
    const expiredKeys: string[] = [];

    this.buckets.forEach((bucket, key) => {
      if (bucket.isExpired(now)) {
        expiredKeys.push(key);
      }
    });

    expiredKeys.forEach(key => {
      this.buckets.delete(key);
    });

    if (expiredKeys.length > 0) {
      logger.debug('Cleaned up expired rate limit buckets', {
        count: expiredKeys.length
      });
    }
  }

  getStats(): { totalBuckets: number; activeBuckets: number } {
    const now = Date.now();
    let activeBuckets = 0;

    this.buckets.forEach(bucket => {
      if (!bucket.isExpired(now)) {
        activeBuckets++;
      }
    });

    return {
      totalBuckets: this.buckets.size,
      activeBuckets
    };
  }
}

class TokenBucket {
  private tokens: number;
  private lastRefill: number;
  private burstTokens: number;
  private lastBurstRefill: number;
  private config: RateLimitConfig;

  constructor(config: RateLimitConfig, now: number) {
    this.config = config;
    this.tokens = config.maxRequests;
    this.burstTokens = config.burstLimit || 0;
    this.lastRefill = now;
    this.lastBurstRefill = now;
  }

  consume(now: number): RateLimitResult {
    this.refill(now);

    // Check burst limit first (more restrictive)
    if (this.burstTokens <= 0) {
      const burstResetTime = this.lastBurstRefill + this.config.burstWindowMs!;
      const retryAfter = Math.ceil((burstResetTime - now) / 1000);
      
      return {
        allowed: false,
        remaining: 0,
        resetTime: burstResetTime,
        retryAfter: retryAfter > 0 ? retryAfter : 1
      };
    }

    // Check regular limit
    if (this.tokens <= 0) {
      const resetTime = this.lastRefill + this.config.windowMs;
      const retryAfter = Math.ceil((resetTime - now) / 1000);
      
      return {
        allowed: false,
        remaining: 0,
        resetTime,
        retryAfter: retryAfter > 0 ? retryAfter : 1
      };
    }

    // Consume tokens
    this.tokens--;
    this.burstTokens--;

    return {
      allowed: true,
      remaining: Math.min(this.tokens, this.burstTokens),
      resetTime: this.lastRefill + this.config.windowMs
    };
  }

  private refill(now: number): void {
    // Refill regular tokens
    const timeSinceLastRefill = now - this.lastRefill;
    if (timeSinceLastRefill >= this.config.windowMs) {
      this.tokens = this.config.maxRequests;
      this.lastRefill = now;
    }

    // Refill burst tokens
    const timeSinceLastBurstRefill = now - this.lastBurstRefill;
    if (timeSinceLastBurstRefill >= this.config.burstWindowMs!) {
      this.burstTokens = this.config.burstLimit!;
      this.lastBurstRefill = now;
    }
  }

  isExpired(now: number): boolean {
    const maxAge = Math.max(this.config.windowMs, this.config.burstWindowMs!) * 2;
    return (now - this.lastRefill) > maxAge && (now - this.lastBurstRefill) > maxAge;
  }
}

/**
 * Sliding window rate limiter
 */
export class SlidingWindowRateLimiter {
  private windows: Map<string, SlidingWindow> = new Map();
  private config: RateLimitConfig;

  constructor(config: RateLimitConfig) {
    this.config = {
      windowMs: config.windowMs || 60000, // 1 minute default
      maxRequests: config.maxRequests || 100, // 100 requests per minute default
      keyGenerator: config.keyGenerator || ((ctx: any) => ctx.sourceIp || 'default')
    };

    // Clean up old windows every 5 minutes
    setInterval(() => this.cleanup(), 5 * 60 * 1000);
  }

  async checkLimit(context: RequestContext): Promise<RateLimitResult> {
    const key = this.config.keyGenerator!(context);
    const now = Date.now();
    
    let window = this.windows.get(key);
    if (!window) {
      window = new SlidingWindow(this.config.windowMs, this.config.maxRequests);
      this.windows.set(key, window);
    }

    const result = window.checkAndAdd(now);
    
    logger.debug('Sliding window rate limit check', {
      key,
      allowed: result.allowed,
      remaining: result.remaining,
      resetTime: result.resetTime,
      operation: context.operation,
      resource: context.resource
    });

    if (!result.allowed) {
      logger.warn('Sliding window rate limit exceeded', {
        key,
        operation: context.operation,
        resource: context.resource,
        retryAfter: result.retryAfter
      });
    }

    return result;
  }

  private cleanup(): void {
    const now = Date.now();
    const expiredKeys: string[] = [];

    this.windows.forEach((window, key) => {
      if (window.isExpired(now)) {
        expiredKeys.push(key);
      }
    });

    expiredKeys.forEach(key => {
      this.windows.delete(key);
    });

    if (expiredKeys.length > 0) {
      logger.debug('Cleaned up expired sliding windows', {
        count: expiredKeys.length
      });
    }
  }
}

class SlidingWindow {
  private requests: number[] = [];
  private windowMs: number;
  private maxRequests: number;

  constructor(windowMs: number, maxRequests: number) {
    this.windowMs = windowMs;
    this.maxRequests = maxRequests;
  }

  checkAndAdd(now: number): RateLimitResult {
    // Remove old requests outside the window
    const windowStart = now - this.windowMs;
    this.requests = this.requests.filter(timestamp => timestamp > windowStart);

    const currentCount = this.requests.length;
    
    if (currentCount >= this.maxRequests) {
      const oldestRequest = this.requests[0];
      const resetTime = oldestRequest + this.windowMs;
      const retryAfter = Math.ceil((resetTime - now) / 1000);
      
      return {
        allowed: false,
        remaining: 0,
        resetTime,
        retryAfter: retryAfter > 0 ? retryAfter : 1
      };
    }

    // Add current request
    this.requests.push(now);
    
    return {
      allowed: true,
      remaining: this.maxRequests - currentCount - 1,
      resetTime: now + this.windowMs
    };
  }

  isExpired(now: number): boolean {
    if (this.requests.length === 0) {
      return true;
    }
    
    const latestRequest = Math.max(...this.requests);
    return (now - latestRequest) > (this.windowMs * 2);
  }
}

/**
 * Resource-specific rate limiters
 */
export class ResourceRateLimitManager {
  private limiters: Map<string, TokenBucketRateLimiter> = new Map();

  constructor() {
    this.initializeResourceLimiters();
  }

  private initializeResourceLimiters(): void {
    // S3 operations rate limiter
    this.limiters.set('s3', new TokenBucketRateLimiter({
      windowMs: 60000, // 1 minute
      maxRequests: 3500, // AWS S3 default limit
      burstLimit: 100, // Allow 100 requests in burst
      burstWindowMs: 10000, // 10 second burst window
      keyGenerator: (ctx) => `s3:${ctx.operation}:${ctx.sourceIp || 'default'}`
    }));

    // DynamoDB operations rate limiter
    this.limiters.set('dynamodb', new TokenBucketRateLimiter({
      windowMs: 60000, // 1 minute
      maxRequests: 1000, // Conservative limit
      burstLimit: 50, // Allow 50 requests in burst
      burstWindowMs: 10000, // 10 second burst window
      keyGenerator: (ctx) => `dynamodb:${ctx.operation}:${ctx.sourceIp || 'default'}`
    }));

    // EventBridge operations rate limiter
    this.limiters.set('eventbridge', new TokenBucketRateLimiter({
      windowMs: 60000, // 1 minute
      maxRequests: 2400, // AWS EventBridge limit
      burstLimit: 100, // Allow 100 requests in burst
      burstWindowMs: 10000, // 10 second burst window
      keyGenerator: (ctx) => `eventbridge:${ctx.operation}:${ctx.sourceIp || 'default'}`
    }));

    // Upload operations rate limiter (more restrictive)
    this.limiters.set('upload', new TokenBucketRateLimiter({
      windowMs: 60000, // 1 minute
      maxRequests: 1000, // Higher limit for testing
      burstLimit: 200, // Higher burst limit for testing
      burstWindowMs: 10000, // 10 second burst window
      keyGenerator: (ctx) => `upload:${ctx.sourceIp || 'default'}`
    }));

    // Processing operations rate limiter
    this.limiters.set('processing', new TokenBucketRateLimiter({
      windowMs: 60000, // 1 minute
      maxRequests: 200, // 200 processing jobs per minute
      burstLimit: 30, // Allow 30 jobs in burst
      burstWindowMs: 10000, // 10 second burst window
      keyGenerator: (ctx) => `processing:${ctx.operation}:${ctx.sourceIp || 'default'}`
    }));

    // Media processing operations rate limiter
    this.limiters.set('media-processing', new TokenBucketRateLimiter({
      windowMs: 60000, // 1 minute
      maxRequests: 1000, // Higher limit for testing
      burstLimit: 100, // Higher burst limit for testing
      burstWindowMs: 10000, // 10 second burst window
      keyGenerator: (ctx) => `media-processing:${ctx.operation}:${ctx.sourceIp || 'default'}`
    }));
  }

  async checkResourceLimit(resource: string, context: RequestContext): Promise<RateLimitResult> {
    const limiter = this.limiters.get(resource);
    if (!limiter) {
      logger.warn('No rate limiter configured for resource', { resource });
      return {
        allowed: true,
        remaining: Infinity,
        resetTime: Date.now() + 60000
      };
    }

    return await limiter.checkLimit({
      ...context,
      resource
    });
  }

  getResourceStats(): Record<string, any> {
    const stats: Record<string, any> = {};
    
    this.limiters.forEach((limiter, resource) => {
      stats[resource] = limiter.getStats();
    });

    return stats;
  }
}

/**
 * Rate limiting middleware for Lambda functions
 */
export class RateLimitMiddleware {
  private resourceManager: ResourceRateLimitManager;

  constructor() {
    this.resourceManager = new ResourceRateLimitManager();
  }

  async checkRateLimit(
    resource: string, 
    operation: string, 
    sourceIp?: string, 
    userId?: string
  ): Promise<RateLimitResult> {
    const context: RequestContext = {
      sourceIp,
      userId,
      operation,
      resource
    };

    const result = await this.resourceManager.checkResourceLimit(resource, context);
    
    if (!result.allowed) {
      logger.warn('Rate limit exceeded', {
        resource,
        operation,
        sourceIp,
        userId,
        retryAfter: result.retryAfter
      });
    }

    return result;
  }

  createRateLimitError(result: RateLimitResult, resource: string): Error {
    const error = new Error(`Rate limit exceeded for ${resource}. Try again in ${result.retryAfter} seconds.`);
    (error as any).statusCode = 429;
    (error as any).retryAfter = result.retryAfter;
    (error as any).resetTime = result.resetTime;
    return error;
  }

  getStats(): Record<string, any> {
    return this.resourceManager.getResourceStats();
  }
}

// Global rate limit middleware instance
export const rateLimitMiddleware = new RateLimitMiddleware();