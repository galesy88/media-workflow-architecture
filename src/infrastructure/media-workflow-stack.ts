import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEventSources from 'aws-cdk-lib/aws-lambda-event-sources';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import { Construct } from 'constructs';
import { MonitoringStack } from './monitoring/monitoring-stack';
import { XRayConfig } from './monitoring/xray-config';

export class MediaWorkflowStack extends cdk.Stack {
  public readonly mediaBucket: s3.Bucket;
  public readonly metadataTable: dynamodb.Table;
  public readonly workflowTable: dynamodb.Table;
  public readonly processingJobTable: dynamodb.Table;
  public readonly workflowLockTable: dynamodb.Table;
  public readonly eventBus: events.EventBus;
  public readonly processingQueue: sqs.Queue;
  public readonly notificationTopic: sns.Topic;
  public readonly encryptionKey: kms.Key;
  public readonly uploadApi: apigateway.RestApi;
  public readonly uploadLambda: lambda.Function;
  public readonly s3UploadHandler: lambda.Function;
  public readonly classificationLambda: lambda.Function;
  public readonly processingLambda: lambda.Function;
  public readonly lifecycleManagerLambda: lambda.Function;
  public readonly archiveHandlerLambda: lambda.Function;
  public readonly deletionHandlerLambda: lambda.Function;
  public readonly quarantineBucket: s3.Bucket;
  
