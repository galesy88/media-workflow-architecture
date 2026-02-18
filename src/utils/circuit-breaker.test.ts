import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CircuitBreaker, CircuitBreakerState, CircuitBreakerOpenError } from './circuit-breaker';

// Mock the logger to avoid AWS SDK dependencies
vi.mock('./logger', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  }
}));

describe('CircuitBreaker', () => {
  let circuitBreaker: CircuitBreaker;

  beforeEach(() => {
    circuitBreaker = new CircuitBreaker({
      name: 'test-service',
      failureThreshold: 3,
      recoveryTimeout: 1000, // 1 second for testing
      monitoringPeriod: 5000 // 5 seconds for testing
    });
  });

  describe('basic functionality', () => {
    it('should start in CLOSED state', () => {
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.CLOSED);
    });

    it('should execute successful operations', async () => {
      const operation = vi.fn().mockResolvedValue('success');
      
      const result = await circuitBreaker.execute(operation);
      
      expect(result).toBe('success');
      expect(operation).toHaveBeenCalledTimes(1);
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.CLOSED);
    });

    it('should track successful operations in metrics', async () => {
      const operation = vi.fn().mockResolvedValue('success');
      
      await circuitBreaker.execute(operation);
      
      const metrics = circuitBreaker.getMetrics();
      expect(metrics.totalRequests).toBe(1);
      expect(metrics.successfulRequests).toBe(1);
      expect(metrics.failedRequests).toBe(0);
    });
  });

  describe('failure handling', () => {
    it('should track failed operations', async () => {
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      
      await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      
      const metrics = circuitBreaker.getMetrics();
      expect(metrics.totalRequests).toBe(1);
      expect(metrics.successfulRequests).toBe(0);
      expect(metrics.failedRequests).toBe(1);
    });

    it('should open circuit after failure threshold', async () => {
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      
      // Fail 3 times to reach threshold
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      }
      
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.OPEN);
    });

    it('should reject requests when circuit is OPEN', async () => {
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      
      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      }
      
      // Next request should be rejected immediately
      const newOperation = vi.fn().mockResolvedValue('success');
      await expect(circuitBreaker.execute(newOperation)).rejects.toThrow(CircuitBreakerOpenError);
      expect(newOperation).not.toHaveBeenCalled();
    });
  });

  describe('fallback functionality', () => {
    it('should execute fallback when circuit is OPEN', async () => {
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      const fallback = vi.fn().mockResolvedValue('fallback result');
      
      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      }
      
      // Execute with fallback
      const result = await circuitBreaker.execute(operation, fallback);
      
      expect(result).toBe('fallback result');
      expect(fallback).toHaveBeenCalledTimes(1);
      expect(operation).toHaveBeenCalledTimes(3); // Only from the initial failures
    });

    it('should not execute fallback when circuit is CLOSED', async () => {
      const operation = vi.fn().mockResolvedValue('success');
      const fallback = vi.fn().mockResolvedValue('fallback result');
      
      const result = await circuitBreaker.execute(operation, fallback);
      
      expect(result).toBe('success');
      expect(operation).toHaveBeenCalledTimes(1);
      expect(fallback).not.toHaveBeenCalled();
    });
  });

  describe('recovery behavior', () => {
    it('should transition to HALF_OPEN after recovery timeout', async () => {
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      
      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      }
      
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.OPEN);
      
      // Wait for recovery timeout
      await new Promise(resolve => setTimeout(resolve, 1100));
      
      // Next request should transition to HALF_OPEN
      const newOperation = vi.fn().mockResolvedValue('success');
      await circuitBreaker.execute(newOperation);
      
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.CLOSED);
    });

    it('should close circuit on successful operation in HALF_OPEN state', async () => {
      const failingOperation = vi.fn().mockRejectedValue(new Error('test error'));
      
      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(failingOperation)).rejects.toThrow('test error');
      }
      
      // Wait for recovery timeout
      await new Promise(resolve => setTimeout(resolve, 1100));
      
      // Successful operation should close the circuit
      const successOperation = vi.fn().mockResolvedValue('success');
      const result = await circuitBreaker.execute(successOperation);
      
      expect(result).toBe('success');
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.CLOSED);
    });

    it('should reopen circuit on failure in HALF_OPEN state', async () => {
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      
      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      }
      
      // Wait for recovery timeout
      await new Promise(resolve => setTimeout(resolve, 1100));
      
      // Failed operation should reopen the circuit
      await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.OPEN);
    });
  });

  describe('expected errors', () => {
    it('should not count expected errors towards failure threshold', async () => {
      const circuitBreakerWithExpectedErrors = new CircuitBreaker({
        name: 'test-service',
        failureThreshold: 3,
        recoveryTimeout: 1000,
        monitoringPeriod: 5000,
        expectedErrors: ['ValidationError', 'NotFoundError']
      });

      const operation = vi.fn().mockRejectedValue(new Error('ValidationError: Invalid input'));
      
      // Execute 5 times with expected error
      for (let i = 0; i < 5; i++) {
        await expect(circuitBreakerWithExpectedErrors.execute(operation)).rejects.toThrow('ValidationError');
      }
      
      // Circuit should still be closed
      expect(circuitBreakerWithExpectedErrors.getState()).toBe(CircuitBreakerState.CLOSED);
    });
  });

  describe('manual control', () => {
    it('should allow manual opening of circuit', () => {
      circuitBreaker.forceOpen();
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.OPEN);
    });

    it('should allow manual closing of circuit', async () => {
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      
      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      }
      
      // Manually close
      circuitBreaker.forceClose();
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.CLOSED);
      
      // Should accept requests again
      const successOperation = vi.fn().mockResolvedValue('success');
      const result = await circuitBreaker.execute(successOperation);
      expect(result).toBe('success');
    });

    it('should allow manual transition to HALF_OPEN', () => {
      circuitBreaker.forceHalfOpen();
      expect(circuitBreaker.getState()).toBe(CircuitBreakerState.HALF_OPEN);
    });
  });

  describe('state change callbacks', () => {
    it('should call state change callbacks', async () => {
      const callback = vi.fn();
      circuitBreaker.onStateChange(callback);
      
      const operation = vi.fn().mockRejectedValue(new Error('test error'));
      
      // Open the circuit
      for (let i = 0; i < 3; i++) {
        await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
      }
      
      expect(callback).toHaveBeenCalledWith(
        CircuitBreakerState.OPEN,
        expect.objectContaining({
          state: CircuitBreakerState.OPEN
        })
      );
    });
  });
});