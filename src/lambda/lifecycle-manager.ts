import { SQSEvent, SQSRecord, Context } from 'aws-lambda';
import { LifecycleManager, LifecycleTransitionEvent } from '../utils/lifecycle-manager';
import { logger } from '../utils/logger';

const lifecycleManager = new LifecycleManager(
  process.env.METADATA_TABLE_NAME!,
  process.env.EVENT_BUS_NAME!
);

export const handler = async (event: SQSEvent, context: Context) => {
  logger.info('Lifecycle manager invoked', {
    requestId: context.awsRequestId,
    recordCount: event.Records.length
  });

  const results = await Promise.allSettled(
    event.Records.map(record => processLifecycleEvent(record))
  );

  const failures = results.filter(result => result.status === 'rejected');
  
  if (failures.length > 0) {
    logger.error('Some lifecycle operations failed', {
      failureCount: failures.length,
      totalCount: results.length
    });
    
    // Return partial failure for SQS to retry failed messages
    throw new Error(`${failures.length} out of ${results.length} lifecycle operations failed`);
  }

  logger.info('All lifecycle operations completed successfully', {
    processedCount: results.length
  });
};

async function processLifecycleEvent(record: SQSRecord): Promise<void> {
  try {
    const message = JSON.parse(record.body);
    
    // Handle EventBridge events wrapped in SQS
    const eventDetail = message.detail || message;
    
    logger.info('Processing lifecycle event', {
      eventType: eventDetail.eventType,
      fileId: eventDetail.fileId
    });

    switch (eventDetail.eventType) {
      case 'storage.transition.requested':
        await handleTransitionRequest(eventDetail);
        break;
      
      case 'storage.transition.completed':
        await handleTransitionCompleted(eventDetail);
        break;
      
      case 'lifecycle.policy.update':
        await handlePolicyUpdate(eventDetail);
        break;
      
      case 'lifecycle.audit.requested':
        await handleAuditRequest(eventDetail);
        break;
      
      default:
        logger.warn('Unknown lifecycle event type', {
          eventType: eventDetail.eventType,
          fileId: eventDetail.fileId
        });
    }

  } catch (error) {
    logger.error('Failed to process lifecycle event', {
      messageId: record.messageId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleTransitionRequest(eventDetail: any): Promise<void> {
  const { fileId, bucketName, objectKey, targetStorageClass, reason } = eventDetail;
  
  try {
    // This would typically be handled by S3 lifecycle policies automatically
    // But we track the transition in our metadata
    const transitionEvent: LifecycleTransitionEvent = {
      fileId,
      bucketName,
      objectKey,
      fromStorageClass: eventDetail.currentStorageClass || 'STANDARD',
      toStorageClass: targetStorageClass,
      transitionDate: new Date().toISOString(),
      reason: reason || 'Automatic lifecycle transition'
    };

    await lifecycleManager.trackTransition(transitionEvent);
    
    logger.info('Transition request processed', {
      fileId,
      transition: `${transitionEvent.fromStorageClass} -> ${transitionEvent.toStorageClass}`
    });

  } catch (error) {
    logger.error('Failed to handle transition request', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleTransitionCompleted(eventDetail: any): Promise<void> {
  const { fileId, bucketName, objectKey, storageClass } = eventDetail;
  
  try {
    const transitionEvent: LifecycleTransitionEvent = {
      fileId,
      bucketName,
      objectKey,
      fromStorageClass: eventDetail.previousStorageClass || 'STANDARD',
      toStorageClass: storageClass,
      transitionDate: new Date().toISOString(),
      reason: 'S3 lifecycle policy execution'
    };

    await lifecycleManager.trackTransition(transitionEvent);
    
    logger.info('Transition completion tracked', {
      fileId,
      newStorageClass: storageClass
    });

  } catch (error) {
    logger.error('Failed to handle transition completion', {
      fileId,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handlePolicyUpdate(eventDetail: any): Promise<void> {
  const { bucketName, policies } = eventDetail;
  
  try {
    await lifecycleManager.createLifecyclePolicies(bucketName, policies);
    
    logger.info('Lifecycle policies updated', {
      bucketName,
      policyCount: policies.length
    });

  } catch (error) {
    logger.error('Failed to update lifecycle policies', {
      bucketName,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}

async function handleAuditRequest(eventDetail: any): Promise<void> {
  const { bucketName, storageClass, daysSinceLastAccess } = eventDetail;
  
  try {
    const eligibleFiles = await lifecycleManager.getFilesForTransition(
      storageClass,
      daysSinceLastAccess
    );
    
    logger.info('Lifecycle audit completed', {
      bucketName,
      storageClass,
      eligibleFilesCount: eligibleFiles.length
    });

    // Could publish results to another queue or topic for further processing
    
  } catch (error) {
    logger.error('Failed to handle audit request', {
      bucketName,
      error: error instanceof Error ? error.message : 'Unknown error'
    });
    throw error;
  }
}