  // Step Functions state machines
  public readonly imageProcessingStateMachine: sfn.StateMachine;
  public readonly videoProcessingStateMachine: sfn.StateMachine;
  public readonly documentProcessingStateMachine: sfn.StateMachine;
  public readonly genericProcessingStateMachine: sfn.StateMachine;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // KMS key for encryption
    this.encryptionKey = new kms.Key(this, 'MediaWorkflowEncryptionKey', {
      description: 'KMS key for media workflow encryption',
      enableKeyRotation: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // S3 bucket for media storage with comprehensive lifecycle policies
    this.mediaBucket = new s3.Bucket(this, 'MediaBucket', {
      bucketName: `media-workflow-${this.account}-${this.region}`,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.encryptionKey,
      versioned: true,
      lifecycleRules: [
        // Default lifecycle rule for all objects
        {
          id: 'MediaLifecycleRule-Default',
          enabled: true,
          transitions: [
            {
              storageClass: s3.StorageClass.INFREQUENT_ACCESS,
              transitionAfter: cdk.Duration.days(30),
            },
            {
              storageClass: s3.StorageClass.GLACIER,
              transitionAfter: cdk.Duration.days(90),
            },
            {
              storageClass: s3.StorageClass.DEEP_ARCHIVE,
              transitionAfter: cdk.Duration.days(365),
            },
          ],
        },
        // Lifecycle rule for large video files (faster transition)
        {
          id: 'MediaLifecycleRule-LargeVideos',
          enabled: true,
          tagFilters: {
            'mediaType': 'video',
            'sizeCategory': 'large'
          },
          transitions: [
            {
              storageClass: s3.StorageClass.INFREQUENT_ACCESS,
              transitionAfter: cdk.Duration.days(7),
            },
            {
              storageClass: s3.StorageClass.GLACIER,
              transitionAfter: cdk.Duration.days(30),
            },
            {
              storageClass: s3.StorageClass.DEEP_ARCHIVE,
              transitionAfter: cdk.Duration.days(90),
            },
          ],
        },
        // Lifecycle rule for documents (slower transition)
        {
          id: 'MediaLifecycleRule-Documents',
          enabled: true,
          tagFilters: {
            'mediaType': 'document'
          },
          transitions: [
            {
              storageClass: s3.StorageClass.INFREQUENT_ACCESS,
              transitionAfter: cdk.Duration.days(60),
            },
            {
              storageClass: s3.StorageClass.GLACIER,
              transitionAfter: cdk.Duration.days(180),
            },
            {
              storageClass: s3.StorageClass.DEEP_ARCHIVE,
              transitionAfter: cdk.Duration.days(730),
            },
          ],
        },
        // Lifecycle rule for temporary/processing files
        {
          id: 'MediaLifecycleRule-Temporary',
          enabled: true,
          prefix: 'temp/',
          expiration: cdk.Duration.days(7), // Delete temporary files after 7 days
        },
        // Lifecycle rule for incomplete multipart uploads
        {
          id: 'MediaLifecycleRule-IncompleteUploads',
          enabled: true,
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
      cors: [
        {
          allowedMethods: [
            s3.HttpMethods.GET,
            s3.HttpMethods.POST,
            s3.HttpMethods.PUT,
            s3.HttpMethods.DELETE,
          ],
          allowedOrigins: ['*'],
          allowedHeaders: ['*'],
        },
      ],
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // S3 bucket for quarantine (deleted files)
    this.quarantineBucket = new s3.Bucket(this, 'QuarantineBucket', {
      bucketName: `media-workflow-quarantine-${this.account}-${this.region}`,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.encryptionKey,
      versioned: false, // No versioning needed for quarantine
      lifecycleRules: [
        {
          id: 'QuarantineCleanupRule',
          enabled: true,
          expiration: cdk.Duration.days(35), // Auto-delete after 35 days (5 days buffer)
        },
      ],
      publicReadAccess: false,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // DynamoDB table for file metadata
    this.metadataTable = new dynamodb.Table(this, 'MetadataTable', {
      tableName: 'MediaWorkflow-FileMetadata',
      partitionKey: {
        name: 'fileId',
        type: dynamodb.AttributeType.STRING,
      },
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.encryptionKey,
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // Add GSI for querying by upload date
    this.metadataTable.addGlobalSecondaryIndex({
      indexName: 'UploadDateIndex',
      partitionKey: {
        name: 'uploadedBy',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'uploadedAt',
        type: dynamodb.AttributeType.STRING,
      },
    });

    // Add GSI for querying by status
    this.metadataTable.addGlobalSecondaryIndex({
      indexName: 'StatusIndex',
      partitionKey: {
        name: 'status',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'uploadedAt',
        type: dynamodb.AttributeType.STRING,
      },
    });

    // Add GSI for querying by media type
    this.metadataTable.addGlobalSecondaryIndex({
      indexName: 'MediaTypeIndex',
      partitionKey: {
        name: 'mediaType',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'uploadedAt',
        type: dynamodb.AttributeType.STRING,
      },
    });

    // Add GSI for querying by storage class (for lifecycle management)
    this.metadataTable.addGlobalSecondaryIndex({
      indexName: 'StorageClassIndex',
      partitionKey: {
        name: 'storageClass',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'lastAccessedAt',
        type: dynamodb.AttributeType.STRING,
      },
    });

    // DynamoDB table for workflow executions
    this.workflowTable = new dynamodb.Table(this, 'WorkflowTable', {
      tableName: 'MediaWorkflow-WorkflowExecutions',
      partitionKey: {
        name: 'executionId',
        type: dynamodb.AttributeType.STRING,
      },
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.encryptionKey,
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // Add GSI for querying by file ID
    this.workflowTable.addGlobalSecondaryIndex({
      indexName: 'FileIdIndex',
      partitionKey: {
        name: 'fileId',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'createdAt',
        type: dynamodb.AttributeType.STRING,
      },
    });

    // DynamoDB table for processing jobs
    this.processingJobTable = new dynamodb.Table(this, 'ProcessingJobTable', {
      tableName: 'MediaWorkflow-ProcessingJobs',
      partitionKey: {
        name: 'jobId',
        type: dynamodb.AttributeType.STRING,
      },
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.encryptionKey,
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // Add GSI for querying by file ID
    this.processingJobTable.addGlobalSecondaryIndex({
      indexName: 'FileIdIndex',
      partitionKey: {
        name: 'fileId',
        type: dynamodb.AttributeType.STRING,
      },
      sortKey: {
        name: 'createdAt',
        type: dynamodb.AttributeType.STRING,
      },
    });

    // DynamoDB table for workflow locks (isolation management)
    this.workflowLockTable = new dynamodb.Table(this, 'WorkflowLockTable', {
      tableName: 'MediaWorkflow-WorkflowLocks',
      partitionKey: {
        name: 'resourceId',
        type: dynamodb.AttributeType.STRING,
      },
      encryption: dynamodb.TableEncryption.CUSTOMER_MANAGED,
      encryptionKey: this.encryptionKey,
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      timeToLiveAttribute: 'ttl', // Enable TTL for automatic cleanup
      pointInTimeRecovery: true,
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development
    });

    // EventBridge custom bus
    this.eventBus = new events.EventBus(this, 'MediaWorkflowEventBus', {
      eventBusName: 'MediaWorkflowEventBus',
    });

    // Dead letter queue for failed messages
    const deadLetterQueue = new sqs.Queue(this, 'ProcessingDeadLetterQueue', {
      queueName: 'MediaWorkflow-ProcessingDLQ',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      retentionPeriod: cdk.Duration.days(14),
    });

    // Dead letter queue for classification messages
    const classificationDeadLetterQueue = new sqs.Queue(this, 'ClassificationDeadLetterQueue', {
      queueName: 'MediaWorkflow-ClassificationDLQ',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      retentionPeriod: cdk.Duration.days(14),
    });

    // Dead letter queue for archive messages
    const archiveDeadLetterQueue = new sqs.Queue(this, 'ArchiveDeadLetterQueue', {
      queueName: 'MediaWorkflow-ArchiveDLQ',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      retentionPeriod: cdk.Duration.days(14),
    });

    // SQS queue for processing jobs
    this.processingQueue = new sqs.Queue(this, 'ProcessingQueue', {
      queueName: 'MediaWorkflow-ProcessingQueue',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      visibilityTimeout: cdk.Duration.minutes(15),
      receiveMessageWaitTime: cdk.Duration.seconds(20),
      deadLetterQueue: {
        queue: deadLetterQueue,
        maxReceiveCount: 3,
      },
    });

    // SQS queue for classification jobs
    const classificationQueue = new sqs.Queue(this, 'ClassificationQueue', {
      queueName: 'MediaWorkflow-ClassificationQueue',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      visibilityTimeout: cdk.Duration.minutes(10),
      receiveMessageWaitTime: cdk.Duration.seconds(20),
      deadLetterQueue: {
        queue: classificationDeadLetterQueue,
        maxReceiveCount: 3,
      },
    });

    // SQS queue for archive jobs
    const archiveQueue = new sqs.Queue(this, 'ArchiveQueue', {
      queueName: 'MediaWorkflow-ArchiveQueue',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      visibilityTimeout: cdk.Duration.minutes(30),
      receiveMessageWaitTime: cdk.Duration.seconds(20),
      deadLetterQueue: {
        queue: archiveDeadLetterQueue,
        maxReceiveCount: 3,
      },
    });

    // Queue access policies for EventBridge
    const eventBridgeQueuePolicy = new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      principals: [new iam.ServicePrincipal('events.amazonaws.com')],
      actions: ['sqs:SendMessage'],
      resources: [
        this.processingQueue.queueArn,
        classificationQueue.queueArn,
        archiveQueue.queueArn,
      ],
      conditions: {
        StringEquals: {
          'aws:SourceAccount': this.account,
        },
      },
    });

    // Apply the policy to all queues
    this.processingQueue.addToResourcePolicy(eventBridgeQueuePolicy);
    classificationQueue.addToResourcePolicy(eventBridgeQueuePolicy);
    archiveQueue.addToResourcePolicy(eventBridgeQueuePolicy);

    // Dead letter queue monitoring policy
    const dlqMonitoringPolicy = new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      principals: [new iam.ServicePrincipal('cloudwatch.amazonaws.com')],
      actions: [
        'sqs:GetQueueAttributes',
        'sqs:GetQueueUrl',
      ],
      resources: [
        deadLetterQueue.queueArn,
        classificationDeadLetterQueue.queueArn,
        archiveDeadLetterQueue.queueArn,
      ],
    });

    deadLetterQueue.addToResourcePolicy(dlqMonitoringPolicy);
    classificationDeadLetterQueue.addToResourcePolicy(dlqMonitoringPolicy);
    archiveDeadLetterQueue.addToResourcePolicy(dlqMonitoringPolicy);

    // SNS topics for different notification types
    this.notificationTopic = new sns.Topic(this, 'NotificationTopic', {
      topicName: 'MediaWorkflow-Notifications',
      masterKey: this.encryptionKey,
      displayName: 'Media Workflow General Notifications',
    });

    // SNS topic for error notifications
    const errorNotificationTopic = new sns.Topic(this, 'ErrorNotificationTopic', {
      topicName: 'MediaWorkflow-ErrorNotifications',
      masterKey: this.encryptionKey,
      displayName: 'Media Workflow Error Notifications',
    });

    // SNS topic for workflow status notifications
    const workflowNotificationTopic = new sns.Topic(this, 'WorkflowNotificationTopic', {
      topicName: 'MediaWorkflow-WorkflowNotifications',
      masterKey: this.encryptionKey,
      displayName: 'Media Workflow Status Notifications',
    });

    // SNS topic for archive notifications
    const archiveNotificationTopic = new sns.Topic(this, 'ArchiveNotificationTopic', {
      topicName: 'MediaWorkflow-ArchiveNotifications',
      masterKey: this.encryptionKey,
      displayName: 'Media Workflow Archive Notifications',
    });

    // Topic policies for EventBridge access
    const eventBridgeTopicPolicy = new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      principals: [new iam.ServicePrincipal('events.amazonaws.com')],
      actions: ['sns:Publish'],
      resources: [
        this.notificationTopic.topicArn,
        errorNotificationTopic.topicArn,
        workflowNotificationTopic.topicArn,
        archiveNotificationTopic.topicArn,
      ],
      conditions: {
        StringEquals: {
          'aws:SourceAccount': this.account,
        },
      },
    });

    // Apply policies to all topics
    this.notificationTopic.addToResourcePolicy(eventBridgeTopicPolicy);
    errorNotificationTopic.addToResourcePolicy(eventBridgeTopicPolicy);
    workflowNotificationTopic.addToResourcePolicy(eventBridgeTopicPolicy);
    archiveNotificationTopic.addToResourcePolicy(eventBridgeTopicPolicy);

    // Create IAM role for Step Functions execution from EventBridge (moved up)
    const stepFunctionsExecutionRole = new iam.Role(this, 'StepFunctionsExecutionRole', {
      assumedBy: new iam.ServicePrincipal('events.amazonaws.com'),
      inlinePolicies: {
        StepFunctionsExecutionPolicy: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: ['states:StartExecution'],
              resources: [
                // Note: State machine ARNs will be added after creation
                `arn:aws:states:${this.region}:${this.account}:stateMachine:MediaWorkflow-*`
              ]
            })
          ]
        })
      }
    });

    // Create Step Functions state machines (must be created before EventBridge rules that reference them)
    this.imageProcessingStateMachine = new sfn.StateMachine(this, 'ImageProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-ImageProcessing',
      definition: new sfn.Pass(this, 'ImageProcessingPlaceholder', {
        comment: 'Placeholder for image processing workflow'
      }),
      timeout: cdk.Duration.minutes(30)
    });

    this.videoProcessingStateMachine = new sfn.StateMachine(this, 'VideoProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-VideoProcessing',
      definition: new sfn.Pass(this, 'VideoProcessingPlaceholder', {
        comment: 'Placeholder for video processing workflow'
      }),
      timeout: cdk.Duration.hours(2)
    });

    this.documentProcessingStateMachine = new sfn.StateMachine(this, 'DocumentProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-DocumentProcessing',
      definition: new sfn.Pass(this, 'DocumentProcessingPlaceholder', {
        comment: 'Placeholder for document processing workflow'
      }),
      timeout: cdk.Duration.minutes(45)
    });

