import { SQSEvent, SQSRecord, Context, ScheduledEvent } from 'aws-lambda';
import { ArchiveService, ArchiveRequest, RetrievalRequest } from '../utils/archive-service';
import { ServiceResilienceManager } from '../utils/service-resilience';
import { CriticalErrorAlertingSystem, AlertSeverity, AlertCategory } from '../utils/critical-error-alerting';
import { logger } from '../utils/logger';

const archiveService = new ArchiveService(
  process.env.METADATA_TABLE_NAME!,
  process.env.EVENT_BUS_NAME!,
  process.env.NOTIFICATION_TOPIC_ARN!
);

const resilienceManager = new ServiceResilienceManager(
  process.env.PROCESSING_QUEUE_URL!,
  process.env.EVENT_BUS_NAME!,
  process.env.DLQ_URL!
);

const alertingSystem = new CriticalErrorAlertingSystem(
  process.env.ALERT_TOPIC_ARN!,
  process.env.ESCALATION_TOPIC_ARN!,
  process.env.EVENT_BUS_NAME!
);

export const handler = async (event: SQSEvent | ScheduledEvent, context: Context) => {
  logger.info('Archive handler invoked', {
    requestId: context.awsRequestId,
    eventType: 'Records' in event ? 'SQS' : 'Scheduled'
  });

  try {
    if ('Records' in event) {
      // Handle SQS events
      await handleSQSEvent(event);
    } else {
      // Handle scheduled events for automated archival
      await handleScheduledEvent(event);
    }

    logger.info('Archive handler completed successfully');

  } catch (error) {
    logger.error('Archive handler failed', {
      error: error instanceof Error ? error.message : 'Unknown error'
    });

    // Send critical alert for archive handler failures
    const alert = CriticalErrorAlertingSystem.createAlertFromError(
      error instanceof Error ? error : new Error(String(error)),
      'archive-service',
      AlertSeverity.HIGH,
      {
        requestId: context.awsRequestId,
        eventType: 'Records' in event ? 'SQS' : 'Scheduled'
      }
    );
    
    try {
      await alertingSystem.sendAlert(alert);
    } catch (alertError) {
      logger.error('Failed to send critical alert:', {
        error: alertError instanceof Error ? alertError.message : String(alertError)
      });
    }

    throw error;
  }
};

async function handleSQSEvent(event: SQSEvent): Promise<void> {
  const results = await Promise.allSettled(
    event.Records.map(record => processArchiveMessage(record))
  );

  const failures = results.filter(result => result.status === 'rejected');
  
  if (failures.length > 0) {
    logger.error('Some archive operations failed', {
      failureCount: failures.length,
      totalCount: results.length
    });
    
    // Send critical alert for multiple archive failures
    const alert = {
      id: '',
      severity: AlertSeverity.HIGH,
      category: AlertCategory.SYSTEM_ERROR,
      title: 'Multiple Archive Operations Failed',
      description: `${failures.length} out of ${results.length} archive operations failed`,
      source: 'archive-service',
      timestamp: Date.now(),
      metadata: {
        failureCount: failures.length,
        totalCount: results.length,
        failureRate: failures.length / results.length
      },
      affectedServices: ['archive-service', 's3'],
      escalationLevel: 0,
      suppressionKey: 'archive-batch-failures'
    };
    
    try {
      await alertingSystem.sendAlert(alert);
    } catch (alertError) {
      logger.error('Failed to send batch failure alert:', {
        error: alertError instanceof Error ? alertError.message : String(alertError)
      });
    }
    
    // Return partial failure for SQS to retry failed messages
    throw new Error(`${failures.length} out of ${results.length} archive operations failed`);
  }

  logger.info('All archive operations completed successfully', {
    processedCount: results.length
  });
}

