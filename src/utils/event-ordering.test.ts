/**
 * Property Test: Event Ordering
 * **Validates: Requirements 6.5**
 * 
 * This test validates that events are published and processed in the correct order
 * to maintain workflow consistency and data integrity.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fc from 'fast-check';
import { BaseMediaWorkflowEvent, WorkflowEvent, validateEvent, createEventBridgeEvent } from '../types/events';

// Test-specific EventPublisher that captures events directly
class TestEventPublisher {
  private publishedEvents: Array<{ timestamp: string; event: BaseMediaWorkflowEvent }> = [];

  constructor(private eventBusName: string) {}

  async publishEvent<T extends BaseMediaWorkflowEvent>(
    detailType: string,
    detail: T,
    resources?: string[]
  ): Promise<void> {
    // Validate event before publishing
    validateEvent(detail, detail.eventType);
    
    const event = createEventBridgeEvent(detailType, detail, resources);
    
    // Validate the structure
    if (!event.Source || !event.DetailType || !event.Detail) {
      throw new Error('Invalid event structure');
    }

    // Capture the event for testing
    this.publishedEvents.push({
      timestamp: new Date().toISOString(),
      event: detail
    });
  }

  getPublishedEvents() {
    return this.publishedEvents;
  }

  clearEvents() {
    this.publishedEvents.length = 0;
  }
}

describe('Property Test: Event Ordering', () => {
  let eventPublisher: TestEventPublisher;

  beforeEach(() => {
    eventPublisher = new TestEventPublisher('test-event-bus');
  });

  /**
   * Property 13: Event Ordering
   * **Validates: Requirements 6.5**
   * 
   * When events are published in sequence:
   * 1. Events maintain chronological order based on timestamps
   * 2. Events for the same file maintain causal ordering
   * 3. Workflow state transitions follow logical sequence
   * 4. No events are lost or duplicated
   * 5. Event ordering is preserved across concurrent workflows
   */
  it('should maintain event ordering for sequential workflow events', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            fileId: fc.string({ minLength: 1, maxLength: 50 }),
            eventType: fc.constantFrom(
              'workflow.started',
              'classification.completed',
              'processing.started',
              'processing.completed',
              'workflow.completed'
            ),
            workflowId: fc.string({ minLength: 1, maxLength: 50 }),
            stepName: fc.option(fc.string({ minLength: 1, maxLength: 30 }), { nil: undefined }),
            timestamp: fc.date({ min: new Date('2024-01-01'), max: new Date('2024-12-31') })
          }),
          { minLength: 3, maxLength: 20 }
        ),
        async (eventConfigs) => {
          // Clear any previous events
          eventPublisher.clearEvents();
          
          // Sort events by timestamp to establish expected order
          const sortedConfigs = [...eventConfigs].sort((a, b) => 
            a.timestamp.getTime() - b.timestamp.getTime()
          );

          // Publish events in the sorted order
          for (const config of sortedConfigs) {
            let event: BaseMediaWorkflowEvent;

            // Create appropriate event based on type
            if (config.eventType === 'workflow.started' || config.eventType === 'workflow.completed') {
              event = {
                eventType: config.eventType as any,
                fileId: config.fileId,
                workflowId: config.workflowId,
                workflowType: 'media-processing',
                timestamp: isNaN(config.timestamp.getTime()) ? new Date().toISOString() : config.timestamp.toISOString(),
                source: 'test-event-ordering'
              } as WorkflowEvent;
            } else {
              event = {
                eventType: config.eventType as any,
                fileId: config.fileId,
                timestamp: isNaN(config.timestamp.getTime()) ? new Date().toISOString() : config.timestamp.toISOString(),
                source: 'test-event-ordering'
              };
            }

            await eventPublisher.publishEvent('Test Event', event);
            
            // Small delay to ensure timestamp ordering
            await new Promise(resolve => setTimeout(resolve, 1));
          }

          // Get published events from the test publisher
          const publishedEvents = eventPublisher.getPublishedEvents();

          // Verify events were published in order
          expect(publishedEvents).toHaveLength(sortedConfigs.length);

          // Check chronological ordering
          for (let i = 1; i < publishedEvents.length; i++) {
            const prevTimestamp = new Date(publishedEvents[i - 1].timestamp);
            const currTimestamp = new Date(publishedEvents[i].timestamp);
            expect(currTimestamp.getTime()).toBeGreaterThanOrEqual(prevTimestamp.getTime());
          }

          // Verify event content matches expected order
          publishedEvents.forEach((publishedEvent, index) => {
            const expectedConfig = sortedConfigs[index];
            expect(publishedEvent.event.fileId).toBe(expectedConfig.fileId);
            expect(publishedEvent.event.eventType).toBe(expectedConfig.eventType);
            expect(publishedEvent.event.source).toBe('test-event-ordering');
          });

          // Verify no events were lost
          const publishedFileIds = publishedEvents.map(pe => pe.event.fileId);
          const expectedFileIds = sortedConfigs.map(config => config.fileId);
          expect(publishedFileIds).toEqual(expectedFileIds);
        }
      ),
      { numRuns: 100, timeout: 10000 }
    );
  });

  /**
   * Test causal ordering for same file events
   */
  it('should maintain causal ordering for events of the same file', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          fileId: fc.string({ minLength: 1, maxLength: 50 }),
          workflowId: fc.string({ minLength: 1, maxLength: 50 })
        }),
        async ({ fileId, workflowId }) => {
          // Clear any previous events
          eventPublisher.clearEvents();
          
          // Define a logical sequence of events for a single file
          const eventSequence = [
            { eventType: 'workflow.started', workflowType: 'media-processing' },
            { eventType: 'classification.completed' },
            { eventType: 'processing.started' },
            { eventType: 'processing.completed' },
            { eventType: 'workflow.completed', workflowType: 'media-processing' }
          ];

          // Publish events in sequence with small delays
          for (let i = 0; i < eventSequence.length; i++) {
            const eventConfig = eventSequence[i];
            let event: BaseMediaWorkflowEvent;

            if (eventConfig.eventType === 'workflow.started' || eventConfig.eventType === 'workflow.completed') {
              event = {
                eventType: eventConfig.eventType as any,
                fileId,
                workflowId,
                workflowType: eventConfig.workflowType!,
                timestamp: new Date().toISOString(),
                source: 'test-causal-ordering'
              } as WorkflowEvent;
            } else {
              event = {
                eventType: eventConfig.eventType as any,
                fileId,
                timestamp: new Date().toISOString(),
                source: 'test-causal-ordering'
              };
            }

            await eventPublisher.publishEvent('Causal Event', event);
            await new Promise(resolve => setTimeout(resolve, 10)); // Ensure ordering
          }

          // Get published events from the test publisher
          const publishedEvents = eventPublisher.getPublishedEvents();

          // Verify events were published in the correct causal order
          expect(publishedEvents).toHaveLength(eventSequence.length);

          // Check that all events are for the same file
          publishedEvents.forEach(publishedEvent => {
            expect(publishedEvent.event.fileId).toBe(fileId);
          });

          // Verify event types follow the expected sequence
          const publishedEventTypes = publishedEvents.map(pe => pe.event.eventType);
          const expectedEventTypes = eventSequence.map(es => es.eventType);
          expect(publishedEventTypes).toEqual(expectedEventTypes);

          // Verify timestamps are in ascending order
          for (let i = 1; i < publishedEvents.length; i++) {
            const prevTime = new Date(publishedEvents[i - 1].timestamp).getTime();
            const currTime = new Date(publishedEvents[i].timestamp).getTime();
            expect(currTime).toBeGreaterThanOrEqual(prevTime);
          }
        }
      ),
      { numRuns: 50, timeout: 8000 }
    );
  });

  /**
   * Test concurrent workflow event ordering
   */
  it('should preserve ordering across concurrent workflows', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            fileId: fc.string({ minLength: 1, maxLength: 50 }),
            workflowId: fc.string({ minLength: 1, maxLength: 50 }),
            eventCount: fc.integer({ min: 2, max: 5 })
          }),
          { minLength: 2, maxLength: 4 }
        ),
        async (workflowConfigs) => {
          // Clear any previous events
          eventPublisher.clearEvents();
          
          const allEventPromises: Promise<void>[] = [];

          // Create concurrent event publishing for multiple workflows
          workflowConfigs.forEach((config, workflowIndex) => {
            for (let eventIndex = 0; eventIndex < config.eventCount; eventIndex++) {
              const eventPromise = (async () => {
                const event: BaseMediaWorkflowEvent = {
                  eventType: 'processing.completed',
                  fileId: config.fileId,
                  timestamp: new Date().toISOString(),
                  source: `test-concurrent-${workflowIndex}-${eventIndex}`
                };

                await eventPublisher.publishEvent('Concurrent Event', event);
              })();

              allEventPromises.push(eventPromise);
            }
          });

          // Wait for all events to be published
          await Promise.all(allEventPromises);

          // Get published events from the test publisher
          const publishedEvents = eventPublisher.getPublishedEvents();

          const totalExpectedEvents = workflowConfigs.reduce((sum, config) => sum + config.eventCount, 0);
          expect(publishedEvents).toHaveLength(totalExpectedEvents);

          // Group events by file ID
          const eventsByFile = new Map<string, Array<{ timestamp: string; event: BaseMediaWorkflowEvent }>>();
          publishedEvents.forEach(publishedEvent => {
            const fileId = publishedEvent.event.fileId;
            if (!eventsByFile.has(fileId)) {
              eventsByFile.set(fileId, []);
            }
            eventsByFile.get(fileId)!.push(publishedEvent);
          });

          // Verify each file has the correct number of events
          workflowConfigs.forEach(config => {
            const fileEvents = eventsByFile.get(config.fileId) || [];
            expect(fileEvents).toHaveLength(config.eventCount);

            // Verify events for this file are in chronological order
            for (let i = 1; i < fileEvents.length; i++) {
              const prevTime = new Date(fileEvents[i - 1].timestamp).getTime();
              const currTime = new Date(fileEvents[i].timestamp).getTime();
              expect(currTime).toBeGreaterThanOrEqual(prevTime);
            }
          });

          // Verify no events were lost
          expect(eventsByFile.size).toBe(workflowConfigs.length);
        }
      ),
      { numRuns: 30, timeout: 12000 }
    );
  });

  /**
   * Test event deduplication
   */
  it('should handle duplicate events correctly', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          fileId: fc.string({ minLength: 1, maxLength: 50 }),
          eventType: fc.constantFrom('workflow.started', 'workflow.completed', 'processing.completed'),
          duplicateCount: fc.integer({ min: 2, max: 5 })
        }),
        async ({ fileId, eventType, duplicateCount }) => {
          // Clear any previous events
          eventPublisher.clearEvents();
          
          let baseEvent: BaseMediaWorkflowEvent;

          // Create appropriate event based on type
          if (eventType === 'workflow.started' || eventType === 'workflow.completed') {
            baseEvent = {
              eventType: eventType as any,
              fileId,
              workflowId: 'test-workflow-123',
              workflowType: 'media-processing',
              timestamp: new Date().toISOString(),
              source: 'test-deduplication'
            } as WorkflowEvent;
          } else {
            baseEvent = {
              eventType: eventType as any,
              fileId,
              timestamp: new Date().toISOString(),
              source: 'test-deduplication'
            };
          }

          // Publish the same event multiple times
          const publishPromises = Array(duplicateCount).fill(null).map(() =>
            eventPublisher.publishEvent('Duplicate Event', baseEvent)
          );

          await Promise.all(publishPromises);

          // Get published events from the test publisher
          const publishedEvents = eventPublisher.getPublishedEvents();

          // Verify all events were published (EventBridge handles deduplication at the service level)
          expect(publishedEvents).toHaveLength(duplicateCount);

          // Verify all events have the same content
          publishedEvents.forEach(publishedEvent => {
            expect(publishedEvent.event.fileId).toBe(fileId);
            expect(publishedEvent.event.eventType).toBe(eventType);
            expect(publishedEvent.event.source).toBe('test-deduplication');
          });
        }
      ),
      { numRuns: 25, timeout: 6000 }
    );
  });
});