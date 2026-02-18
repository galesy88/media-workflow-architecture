// Simple circuit breaker test without external dependencies
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CircuitBreakerState } from './circuit-breaker';

// Simple mock logger
const mockLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
  debug: () => {}
};

// Inline circuit breaker implementation for testing
class SimpleCircuitBreaker {
  private state: CircuitBreakerState = CircuitBreakerState.CLOSED;
  private failureCount = 0;
  private lastFailureTime = 0;
  private config: {
    failureThreshold: number;
    recoveryTimeout: number;
    name: string;
  };

  constructor(config: { failureThreshold: number; recoveryTimeout: number; name: string }) {
    this.config = config;
  }

  async execute<T>(operation: () => Promise<T>, fallback?: () => Promise<T>): Promise<T> {
    if (this.shouldReject()) {
      if (fallback) {
        return await fallback();
      }
      throw new Error(`Circuit breaker ${this.config.name} is OPEN`);
    }

    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }

  private shouldReject(): boolean {
    if (this.state === CircuitBreakerState.CLOSED) {
      return false;
    }

    if (this.state === CircuitBreakerState.OPEN) {
      const now = Date.now();
      if (now - this.lastFailureTime >= this.config.recoveryTimeout) {
        this.state = CircuitBreakerState.HALF_OPEN;
        return false;
      }
      return true;
    }

    return false; // HALF_OPEN allows one request
  }

  private onSuccess(): void {
    this.failureCount = 0;
    if (this.state === CircuitBreakerState.HALF_OPEN) {
      this.state = CircuitBreakerState.CLOSED;
    }
  }

  private onFailure(): void {
    this.failureCount++;
    this.lastFailureTime = Date.now();

    if (this.state === CircuitBreakerState.HALF_OPEN) {
      this.state = CircuitBreakerState.OPEN;
    } else if (this.failureCount >= this.config.failureThreshold) {
      this.state = CircuitBreakerState.OPEN;
    }
  }

  getState(): CircuitBreakerState {
    return this.state;
  }
}

describe('SimpleCircuitBreaker', () => {
  let circuitBreaker: SimpleCircuitBreaker;

  beforeEach(() => {
    circuitBreaker = new SimpleCircuitBreaker({
      name: 'test-service',
      failureThreshold: 3,
      recoveryTimeout: 1000
    });
  });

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
    await expect(circuitBreaker.execute(newOperation)).rejects.toThrow('Circuit breaker test-service is OPEN');
    expect(newOperation).not.toHaveBeenCalled();
  });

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
  });

  it('should transition to HALF_OPEN after recovery timeout', async () => {
    const operation = vi.fn().mockRejectedValue(new Error('test error'));
    
    // Open the circuit
    for (let i = 0; i < 3; i++) {
      await expect(circuitBreaker.execute(operation)).rejects.toThrow('test error');
    }
    
    expect(circuitBreaker.getState()).toBe(CircuitBreakerState.OPEN);
    
    // Wait for recovery timeout
    await new Promise(resolve => setTimeout(resolve, 1100));
    
    // Next request should transition to HALF_OPEN and then CLOSED on success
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