async function processArchiveMessage(record: SQSRecord): Promise<void> {
  try {
    const message = JSON.parse(record.body);
    
    // Handle EventBridge events wrapped in SQS
    const eventDetail = message.detail || message;
    
    logger.info('Processing archive message', {
      eventType: eventDetail.eventType,
      fileId: eventDetail.fileId
    });

    switch (eventDetail.eventType) {
      case 'archive.requested':
        await handleArchiveRequest(eventDetail);
        break;
      
      case 'retrieval.requested':
        await handleRetrievalRequest(eventDetail);
        break;
      
      case 'retrieval.status.check':
        await handleRetrievalStatusCheck(eventDetail);
        break;
      
      case 'archive.automated':
        await handleAutomatedArchival(eventDetail);
        break;
      
      default:
        logger.warn('Unknown archive event type', {
          eventType: eventDetail.eventType,
          fileId: eventDetail.fileId
        });
    }

  } catch (error) {
    logger.error('Failed to process archive message', {
      messageId: record.messageId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleArchiveRequest(eventDetail: any): Promise<void> {
  const { fileId, bucketName, objectKey, targetStorageClass, reason, requestedBy, priority } = eventDetail;
  
  try {
    const archiveRequest: ArchiveRequest = {
      fileId,
      bucketName,
      objectKey,
      targetStorageClass,
      reason: reason || 'Manual archive request',
      requestedBy: requestedBy || 'system',
      priority: priority || 'normal'
    };

    const jobId = await archiveService.archiveFile(archiveRequest);
    
    logger.info('Archive request processed', {
      fileId,
      jobId,
      targetStorageClass
    });

  } catch (error) {
    logger.error('Failed to handle archive request', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleRetrievalRequest(eventDetail: any): Promise<void> {
  const { fileId, bucketName, objectKey, retrievalTier, requestedBy, notificationEmail } = eventDetail;
  
  try {
    const retrievalRequest: RetrievalRequest = {
      fileId,
      bucketName,
      objectKey,
      retrievalTier: retrievalTier || 'Standard',
      requestedBy: requestedBy || 'system',
      notificationEmail
    };

    const jobId = await archiveService.retrieveFile(retrievalRequest);
    
    logger.info('Retrieval request processed', {
      fileId,
      jobId,
      retrievalTier: retrievalRequest.retrievalTier
    });

  } catch (error) {
    logger.error('Failed to handle retrieval request', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleRetrievalStatusCheck(eventDetail: any): Promise<void> {
  const { jobId } = eventDetail;
  
  try {
    const job = await archiveService.checkRetrievalStatus(jobId);
    
    if (job) {
      logger.info('Retrieval status checked', {
        jobId,
        status: job.status
      });
    } else {
      logger.warn('Retrieval job not found', { jobId });
    }

  } catch (error) {
    logger.error('Failed to check retrieval status', {
      jobId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleAutomatedArchival(eventDetail: any): Promise<void> {
  const { ageThresholdDays, targetStorageClass } = eventDetail;
  
  try {
    const eligibleFiles = await archiveService.getFilesEligibleForArchival(
      ageThresholdDays,
      targetStorageClass
    );
    
    logger.info('Automated archival scan completed', {
      eligibleFilesCount: eligibleFiles.length,
      targetStorageClass
    });

    // Process eligible files in batches
    const batchSize = 10;
    for (let i = 0; i < eligibleFiles.length; i += batchSize) {
      const batch = eligibleFiles.slice(i, i + batchSize);
      
      await Promise.allSettled(
        batch.map(file => processAutomatedArchival(file, targetStorageClass))
      );
    }

  } catch (error) {
    logger.error('Failed to handle automated archival', {
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function processAutomatedArchival(file: any, targetStorageClass: string): Promise<void> {
  try {
    const archiveRequest: ArchiveRequest = {
      fileId: file.fileId.S,
      bucketName: file.bucketName.S,
      objectKey: file.objectKey.S,
      targetStorageClass: targetStorageClass as any,
      reason: 'Automated archival based on age threshold',
      requestedBy: 'system',
      priority: 'low'
    };

    await archiveService.archiveFile(archiveRequest);
    
    logger.info('Automated archival processed', {
      fileId: file.fileId.S,
      targetStorageClass
    });

  } catch (error) {
    logger.error('Failed to process automated archival', {
      fileId: file.fileId?.S,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    // Don't throw here - continue with other files
  }
}

async function handleScheduledEvent(event: ScheduledEvent): Promise<void> {
  logger.info('Processing scheduled archive event', {
    source: event.source,
    detailType: event['detail-type']
  });

  try {
    // Check for pending retrievals
    await checkPendingRetrievals();
    
    // Run automated archival for different storage classes
    await runAutomatedArchival();
    
    logger.info('Scheduled archive tasks completed');

  } catch (error) {
    logger.error('Failed to handle scheduled event', {
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function checkPendingRetrievals(): Promise<void> {
  // In a real implementation, you would:
  // 1. Query for pending retrieval jobs
  // 2. Check their status
  // 3. Update completed ones
  
  logger.info('Checking pending retrievals');
}

async function runAutomatedArchival(): Promise<void> {
  // Define archival policies
  const archivalPolicies = [
    { ageThresholdDays: 30, targetStorageClass: 'STANDARD_IA' },
    { ageThresholdDays: 90, targetStorageClass: 'GLACIER' },
    { ageThresholdDays: 365, targetStorageClass: 'DEEP_ARCHIVE' }
  ];

  for (const policy of archivalPolicies) {
    try {
      const eligibleFiles = await archiveService.getFilesEligibleForArchival(
        policy.ageThresholdDays,
        policy.targetStorageClass
      );
      
      logger.info('Found files eligible for archival', {
        count: eligibleFiles.length,
        policy
      });

      // Process in small batches to avoid timeouts
      const batchSize = 5;
      for (let i = 0; i < eligibleFiles.length; i += batchSize) {
        const batch = eligibleFiles.slice(i, i + batchSize);
        
        await Promise.allSettled(
          batch.map(file => processAutomatedArchival(file, policy.targetStorageClass))
        );
      }

    } catch (error) {
      logger.error('Failed to run automated archival policy', {
        policy,
        error: error instanceof Error ? error.message : 'Unknown error'
      });
      // Continue with next policy
    }
  }
}