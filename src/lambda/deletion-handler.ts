import { SQSEvent, SQSRecord, Context, ScheduledEvent } from 'aws-lambda';
import { DeletionService, DeletionRequest, LegalHoldRequest } from '../utils/deletion-service';
import { logger } from '../utils/logger';

const deletionService = new DeletionService(
  process.env.METADATA_TABLE_NAME!,
  process.env.EVENT_BUS_NAME!,
  process.env.NOTIFICATION_TOPIC_ARN!,
  process.env.QUARANTINE_BUCKET_NAME!,
  parseInt(process.env.QUARANTINE_PERIOD_DAYS || '30')
);

export const handler = async (event: SQSEvent | ScheduledEvent, context: Context) => {
  logger.info('Deletion handler invoked', {
    requestId: context.awsRequestId,
    eventType: 'Records' in event ? 'SQS' : 'Scheduled'
  });

  try {
    if ('Records' in event) {
      // Handle SQS events
      await handleSQSEvent(event);
    } else {
      // Handle scheduled events for automated cleanup
      await handleScheduledEvent(event);
    }

    logger.info('Deletion handler completed successfully');

  } catch (error) {
    logger.error('Deletion handler failed', {
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
};

async function handleSQSEvent(event: SQSEvent): Promise<void> {
  const results = await Promise.allSettled(
    event.Records.map(record => processDeletionMessage(record))
  );

  const failures = results.filter(result => result.status === 'rejected');
  
  if (failures.length > 0) {
    logger.error('Some deletion operations failed', {
      failureCount: failures.length,
      totalCount: results.length
    });
    
    // Return partial failure for SQS to retry failed messages
    throw new Error(`${failures.length} out of ${results.length} deletion operations failed`);
  }

  logger.info('All deletion operations completed successfully', {
    processedCount: results.length
  });
}

async function processDeletionMessage(record: SQSRecord): Promise<void> {
  try {
    const message = JSON.parse(record.body);
    
    // Handle EventBridge events wrapped in SQS
    const eventDetail = message.detail || message;
    
    logger.info('Processing deletion message', {
      eventType: eventDetail.eventType,
      fileId: eventDetail.fileId
    });

    switch (eventDetail.eventType) {
      case 'deletion.requested':
        await handleDeletionRequest(eventDetail);
        break;
      
      case 'restoration.requested':
        await handleRestorationRequest(eventDetail);
        break;
      
      case 'legal_hold.apply':
        await handleLegalHoldApplication(eventDetail);
        break;
      
      case 'legal_hold.remove':
        await handleLegalHoldRemoval(eventDetail);
        break;
      
      case 'permanent_deletion.scheduled':
        await handleScheduledPermanentDeletion(eventDetail);
        break;
      
      default:
        logger.warn('Unknown deletion event type', {
          eventType: eventDetail.eventType,
          fileId: eventDetail.fileId
        });
    }

  } catch (error) {
    logger.error('Failed to process deletion message', {
      messageId: record.messageId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleDeletionRequest(eventDetail: any): Promise<void> {
  const { fileId, bucketName, objectKey, reason, requestedBy, immediateDelete, legalHoldOverride } = eventDetail;
  
  try {
    const deletionRequest: DeletionRequest = {
      fileId,
      bucketName,
      objectKey,
      reason: reason || 'User requested deletion',
      requestedBy: requestedBy || 'system',
      immediateDelete: immediateDelete || false,
      legalHoldOverride: legalHoldOverride || false
    };

    const deletionId = await deletionService.deleteFile(deletionRequest);
    
    logger.info('Deletion request processed', {
      fileId,
      deletionId,
      immediateDelete: deletionRequest.immediateDelete
    });

  } catch (error) {
    logger.error('Failed to handle deletion request', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleRestorationRequest(eventDetail: any): Promise<void> {
  const { fileId, requestedBy } = eventDetail;
  
  try {
    await deletionService.restoreFile(fileId, requestedBy || 'system');
    
    logger.info('Restoration request processed', {
      fileId,
      requestedBy
    });

  } catch (error) {
    logger.error('Failed to handle restoration request', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleLegalHoldApplication(eventDetail: any): Promise<void> {
  const { fileId, holdReason, requestedBy, expirationDate } = eventDetail;
  
  try {
    const legalHoldRequest: LegalHoldRequest = {
      fileId,
      holdReason: holdReason || 'Legal hold applied',
      requestedBy: requestedBy || 'system',
      expirationDate
    };

    await deletionService.applyLegalHold(legalHoldRequest);
    
    logger.info('Legal hold application processed', {
      fileId,
      requestedBy
    });

  } catch (error) {
    logger.error('Failed to handle legal hold application', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleLegalHoldRemoval(eventDetail: any): Promise<void> {
  const { fileId, requestedBy, reason } = eventDetail;
  
  try {
    await deletionService.removeLegalHold(
      fileId,
      requestedBy || 'system',
      reason || 'Legal hold removed'
    );
    
    logger.info('Legal hold removal processed', {
      fileId,
      requestedBy
    });

  } catch (error) {
    logger.error('Failed to handle legal hold removal', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleScheduledPermanentDeletion(eventDetail: any): Promise<void> {
  const { fileId } = eventDetail;
  
  try {
    // Get files ready for permanent deletion
    const readyFiles = await deletionService.getFilesReadyForDeletion();
    const targetFile = readyFiles.find(file => file.fileId === fileId);
    
    if (targetFile) {
      await deletionService.permanentlyDeleteFile(targetFile);
      
      logger.info('Scheduled permanent deletion processed', {
        fileId
      });
    } else {
      logger.warn('File not found in quarantine or not ready for deletion', {
        fileId
      });
    }

  } catch (error) {
    logger.error('Failed to handle scheduled permanent deletion', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleScheduledEvent(event: ScheduledEvent): Promise<void> {
  logger.info('Processing scheduled deletion event', {
    source: event.source,
    detailType: event['detail-type']
  });

  try {
    // Run automated cleanup tasks
    await runQuarantineCleanup();
    await checkExpiredLegalHolds();
    
    logger.info('Scheduled deletion tasks completed');

  } catch (error) {
    logger.error('Failed to handle scheduled event', {
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function runQuarantineCleanup(): Promise<void> {
  try {
    logger.info('Running quarantine cleanup');
    
    // Get files ready for permanent deletion
    const readyFiles = await deletionService.getFilesReadyForDeletion();
    
    logger.info('Found files ready for permanent deletion', {
      count: readyFiles.length
    });

    // Process files in small batches to avoid timeouts
    const batchSize = 5;
    for (let i = 0; i < readyFiles.length; i += batchSize) {
      const batch = readyFiles.slice(i, i + batchSize);
      
      const results = await Promise.allSettled(
        batch.map(file => deletionService.permanentlyDeleteFile(file))
      );

      const failures = results.filter(result => result.status === 'rejected');
      if (failures.length > 0) {
        logger.warn('Some permanent deletions failed', {
          batchIndex: Math.floor(i / batchSize),
          failureCount: failures.length,
          batchSize: batch.length
        });
      }
    }

  } catch (error) {
    logger.error('Failed to run quarantine cleanup', {
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function checkExpiredLegalHolds(): Promise<void> {
  try {
    logger.info('Checking for expired legal holds');
    
    // In a real implementation, you would:
    // 1. Query for files with legal holds that have expiration dates
    // 2. Check if any have expired
    // 3. Automatically remove expired holds (if policy allows)
    // 4. Send notifications for holds nearing expiration
    
    logger.info('Legal hold check completed');

  } catch (error) {
    logger.error('Failed to check expired legal holds', {
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}