    this.genericProcessingStateMachine = new sfn.StateMachine(this, 'GenericProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-GenericProcessing',
      definition: new sfn.Pass(this, 'GenericProcessingPlaceholder', {
        comment: 'Placeholder for generic processing workflow'
      }),
      timeout: cdk.Duration.minutes(20)
    });

    // EventBridge rules for routing events to appropriate targets
    
    // Rule for file upload events - route to classification queue
    new events.Rule(this, 'FileUploadRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-FileUploadRule',
      description: 'Route file upload events to classification queue',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['File Upload'],
        detail: {
          eventType: ['file.uploaded'],
        },
      },
      targets: [
        new targets.SqsQueue(classificationQueue, {
          messageGroupId: 'classification',
        }),
        new targets.SnsTopic(this.notificationTopic, {
          message: events.RuleTargetInput.fromText(
            'File uploaded: ${detail.fileName} (${detail.fileId})'
          ),
        }),
      ],
    });

    // Rule for classification complete events - route to processing queue
    new events.Rule(this, 'ClassificationCompleteRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-ClassificationCompleteRule',
      description: 'Route classification complete events to processing queue',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Classification Complete'],
        detail: {
          eventType: ['file.classified'],
        },
      },
      targets: [
        new targets.SqsQueue(this.processingQueue, {
          messageGroupId: 'processing',
        }),
      ],
    });

    // Rule for processing complete events - route to notifications
    new events.Rule(this, 'ProcessingCompleteRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-ProcessingCompleteRule',
      description: 'Route processing complete events to notifications',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Processing Complete'],
        detail: {
          eventType: ['file.processed'],
        },
      },
      targets: [
        new targets.SnsTopic(this.notificationTopic, {
          message: events.RuleTargetInput.fromText(
            'Processing complete: ${detail.fileName} (${detail.fileId})'
          ),
        }),
      ],
    });

    // Rule for archive events - route to archive queue
    new events.Rule(this, 'ArchiveRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-ArchiveRule',
      description: 'Route archive events to archive queue',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Archive Request'],
        detail: {
          eventType: ['file.archive'],
        },
      },
      targets: [
        new targets.SqsQueue(archiveQueue, {
          messageGroupId: 'archive',
        }),
      ],
    });

    // Rule for error events - route to error notifications
    new events.Rule(this, 'ErrorRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-ErrorRule',
      description: 'Route error events to error notifications for alerting',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Error'],
        detail: {
          eventType: ['error.processing', 'error.classification', 'error.upload'],
        },
      },
      targets: [
        new targets.SnsTopic(errorNotificationTopic, {
          message: events.RuleTargetInput.fromText(
            'Error occurred: ${detail.errorMessage} for file ${detail.fileId}'
          ),
        }),
      ],
    });

    // Rule for workflow events - route to workflow notifications
    new events.Rule(this, 'WorkflowRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-WorkflowRule',
      description: 'Route workflow events to workflow notifications',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Workflow Event'],
        detail: {
          eventType: ['workflow.started', 'workflow.completed', 'workflow.failed'],
        },
      },
      targets: [
        new targets.SnsTopic(workflowNotificationTopic, {
          message: events.RuleTargetInput.fromText(
            'Workflow ${detail.eventType}: ${detail.workflowId} for file ${detail.fileId}'
          ),
        }),
      ],
    });

    // Rule to trigger Step Functions workflows based on classification results
    new events.Rule(this, 'TriggerWorkflowRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-TriggerWorkflowRule',
      description: 'Trigger appropriate Step Functions workflow based on file classification',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Classification Complete'],
        detail: {
          eventType: ['file.classified'],
        },
      },
      targets: [
        // Route to image processing workflow
        new targets.SfnStateMachine(this.imageProcessingStateMachine, {
          input: events.RuleTargetInput.fromObject({
            fileId: events.EventField.fromPath('$.detail.fileId'),
            fileName: events.EventField.fromPath('$.detail.fileName'),
            mediaType: events.EventField.fromPath('$.detail.mediaType'),
            bucketName: events.EventField.fromPath('$.detail.bucketName'),
            objectKey: events.EventField.fromPath('$.detail.objectKey'),
            metadata: events.EventField.fromPath('$.detail.classification'),
            processingRequests: events.EventField.fromPath('$.detail.processingRequests')
          }),
          role: stepFunctionsExecutionRole
        }),
        // Route to video processing workflow
        new targets.SfnStateMachine(this.videoProcessingStateMachine, {
          input: events.RuleTargetInput.fromObject({
            fileId: events.EventField.fromPath('$.detail.fileId'),
            fileName: events.EventField.fromPath('$.detail.fileName'),
            mediaType: events.EventField.fromPath('$.detail.mediaType'),
            bucketName: events.EventField.fromPath('$.detail.bucketName'),
            objectKey: events.EventField.fromPath('$.detail.objectKey'),
            metadata: events.EventField.fromPath('$.detail.classification'),
            processingRequests: events.EventField.fromPath('$.detail.processingRequests')
          }),
          role: stepFunctionsExecutionRole
        }),
        // Route to document processing workflow
        new targets.SfnStateMachine(this.documentProcessingStateMachine, {
          input: events.RuleTargetInput.fromObject({
            fileId: events.EventField.fromPath('$.detail.fileId'),
            fileName: events.EventField.fromPath('$.detail.fileName'),
            mediaType: events.EventField.fromPath('$.detail.mediaType'),
            bucketName: events.EventField.fromPath('$.detail.bucketName'),
            objectKey: events.EventField.fromPath('$.detail.objectKey'),
            metadata: events.EventField.fromPath('$.detail.classification'),
            processingRequests: events.EventField.fromPath('$.detail.processingRequests')
          }),
          role: stepFunctionsExecutionRole
        }),
        // Route to generic processing workflow
        new targets.SfnStateMachine(this.genericProcessingStateMachine, {
          input: events.RuleTargetInput.fromObject({
            fileId: events.EventField.fromPath('$.detail.fileId'),
            fileName: events.EventField.fromPath('$.detail.fileName'),
            mediaType: events.EventField.fromPath('$.detail.mediaType'),
            bucketName: events.EventField.fromPath('$.detail.bucketName'),
            objectKey: events.EventField.fromPath('$.detail.objectKey'),
            metadata: events.EventField.fromPath('$.detail.classification'),
            processingRequests: events.EventField.fromPath('$.detail.processingRequests')
          }),
          role: stepFunctionsExecutionRole
        })
      ],
    });

    // Rule for archive events - route to archive notifications
    new events.Rule(this, 'ArchiveNotificationRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-ArchiveNotificationRule',
      description: 'Route archive completion events to archive notifications',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Archive Complete'],
        detail: {
          eventType: ['file.archived'],
        },
      },
      targets: [
        new targets.SnsTopic(archiveNotificationTopic, {
          message: events.RuleTargetInput.fromText(
            'File archived: ${detail.fileName} moved to ${detail.toStorageClass}'
          ),
        }),
      ],
    });

    // Create a separate queue for archive operations (moved up before usage)
    const archiveOperationsQueue = new sqs.Queue(this, 'ArchiveOperationsQueue', {
      queueName: 'MediaWorkflow-ArchiveOperationsQueue',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      visibilityTimeout: cdk.Duration.minutes(20),
      receiveMessageWaitTime: cdk.Duration.seconds(20),
      deadLetterQueue: {
        queue: archiveDeadLetterQueue,
        maxReceiveCount: 3,
      },
    });

    // Rule for archive requests - route to archive operations queue
    new events.Rule(this, 'ArchiveRequestRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-ArchiveRequestRule',
      description: 'Route archive requests to archive operations queue',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Archive Request', 'Retrieval Request'],
        detail: {
          eventType: ['archive.requested', 'retrieval.requested'],
        },
      },
      targets: [
        new targets.SqsQueue(archiveOperationsQueue, {
          messageGroupId: 'archive-operations',
        }),
      ],
    });

    // Rule for archive events - route to archive notifications
    new events.Rule(this, 'ArchiveEventRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-ArchiveEventRule',
      description: 'Route archive events to notifications',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Archive Event'],
        detail: {
          eventType: ['archive.started', 'archive.completed', 'retrieval.started', 'retrieval.completed'],
        },
      },
      targets: [
        new targets.SnsTopic(archiveNotificationTopic, {
          message: events.RuleTargetInput.fromText(
            'Archive event: ${detail.eventType} for file ${detail.fileId}'
          ),
        }),
      ],
    });

    // Create a separate queue for deletion operations (moved up before usage)
    const deletionOperationsQueue = new sqs.Queue(this, 'DeletionOperationsQueue', {
      queueName: 'MediaWorkflow-DeletionOperationsQueue',
      encryption: sqs.QueueEncryption.KMS,
      encryptionMasterKey: this.encryptionKey,
      visibilityTimeout: cdk.Duration.minutes(20),
      receiveMessageWaitTime: cdk.Duration.seconds(20),
      deadLetterQueue: {
        queue: archiveDeadLetterQueue, // Reuse archive DLQ
        maxReceiveCount: 3,
      },
    });

    // Rule for deletion requests - route to deletion operations queue
    new events.Rule(this, 'DeletionRequestRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-DeletionRequestRule',
      description: 'Route deletion requests to deletion operations queue',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Deletion Request', 'Legal Hold Request'],
        detail: {
          eventType: ['deletion.requested', 'restoration.requested', 'legal_hold.apply', 'legal_hold.remove'],
        },
      },
      targets: [
        new targets.SqsQueue(deletionOperationsQueue, {
          messageGroupId: 'deletion-operations',
        }),
      ],
    });

    // Rule for deletion events - route to notifications
    new events.Rule(this, 'DeletionEventRule', {
      eventBus: this.eventBus,
      ruleName: 'MediaWorkflow-DeletionEventRule',
      description: 'Route deletion events to notifications',
      eventPattern: {
        source: ['media-workflow'],
        detailType: ['Deletion Event'],
        detail: {
          eventType: ['file.quarantined', 'file.deleted', 'file.restored', 'file.permanently_deleted', 'legal_hold.applied', 'legal_hold.removed'],
        },
      },
      targets: [
        new targets.SnsTopic(this.notificationTopic, {
          message: events.RuleTargetInput.fromText(
            'Deletion event: ${detail.eventType} for file ${detail.fileId}'
          ),
        }),
      ],
    });

    // Lambda function for file upload handling
    this.uploadLambda = new lambda.Function(this, 'UploadLambda', {
      functionName: 'MediaWorkflow-UploadHandler',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'upload.handler',
      code: lambda.Code.fromAsset('src/lambda'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 512,
      environment: {
        MEDIA_BUCKET_NAME: this.mediaBucket.bucketName,
        METADATA_TABLE_NAME: this.metadataTable.tableName,
        EVENT_BUS_NAME: this.eventBus.eventBusName,
        NOTIFICATION_TOPIC_ARN: this.notificationTopic.topicArn,
        KMS_KEY_ID: this.encryptionKey.keyId,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant permissions to the upload Lambda
    this.mediaBucket.grantReadWrite(this.uploadLambda);
    this.metadataTable.grantReadWriteData(this.uploadLambda);
    this.eventBus.grantPutEventsTo(this.uploadLambda);
    this.notificationTopic.grantPublish(this.uploadLambda);
    this.encryptionKey.grantEncryptDecrypt(this.uploadLambda);

    // Lambda function for S3 upload event handling
    this.s3UploadHandler = new lambda.Function(this, 'S3UploadHandler', {
      functionName: 'MediaWorkflow-S3UploadHandler',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 's3-upload-handler.handler',
      code: lambda.Code.fromAsset('src/lambda'),
      timeout: cdk.Duration.minutes(5),
      memorySize: 512,
      environment: {
        METADATA_TABLE_NAME: this.metadataTable.tableName,
        EVENT_BUS_NAME: this.eventBus.eventBusName,
        NOTIFICATION_TOPIC_ARN: this.notificationTopic.topicArn,
        KMS_KEY_ID: this.encryptionKey.keyId,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant permissions to the S3 upload handler
    this.mediaBucket.grantRead(this.s3UploadHandler);
    this.metadataTable.grantReadWriteData(this.s3UploadHandler);
    this.eventBus.grantPutEventsTo(this.s3UploadHandler);
    this.notificationTopic.grantPublish(this.s3UploadHandler);
    this.encryptionKey.grantEncryptDecrypt(this.s3UploadHandler);

    // Configure S3 to trigger the upload handler on object creation
    this.mediaBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(this.s3UploadHandler),
      { prefix: 'uploads/' }
    );

    // Lambda function for media classification
    this.classificationLambda = new lambda.Function(this, 'ClassificationLambda', {
      functionName: 'MediaWorkflow-ClassificationHandler',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'classification.handler',
      code: lambda.Code.fromAsset('src/lambda'),
      timeout: cdk.Duration.minutes(10),
      memorySize: 1024,
      environment: {
        METADATA_TABLE_NAME: this.metadataTable.tableName,
        EVENT_BUS_NAME: this.eventBus.eventBusName,
        KMS_KEY_ID: this.encryptionKey.keyId,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant permissions to the classification Lambda
    this.mediaBucket.grantRead(this.classificationLambda);
    this.metadataTable.grantReadWriteData(this.classificationLambda);
    this.eventBus.grantPutEventsTo(this.classificationLambda);
    this.encryptionKey.grantEncryptDecrypt(this.classificationLambda);

    // Grant Rekognition and Textract permissions
    this.classificationLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        'rekognition:DetectLabels',
        'rekognition:DetectFaces',
        'rekognition:DetectText',
        'textract:AnalyzeDocument',
        'textract:DetectDocumentText',
      ],
      resources: ['*'],
    }));

    // Configure SQS to trigger classification Lambda
    classificationQueue.grantConsumeMessages(this.classificationLambda);
    this.classificationLambda.addEventSource(new lambdaEventSources.SqsEventSource(classificationQueue, {
      batchSize: 1,
      maxBatchingWindow: cdk.Duration.seconds(5),
    }));

    // Lambda function for media processing
    this.processingLambda = new lambda.Function(this, 'ProcessingLambda', {
      functionName: 'MediaWorkflow-ProcessingHandler',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'media-processor.handler',
      code: lambda.Code.fromAsset('src/lambda'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 2048,
      environment: {
        MEDIA_BUCKET_NAME: this.mediaBucket.bucketName,
        METADATA_TABLE_NAME: this.metadataTable.tableName,
        PROCESSING_JOB_TABLE_NAME: this.processingJobTable.tableName,
        EVENT_BUS_NAME: this.eventBus.eventBusName,
        KMS_KEY_ID: this.encryptionKey.keyId,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant permissions to the processing Lambda
    this.mediaBucket.grantReadWrite(this.processingLambda);
    this.metadataTable.grantReadWriteData(this.processingLambda);
    this.processingJobTable.grantReadWriteData(this.processingLambda);
    this.eventBus.grantPutEventsTo(this.processingLambda);
    this.encryptionKey.grantEncryptDecrypt(this.processingLambda);

    // Configure SQS to trigger processing Lambda
    this.processingQueue.grantConsumeMessages(this.processingLambda);
    this.processingLambda.addEventSource(new lambdaEventSources.SqsEventSource(this.processingQueue, {
      batchSize: 1,
      maxBatchingWindow: cdk.Duration.seconds(10),
    }));

    // Lambda function for lifecycle management
    this.lifecycleManagerLambda = new lambda.Function(this, 'LifecycleManagerLambda', {
      functionName: 'MediaWorkflow-LifecycleManager',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'lifecycle-manager.handler',
      code: lambda.Code.fromAsset('src/lambda'),
      timeout: cdk.Duration.minutes(10),
      memorySize: 512,
      environment: {
        METADATA_TABLE_NAME: this.metadataTable.tableName,
        EVENT_BUS_NAME: this.eventBus.eventBusName,
        KMS_KEY_ID: this.encryptionKey.keyId,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant permissions to the lifecycle manager Lambda
    this.metadataTable.grantReadWriteData(this.lifecycleManagerLambda);
    this.eventBus.grantPutEventsTo(this.lifecycleManagerLambda);
    this.encryptionKey.grantEncryptDecrypt(this.lifecycleManagerLambda);
    
    // Grant S3 lifecycle management permissions
    this.lifecycleManagerLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        's3:GetBucketLifecycleConfiguration',
        's3:PutBucketLifecycleConfiguration',
        's3:GetObjectTagging',
        's3:PutObjectTagging',
      ],
      resources: [
        this.mediaBucket.bucketArn,
        `${this.mediaBucket.bucketArn}/*`,
      ],
    }));

    // Configure SQS to trigger lifecycle manager Lambda
    archiveQueue.grantConsumeMessages(this.lifecycleManagerLambda);
    this.lifecycleManagerLambda.addEventSource(new lambdaEventSources.SqsEventSource(archiveQueue, {
      batchSize: 5,
      maxBatchingWindow: cdk.Duration.seconds(20),
    }));

    // Lambda function for archive handling
    this.archiveHandlerLambda = new lambda.Function(this, 'ArchiveHandlerLambda', {
      functionName: 'MediaWorkflow-ArchiveHandler',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'archive-handler.handler',
      code: lambda.Code.fromAsset('src/lambda'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 1024,
      environment: {
        METADATA_TABLE_NAME: this.metadataTable.tableName,
        EVENT_BUS_NAME: this.eventBus.eventBusName,
        NOTIFICATION_TOPIC_ARN: this.notificationTopic.topicArn,
        KMS_KEY_ID: this.encryptionKey.keyId,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant permissions to the archive handler Lambda
    this.metadataTable.grantReadWriteData(this.archiveHandlerLambda);
    this.eventBus.grantPutEventsTo(this.archiveHandlerLambda);
    this.notificationTopic.grantPublish(this.archiveHandlerLambda);
    this.encryptionKey.grantEncryptDecrypt(this.archiveHandlerLambda);
    
    // Grant S3 archive and restore permissions
    this.archiveHandlerLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        's3:RestoreObject',
        's3:GetObject',
        's3:GetObjectVersion',
        's3:PutObject',
        's3:CopyObject',
        's3:DeleteObject',
        's3:GetObjectTagging',
        's3:PutObjectTagging',
      ],
      resources: [
        `${this.mediaBucket.bucketArn}/*`,
      ],
    }));

    // Configure SQS to trigger archive handler Lambda
    archiveOperationsQueue.grantConsumeMessages(this.archiveHandlerLambda);
    this.archiveHandlerLambda.addEventSource(new lambdaEventSources.SqsEventSource(archiveOperationsQueue, {
      batchSize: 3,
      maxBatchingWindow: cdk.Duration.seconds(30),
    }));

    // Lambda function for deletion and quarantine handling
    this.deletionHandlerLambda = new lambda.Function(this, 'DeletionHandlerLambda', {
      functionName: 'MediaWorkflow-DeletionHandler',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'deletion-handler.handler',
      code: lambda.Code.fromAsset('src/lambda'),
      timeout: cdk.Duration.minutes(15),
      memorySize: 1024,
      environment: {
        METADATA_TABLE_NAME: this.metadataTable.tableName,
        EVENT_BUS_NAME: this.eventBus.eventBusName,
        NOTIFICATION_TOPIC_ARN: this.notificationTopic.topicArn,
        QUARANTINE_BUCKET_NAME: this.quarantineBucket.bucketName,
        QUARANTINE_PERIOD_DAYS: '30',
        KMS_KEY_ID: this.encryptionKey.keyId,
      },
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant permissions to the deletion handler Lambda
    this.metadataTable.grantReadWriteData(this.deletionHandlerLambda);
    this.eventBus.grantPutEventsTo(this.deletionHandlerLambda);
    this.notificationTopic.grantPublish(this.deletionHandlerLambda);
    this.encryptionKey.grantEncryptDecrypt(this.deletionHandlerLambda);
    
    // Grant S3 deletion and quarantine permissions
    this.deletionHandlerLambda.addToRolePolicy(new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        's3:GetObject',
        's3:DeleteObject',
        's3:CopyObject',
        's3:PutObject',
        's3:GetObjectTagging',
        's3:PutObjectTagging',
      ],
      resources: [
        `${this.mediaBucket.bucketArn}/*`,
        `${this.quarantineBucket.bucketArn}/*`,
      ],
    }));

    // Configure SQS to trigger deletion handler Lambda
    deletionOperationsQueue.grantConsumeMessages(this.deletionHandlerLambda);
    this.deletionHandlerLambda.addEventSource(new lambdaEventSources.SqsEventSource(deletionOperationsQueue, {
      batchSize: 3,
      maxBatchingWindow: cdk.Duration.seconds(30),
    }));

    // Create Step Functions state machines (temporarily disabled due to build issues)
    // TODO: Fix step-functions-definitions.ts to use proper CDK construct patterns
    /*
    const workflowConfig = {
      classificationLambda: this.classificationLambda,
      processingLambda: this.processingLambda,
      notificationTopic: this.notificationTopic,
      metadataTable: this.metadataTable,
      workflowTable: this.workflowTable
    };

    // Image processing workflow
    this.imageProcessingStateMachine = new sfn.StateMachine(this, 'ImageProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-ImageProcessing',
      definition: createImageProcessingWorkflow(workflowConfig),
      timeout: cdk.Duration.minutes(30),
      logs: {
        destination: new logs.LogGroup(this, 'ImageWorkflowLogGroup', {
          logGroupName: '/aws/stepfunctions/MediaWorkflow-ImageProcessing',
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY
        }),
        level: sfn.LogLevel.ALL,
        includeExecutionData: true
      }
    });

    // Video processing workflow
    this.videoProcessingStateMachine = new sfn.StateMachine(this, 'VideoProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-VideoProcessing',
      definition: createVideoProcessingWorkflow(workflowConfig),
      timeout: cdk.Duration.hours(2),
      logs: {
        destination: new logs.LogGroup(this, 'VideoWorkflowLogGroup', {
          logGroupName: '/aws/stepfunctions/MediaWorkflow-VideoProcessing',
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY
        }),
        level: sfn.LogLevel.ALL,
        includeExecutionData: true
      }
    });

    // Document processing workflow
    this.documentProcessingStateMachine = new sfn.StateMachine(this, 'DocumentProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-DocumentProcessing',
      definition: createDocumentProcessingWorkflow(workflowConfig),
      timeout: cdk.Duration.minutes(45),
      logs: {
        destination: new logs.LogGroup(this, 'DocumentWorkflowLogGroup', {
          logGroupName: '/aws/stepfunctions/MediaWorkflow-DocumentProcessing',
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY
        }),
        level: sfn.LogLevel.ALL,
        includeExecutionData: true
      }
    });

    // Generic processing workflow
    this.genericProcessingStateMachine = new sfn.StateMachine(this, 'GenericProcessingStateMachine', {
      stateMachineName: 'MediaWorkflow-GenericProcessing',
      definition: createGenericProcessingWorkflow(workflowConfig),
      timeout: cdk.Duration.minutes(20),
      logs: {
        destination: new logs.LogGroup(this, 'GenericWorkflowLogGroup', {
          logGroupName: '/aws/stepfunctions/MediaWorkflow-GenericProcessing',
          retention: logs.RetentionDays.ONE_MONTH,
          removalPolicy: cdk.RemovalPolicy.DESTROY
        }),
        level: sfn.LogLevel.ALL,
        includeExecutionData: true
      }
    });
    */

    // Grant Step Functions permissions to invoke Lambda functions
    this.classificationLambda.grantInvoke(this.imageProcessingStateMachine);
    this.classificationLambda.grantInvoke(this.videoProcessingStateMachine);
    this.classificationLambda.grantInvoke(this.documentProcessingStateMachine);
    this.classificationLambda.grantInvoke(this.genericProcessingStateMachine);

    this.processingLambda.grantInvoke(this.imageProcessingStateMachine);
    this.processingLambda.grantInvoke(this.videoProcessingStateMachine);
    this.processingLambda.grantInvoke(this.documentProcessingStateMachine);
    this.processingLambda.grantInvoke(this.genericProcessingStateMachine);

    // Grant Step Functions permissions to access DynamoDB and SNS
    this.metadataTable.grantReadWriteData(this.imageProcessingStateMachine);
    this.metadataTable.grantReadWriteData(this.videoProcessingStateMachine);
    this.metadataTable.grantReadWriteData(this.documentProcessingStateMachine);
    this.metadataTable.grantReadWriteData(this.genericProcessingStateMachine);

    this.workflowTable.grantReadWriteData(this.imageProcessingStateMachine);
    this.workflowTable.grantReadWriteData(this.videoProcessingStateMachine);
    this.workflowTable.grantReadWriteData(this.documentProcessingStateMachine);
    this.workflowTable.grantReadWriteData(this.genericProcessingStateMachine);

    this.notificationTopic.grantPublish(this.imageProcessingStateMachine);
    this.notificationTopic.grantPublish(this.videoProcessingStateMachine);
    this.notificationTopic.grantPublish(this.documentProcessingStateMachine);
    this.notificationTopic.grantPublish(this.genericProcessingStateMachine);

    // API Gateway for upload endpoints
    this.uploadApi = new apigateway.RestApi(this, 'UploadApi', {
      restApiName: 'MediaWorkflow-UploadAPI',
      description: 'API for media file upload and management',
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: ['Content-Type', 'X-Amz-Date', 'Authorization', 'X-Api-Key'],
      },
      deployOptions: {
        stageName: 'v1',
        throttlingRateLimit: 100,
        throttlingBurstLimit: 200,
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
        dataTraceEnabled: true,
        metricsEnabled: true,
      },
    });

    // API Key for authentication
    const apiKey = this.uploadApi.addApiKey('UploadApiKey', {
      apiKeyName: 'MediaWorkflow-UploadKey',
      description: 'API key for media upload endpoints',
    });

    // Usage plan with rate limiting
    const usagePlan = this.uploadApi.addUsagePlan('UploadUsagePlan', {
      name: 'MediaWorkflow-UploadPlan',
      description: 'Usage plan for media upload API',
      throttle: {
        rateLimit: 100,
        burstLimit: 200,
      },
      quota: {
        limit: 10000,
        period: apigateway.Period.DAY,
      },
    });

    usagePlan.addApiKey(apiKey);
    usagePlan.addApiStage({
      stage: this.uploadApi.deploymentStage,
    });

    // Upload endpoints
    const uploadResource = this.uploadApi.root.addResource('upload');
    
    // POST /upload - Direct file upload
    uploadResource.addMethod('POST', new apigateway.LambdaIntegration(this.uploadLambda), {
      apiKeyRequired: true,
      requestValidator: new apigateway.RequestValidator(this, 'UploadRequestValidator', {
        restApi: this.uploadApi,
        validateRequestBody: true,
        validateRequestParameters: true,
      }),
      requestModels: {
        'application/json': new apigateway.Model(this, 'UploadRequestModel', {
          restApi: this.uploadApi,
          contentType: 'application/json',
          schema: {
            type: apigateway.JsonSchemaType.OBJECT,
            properties: {
              fileName: { type: apigateway.JsonSchemaType.STRING },
              fileSize: { type: apigateway.JsonSchemaType.NUMBER },
              contentType: { type: apigateway.JsonSchemaType.STRING },
              metadata: { type: apigateway.JsonSchemaType.OBJECT },
            },
            required: ['fileName', 'fileSize', 'contentType'],
          },
        }),
      },
    });

    // GET /upload/presigned - Generate presigned URL for large files
    const presignedResource = uploadResource.addResource('presigned');
    presignedResource.addMethod('GET', new apigateway.LambdaIntegration(this.uploadLambda), {
      apiKeyRequired: true,
      requestParameters: {
        'method.request.querystring.fileName': true,
        'method.request.querystring.fileSize': true,
        'method.request.querystring.contentType': true,
      },
    });

    // GET /upload/{fileId} - Get file metadata
    const fileResource = uploadResource.addResource('{fileId}');
    fileResource.addMethod('GET', new apigateway.LambdaIntegration(this.uploadLambda), {
      apiKeyRequired: true,
    });

    // DELETE /upload/{fileId} - Delete file
    fileResource.addMethod('DELETE', new apigateway.LambdaIntegration(this.uploadLambda), {
      apiKeyRequired: true,
    });

    // Output important ARNs and names
    new cdk.CfnOutput(this, 'MediaBucketName', {
      value: this.mediaBucket.bucketName,
      description: 'Name of the media storage bucket',
    });

    new cdk.CfnOutput(this, 'MetadataTableName', {
      value: this.metadataTable.tableName,
      description: 'Name of the metadata DynamoDB table',
    });

    new cdk.CfnOutput(this, 'WorkflowTableName', {
      value: this.workflowTable.tableName,
      description: 'Name of the workflow executions DynamoDB table',
    });

    new cdk.CfnOutput(this, 'WorkflowLockTableName', {
      value: this.workflowLockTable.tableName,
      description: 'Name of the workflow locks DynamoDB table',
    });

    new cdk.CfnOutput(this, 'EventBusArn', {
      value: this.eventBus.eventBusArn,
      description: 'ARN of the custom EventBridge bus',
    });

    new cdk.CfnOutput(this, 'ProcessingQueueUrl', {
      value: this.processingQueue.queueUrl,
      description: 'URL of the processing SQS queue',
    });

    new cdk.CfnOutput(this, 'ClassificationQueueUrl', {
      value: classificationQueue.queueUrl,
      description: 'URL of the classification SQS queue',
    });

    new cdk.CfnOutput(this, 'ArchiveQueueUrl', {
      value: archiveQueue.queueUrl,
      description: 'URL of the archive SQS queue',
    });

    new cdk.CfnOutput(this, 'NotificationTopicArn', {
      value: this.notificationTopic.topicArn,
      description: 'ARN of the general notification SNS topic',
    });

    new cdk.CfnOutput(this, 'ErrorNotificationTopicArn', {
      value: errorNotificationTopic.topicArn,
      description: 'ARN of the error notification SNS topic',
    });

    new cdk.CfnOutput(this, 'WorkflowNotificationTopicArn', {
      value: workflowNotificationTopic.topicArn,
      description: 'ARN of the workflow notification SNS topic',
    });

    new cdk.CfnOutput(this, 'ArchiveNotificationTopicArn', {
      value: archiveNotificationTopic.topicArn,
      description: 'ARN of the archive notification SNS topic',
    });

    new cdk.CfnOutput(this, 'UploadApiUrl', {
      value: this.uploadApi.url,
      description: 'URL of the upload API Gateway',
    });

    new cdk.CfnOutput(this, 'UploadApiKeyId', {
      value: apiKey.keyId,
      description: 'ID of the upload API key',
    });

    // Step Functions state machine outputs
    new cdk.CfnOutput(this, 'ImageProcessingStateMachineArn', {
      value: this.imageProcessingStateMachine.stateMachineArn,
      description: 'ARN of the image processing state machine',
    });

    new cdk.CfnOutput(this, 'VideoProcessingStateMachineArn', {
      value: this.videoProcessingStateMachine.stateMachineArn,
      description: 'ARN of the video processing state machine',
    });

    new cdk.CfnOutput(this, 'DocumentProcessingStateMachineArn', {
      value: this.documentProcessingStateMachine.stateMachineArn,
      description: 'ARN of the document processing state machine',
    });

    new cdk.CfnOutput(this, 'GenericProcessingStateMachineArn', {
      value: this.genericProcessingStateMachine.stateMachineArn,
      description: 'ARN of the generic processing state machine',
    });

    // Set up comprehensive monitoring and logging
    this.setupMonitoringAndLogging();
  }

  /**
   * Set up comprehensive monitoring, logging, and X-Ray tracing
   */
  private setupMonitoringAndLogging(): void {
    // Collect all Lambda functions for monitoring
    const allLambdaFunctions = [
      this.uploadLambda,
      this.s3UploadHandler,
      this.classificationLambda,
      this.processingLambda,
      this.lifecycleManagerLambda,
      this.archiveHandlerLambda,
      this.deletionHandlerLambda,
    ];

    // Collect all Step Functions for monitoring
    const allStateMachines = [
      this.imageProcessingStateMachine,
      this.videoProcessingStateMachine,
      this.documentProcessingStateMachine,
      this.genericProcessingStateMachine,
    ];

    // Create monitoring stack
    const monitoringStack = new MonitoringStack(this, 'MonitoringStack', {
      // Resources to monitor
      mediaBucket: this.mediaBucket,
      metadataTable: this.metadataTable,
      workflowTable: this.workflowTable,
      processingJobTable: this.processingJobTable,
      eventBus: this.eventBus,
      processingQueue: this.processingQueue,
      notificationTopic: this.notificationTopic,
      
      // Lambda functions
      uploadLambda: this.uploadLambda,
      s3UploadHandler: this.s3UploadHandler,
      classificationLambda: this.classificationLambda,
      processingLambda: this.processingLambda,
      lifecycleManagerLambda: this.lifecycleManagerLambda,
      archiveHandlerLambda: this.archiveHandlerLambda,
      deletionHandlerLambda: this.deletionHandlerLambda,
      
      // Step Functions
      imageProcessingStateMachine: this.imageProcessingStateMachine,
      videoProcessingStateMachine: this.videoProcessingStateMachine,
      documentProcessingStateMachine: this.documentProcessingStateMachine,
      genericProcessingStateMachine: this.genericProcessingStateMachine,
      
      // API Gateway
      uploadApi: this.uploadApi,
    });

    // Set up X-Ray tracing
    new XRayConfig(this, 'XRayConfig', {
      lambdaFunctions: allLambdaFunctions,
      apiGateway: this.uploadApi,
      stateMachines: allStateMachines,
    });

    // Configure Lambda functions with enhanced logging and tracing
    allLambdaFunctions.forEach((func) => {
      // Add logging environment variables
      func.addEnvironment('LOG_GROUP_NAME', '/mediaworkflow/application');
      func.addEnvironment('LOG_LEVEL', 'INFO');
      func.addEnvironment('ENVIRONMENT', 'production');
      
      // Add X-Ray tracing environment variables (note: _X_AMZN_TRACE_ID is reserved and set automatically by Lambda)
      func.addEnvironment('AWS_XRAY_TRACING_NAME', func.functionName);
      func.addEnvironment('AWS_XRAY_CONTEXT_MISSING', 'LOG_ERROR');
      
      // Grant CloudWatch Logs permissions
      func.addToRolePolicy(new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'logs:CreateLogGroup',
          'logs:CreateLogStream',
          'logs:PutLogEvents',
          'logs:DescribeLogStreams',
        ],
        resources: [
          `arn:aws:logs:${this.region}:${this.account}:log-group:/mediaworkflow/*`,
          `arn:aws:logs:${this.region}:${this.account}:log-group:/aws/lambda/*`,
        ],
      }));

      // Grant CloudWatch custom metrics permissions
      func.addToRolePolicy(new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'cloudwatch:PutMetricData',
        ],
        resources: ['*'],
        conditions: {
          StringEquals: {
            'cloudwatch:namespace': 'MediaWorkflow/Business',
          },
        },
      }));
    });

    // Output monitoring resources
    new cdk.CfnOutput(this, 'MonitoringDashboardUrl', {
      value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards:name=${monitoringStack.mainDashboard.dashboardName}`,
      description: 'URL to the main monitoring dashboard',
    });

    new cdk.CfnOutput(this, 'MonitoringErrorNotificationTopicArn', {
      value: monitoringStack.errorNotificationTopic.topicArn,
      description: 'ARN of the monitoring error notification topic for alerts',
    });

    new cdk.CfnOutput(this, 'CriticalAlarmTopicArn', {
      value: monitoringStack.criticalAlarmTopic.topicArn,
      description: 'ARN of the critical alarm topic for urgent alerts',
    });
  }
}