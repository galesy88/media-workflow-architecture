import { describe, it, expect, beforeEach, vi } from 'vitest';
import { 
  TokenBucketRateLimiter, 
  SlidingWindowRateLimiter, 
  ResourceRateLimitManager,
  RateLimitMiddleware 
} from './rate-limiter';

describe('Rate Limiter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('TokenBucketRateLimiter', () => {
    it('should allow requests within limits', async () => {
      const limiter = new TokenBucketRateLimiter({
        windowMs: 60000,
        maxRequests: 10,
        burstLimit: 5,
        burstWindowMs: 10000
      });

      const result = await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBeGreaterThan(0);
    });

    it('should block requests when burst limit exceeded', async () => {
      const limiter = new TokenBucketRateLimiter({
        windowMs: 60000,
        maxRequests: 10,
        burstLimit: 2,
        burstWindowMs: 10000
      });

      // First two requests should succeed
      await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      
      // Third request should be blocked by burst limit
      const result = await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      
      expect(result.allowed).toBe(false);
      expect(result.retryAfter).toBeGreaterThan(0);
    });

    it('should handle different source IPs separately', async () => {
      const limiter = new TokenBucketRateLimiter({
        windowMs: 60000,
        maxRequests: 1,
        burstLimit: 1,
        burstWindowMs: 10000
      });

      const result1 = await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      const result2 = await limiter.checkLimit({ sourceIp: '192.168.1.1' });
      
      expect(result1.allowed).toBe(true);
      expect(result2.allowed).toBe(true);
    });

    it('should clean up expired buckets', async () => {
      const limiter = new TokenBucketRateLimiter({
        windowMs: 100, // Very short window for testing
        maxRequests: 10,
        burstLimit: 5,
        burstWindowMs: 50
      });

      await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      
      const initialStats = limiter.getStats();
      expect(initialStats.totalBuckets).toBe(1);
      
      // Wait for expiration
      await new Promise(resolve => setTimeout(resolve, 300));
      
      // Trigger cleanup by getting stats
      const finalStats = limiter.getStats();
      expect(finalStats.activeBuckets).toBe(0);
    });
  });

  describe('SlidingWindowRateLimiter', () => {
    it('should allow requests within sliding window', async () => {
      const limiter = new SlidingWindowRateLimiter({
        windowMs: 1000,
        maxRequests: 5
      });

      // Make 5 requests - all should succeed
      for (let i = 0; i < 5; i++) {
        const result = await limiter.checkLimit({ sourceIp: '127.0.0.1' });
        expect(result.allowed).toBe(true);
      }
      
      // 6th request should be blocked
      const result = await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      expect(result.allowed).toBe(false);
    });

    it('should allow requests after window slides', async () => {
      const limiter = new SlidingWindowRateLimiter({
        windowMs: 100, // Short window for testing
        maxRequests: 2
      });

      // Fill the window
      await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      
      // Should be blocked
      let result = await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      expect(result.allowed).toBe(false);
      
      // Wait for window to slide
      await new Promise(resolve => setTimeout(resolve, 150));
      
      // Should be allowed again
      result = await limiter.checkLimit({ sourceIp: '127.0.0.1' });
      expect(result.allowed).toBe(true);
    });
  });

  describe('ResourceRateLimitManager', () => {
    it('should enforce different limits for different resources', async () => {
      const manager = new ResourceRateLimitManager();

      const s3Result = await manager.checkResourceLimit('s3', { 
        sourceIp: '127.0.0.1', 
        operation: 'get' 
      });
      
      const dynamoResult = await manager.checkResourceLimit('dynamodb', { 
        sourceIp: '127.0.0.1', 
        operation: 'query' 
      });

      expect(s3Result.allowed).toBe(true);
      expect(dynamoResult.allowed).toBe(true);
    });

    it('should return stats for all resources', () => {
      const manager = new ResourceRateLimitManager();
      const stats = manager.getResourceStats();

      expect(stats).toHaveProperty('s3');
      expect(stats).toHaveProperty('dynamodb');
      expect(stats).toHaveProperty('eventbridge');
      expect(stats).toHaveProperty('upload');
      expect(stats).toHaveProperty('processing');
    });
  });

  describe('RateLimitMiddleware', () => {
    it('should check rate limits and return results', async () => {
      const middleware = new RateLimitMiddleware();

      const result = await middleware.checkRateLimit(
        'upload',
        'direct_upload',
        '127.0.0.1',
        'user123'
      );

      expect(result).toHaveProperty('allowed');
      expect(result).toHaveProperty('remaining');
      expect(result).toHaveProperty('resetTime');
    });

    it('should create proper rate limit errors', () => {
      const middleware = new RateLimitMiddleware();
      
      const rateLimitResult = {
        allowed: false,
        remaining: 0,
        resetTime: Date.now() + 60000,
        retryAfter: 60
      };

      const error = middleware.createRateLimitError(rateLimitResult, 'upload');

      expect(error.message).toContain('Rate limit exceeded');
      expect(error.message).toContain('upload');
      expect((error as any).statusCode).toBe(429);
      expect((error as any).retryAfter).toBe(60);
    });

    it('should provide comprehensive stats', () => {
      const middleware = new RateLimitMiddleware();
      const stats = middleware.getStats();

      expect(typeof stats).toBe('object');
      expect(Object.keys(stats).length).toBeGreaterThan(0);
    });
  });

  describe('Rate Limiting Integration', () => {
    it('should handle burst traffic scenarios', async () => {
      const limiter = new TokenBucketRateLimiter({
        windowMs: 60000,
        maxRequests: 100,
        burstLimit: 10,
        burstWindowMs: 5000
      });

      const requests = Array.from({ length: 15 }, (_, i) => 
        limiter.checkLimit({ sourceIp: '127.0.0.1', operation: 'upload' })
      );

      const results = await Promise.all(requests);
      
      const allowed = results.filter(r => r.allowed).length;
      const blocked = results.filter(r => !r.allowed).length;

      expect(allowed).toBe(10); // Burst limit
      expect(blocked).toBe(5);
      
      // Blocked requests should have retry information
      const blockedResults = results.filter(r => !r.allowed);
      blockedResults.forEach(result => {
        expect(result.retryAfter).toBeGreaterThan(0);
        expect(result.resetTime).toBeGreaterThan(Date.now());
      });
    });

    it('should handle concurrent requests from different sources', async () => {
      const limiter = new TokenBucketRateLimiter({
        windowMs: 60000,
        maxRequests: 5,
        burstLimit: 3,
        burstWindowMs: 10000
      });

      const sources = ['127.0.0.1', '192.168.1.1', '10.0.0.1'];
      const requestsPerSource = 4;

      const allRequests = sources.flatMap(sourceIp =>
        Array.from({ length: requestsPerSource }, () =>
          limiter.checkLimit({ sourceIp, operation: 'process' })
        )
      );

      const results = await Promise.all(allRequests);
      
      // Each source should be limited independently
      const resultsBySource = sources.map(sourceIp => {
        const sourceResults = results.slice(
          sources.indexOf(sourceIp) * requestsPerSource,
          (sources.indexOf(sourceIp) + 1) * requestsPerSource
        );
        return {
          sourceIp,
          allowed: sourceResults.filter(r => r.allowed).length,
          blocked: sourceResults.filter(r => !r.allowed).length
        };
      });

      resultsBySource.forEach(({ sourceIp, allowed, blocked }) => {
        expect(allowed).toBe(3); // Burst limit per source
        expect(blocked).toBe(1);
      });
    });
  });
});