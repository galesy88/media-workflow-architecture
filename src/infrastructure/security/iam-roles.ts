import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as events from 'aws-cdk-lib/aws-events';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import { Construct } from 'constructs';

export interface SecurityResourcesProps {
  mediaBucket: s3.Bucket;
  quarantineBucket: s3.Bucket;
  metadataTable: dynamodb.Table;
  workflowTable: dynamodb.Table;
  processingJobTable: dynamodb.Table;
  eventBus: events.EventBus;
  processingQueue: sqs.Queue;
  notificationTopic: sns.Topic;
  encryptionKey: kms.Key;
  imageProcessingStateMachine?: sfn.StateMachine;
  videoProcessingStateMachine?: sfn.StateMachine;
  documentProcessingStateMachine?: sfn.StateMachine;
  genericProcessingStateMachine?: sfn.StateMachine;
}

/**
 * Creates least privilege IAM roles and policies for the media workflow system
 */
export class IAMRolesAndPolicies {
  public readonly uploadLambdaRole: iam.Role;
  public readonly s3UploadHandlerRole: iam.Role;
  public readonly classificationLambdaRole: iam.Role;
  public readonly processingLambdaRole: iam.Role;
  public readonly lifecycleManagerRole: iam.Role;
  public readonly archiveHandlerRole: iam.Role;
  public readonly deletionHandlerRole: iam.Role;
  public readonly stepFunctionsExecutionRole: iam.Role;
  public readonly apiGatewayRole: iam.Role;

  constructor(scope: Construct, id: string, props: SecurityResourcesProps) {
    // Upload Lambda Role - Minimal permissions for file upload and validation
    this.uploadLambdaRole = new iam.Role(scope, `${id}-UploadLambdaRole`, {
      roleName: 'MediaWorkflow-UploadLambdaRole',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
      inlinePolicies: {
        UploadLambdaPolicy: new iam.PolicyDocument({
          statements: [
            // S3 permissions - only for uploads directory
            new iam.PolicyStatement({
              sid: 'S3UploadPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                's3:PutObject',
                's3:PutObjectAcl',
                's3:PutObjectTagging',
                's3:GetObject',
                's3:GetObjectVersion',
              ],
              resources: [`${props.mediaBucket.bucketArn}/uploads/*`],
              conditions: {
                StringEquals: {
                  's3:x-amz-server-side-encryption': 'aws:kms',
                  's3:x-amz-server-side-encryption-aws-kms-key-id': props.encryptionKey.keyArn,
                },
              },
            }),
            // S3 bucket permissions for presigned URLs
            new iam.PolicyStatement({
              sid: 'S3BucketPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                's3:GetBucketLocation',
                's3:ListBucket',
              ],
              resources: [props.mediaBucket.bucketArn],
              conditions: {
                StringLike: {
                  's3:prefix': ['uploads/*'],
                },
              },
            }),
            // DynamoDB permissions - only for metadata table
            new iam.PolicyStatement({
              sid: 'DynamoDBMetadataPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:PutItem',
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
                'dynamodb:Query',
              ],
              resources: [
                props.metadataTable.tableArn,
                `${props.metadataTable.tableArn}/index/*`,
              ],
            }),
            // EventBridge permissions - only for file upload events
            new iam.PolicyStatement({
              sid: 'EventBridgeUploadPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
              conditions: {
                StringEquals: {
                  'events:source': 'media-workflow',
                },
                StringLike: {
                  'events:detail-type': ['File Upload*'],
                },
              },
            }),
            // SNS permissions - only for upload notifications
            new iam.PolicyStatement({
              sid: 'SNSUploadPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['sns:Publish'],
              resources: [props.notificationTopic.topicArn],
            }),
            // KMS permissions for encryption/decryption
            new iam.PolicyStatement({
              sid: 'KMSPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'kms:Encrypt',
                'kms:Decrypt',
                'kms:ReEncrypt*',
                'kms:GenerateDataKey*',
                'kms:DescribeKey',
              ],
              resources: [props.encryptionKey.keyArn],
            }),
          ],
        }),
      },
    });

    // S3 Upload Handler Role - Minimal permissions for S3 event processing
    this.s3UploadHandlerRole = new iam.Role(scope, `${id}-S3UploadHandlerRole`, {
      roleName: 'MediaWorkflow-S3UploadHandlerRole',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
      inlinePolicies: {
        S3UploadHandlerPolicy: new iam.PolicyDocument({
          statements: [
            // S3 read permissions for uploaded files
            new iam.PolicyStatement({
              sid: 'S3ReadPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                's3:GetObject',
                's3:GetObjectVersion',
                's3:GetObjectTagging',
              ],
              resources: [`${props.mediaBucket.bucketArn}/uploads/*`],
            }),
            // DynamoDB permissions for metadata updates
            new iam.PolicyStatement({
              sid: 'DynamoDBMetadataPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:PutItem',
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
              ],
              resources: [props.metadataTable.tableArn],
            }),
            // EventBridge permissions for classification events
            new iam.PolicyStatement({
              sid: 'EventBridgeClassificationPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
              conditions: {
                StringEquals: {
                  'events:source': 'media-workflow',
                },
                StringLike: {
                  'events:detail-type': ['File Upload*', 'Classification*'],
                },
              },
            }),
            // SNS permissions for notifications
            new iam.PolicyStatement({
              sid: 'SNSNotificationPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['sns:Publish'],
              resources: [props.notificationTopic.topicArn],
            }),
            // KMS permissions
            new iam.PolicyStatement({
              sid: 'KMSPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'kms:Decrypt',
                'kms:DescribeKey',
              ],
              resources: [props.encryptionKey.keyArn],
            }),
          ],
        }),
      },
    });

    // Classification Lambda Role - Permissions for AI/ML services and metadata storage
    this.classificationLambdaRole = new iam.Role(scope, `${id}-ClassificationLambdaRole`, {
      roleName: 'MediaWorkflow-ClassificationLambdaRole',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
      inlinePolicies: {
        ClassificationLambdaPolicy: new iam.PolicyDocument({
          statements: [
            // S3 read permissions for classification
            new iam.PolicyStatement({
              sid: 'S3ReadPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                's3:GetObject',
                's3:GetObjectVersion',
                's3:GetObjectTagging',
              ],
              resources: [`${props.mediaBucket.bucketArn}/*`],
            }),
            // AI/ML service permissions with resource restrictions
            new iam.PolicyStatement({
              sid: 'AIMLServicePermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'rekognition:DetectLabels',
                'rekognition:DetectFaces',
                'rekognition:DetectText',
                'rekognition:DetectModerationLabels',
                'textract:AnalyzeDocument',
                'textract:DetectDocumentText',
                'comprehend:DetectSentiment',
                'comprehend:DetectEntities',
              ],
              resources: ['*'],
              conditions: {
                StringEquals: {
                  'aws:RequestedRegion': scope.node.tryGetContext('region') || 'us-east-1',
                },
              },
            }),
            // DynamoDB permissions for metadata storage
            new iam.PolicyStatement({
              sid: 'DynamoDBMetadataPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:PutItem',
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
                'dynamodb:Query',
              ],
              resources: [
                props.metadataTable.tableArn,
                `${props.metadataTable.tableArn}/index/*`,
              ],
            }),
            // EventBridge permissions for classification events
            new iam.PolicyStatement({
              sid: 'EventBridgeClassificationPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
              conditions: {
                StringEquals: {
                  'events:source': 'media-workflow',
                },
                StringLike: {
                  'events:detail-type': ['Classification*'],
                },
              },
            }),
            // SQS permissions for processing queue
            new iam.PolicyStatement({
              sid: 'SQSProcessingPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'sqs:ReceiveMessage',
                'sqs:DeleteMessage',
                'sqs:GetQueueAttributes',
              ],
              resources: [props.processingQueue.queueArn],
            }),
            // KMS permissions
            new iam.PolicyStatement({
              sid: 'KMSPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'kms:Decrypt',
                'kms:DescribeKey',
              ],
              resources: [props.encryptionKey.keyArn],
            }),
          ],
        }),
      },
    });

    // Processing Lambda Role - Permissions for media processing operations
    this.processingLambdaRole = new iam.Role(scope, `${id}-ProcessingLambdaRole`, {
      roleName: 'MediaWorkflow-ProcessingLambdaRole',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
      inlinePolicies: {
        ProcessingLambdaPolicy: new iam.PolicyDocument({
          statements: [
            // S3 permissions for processing operations
            new iam.PolicyStatement({
              sid: 'S3ProcessingPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                's3:GetObject',
                's3:GetObjectVersion',
                's3:PutObject',
                's3:PutObjectAcl',
                's3:PutObjectTagging',
                's3:GetObjectTagging',
                's3:CopyObject',
              ],
              resources: [`${props.mediaBucket.bucketArn}/*`],
              conditions: {
                StringEquals: {
                  's3:x-amz-server-side-encryption': 'aws:kms',
                  's3:x-amz-server-side-encryption-aws-kms-key-id': props.encryptionKey.keyArn,
                },
              },
            }),
            // DynamoDB permissions for metadata and job tracking
            new iam.PolicyStatement({
              sid: 'DynamoDBProcessingPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:PutItem',
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
                'dynamodb:Query',
                'dynamodb:Scan',
              ],
              resources: [
                props.metadataTable.tableArn,
                `${props.metadataTable.tableArn}/index/*`,
                props.processingJobTable.tableArn,
                `${props.processingJobTable.tableArn}/index/*`,
              ],
            }),
            // EventBridge permissions for processing events
            new iam.PolicyStatement({
              sid: 'EventBridgeProcessingPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
              conditions: {
                StringEquals: {
                  'events:source': 'media-workflow',
                },
                StringLike: {
                  'events:detail-type': ['Processing*', 'Error*'],
                },
              },
            }),
            // SQS permissions
            new iam.PolicyStatement({
              sid: 'SQSProcessingPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'sqs:ReceiveMessage',
                'sqs:DeleteMessage',
                'sqs:GetQueueAttributes',
              ],
              resources: [props.processingQueue.queueArn],
            }),
            // KMS permissions
            new iam.PolicyStatement({
              sid: 'KMSPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'kms:Encrypt',
                'kms:Decrypt',
                'kms:ReEncrypt*',
                'kms:GenerateDataKey*',
                'kms:DescribeKey',
              ],
              resources: [props.encryptionKey.keyArn],
            }),
          ],
        }),
      },
    });

    // Lifecycle Manager Role - Permissions for storage lifecycle operations
    this.lifecycleManagerRole = new iam.Role(scope, `${id}-LifecycleManagerRole`, {
      roleName: 'MediaWorkflow-LifecycleManagerRole',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
      inlinePolicies: {
        LifecycleManagerPolicy: new iam.PolicyDocument({
          statements: [
            // S3 lifecycle management permissions
            new iam.PolicyStatement({
              sid: 'S3LifecyclePermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                's3:GetBucketLifecycleConfiguration',
                's3:PutBucketLifecycleConfiguration',
                's3:GetObjectTagging',
                's3:PutObjectTagging',
                's3:GetObject',
                's3:GetObjectVersion',
              ],
              resources: [
                props.mediaBucket.bucketArn,
                `${props.mediaBucket.bucketArn}/*`,
              ],
            }),
            // DynamoDB permissions for metadata updates
            new iam.PolicyStatement({
              sid: 'DynamoDBLifecyclePermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
                'dynamodb:Query',
                'dynamodb:Scan',
              ],
              resources: [
                props.metadataTable.tableArn,
                `${props.metadataTable.tableArn}/index/*`,
              ],
            }),
            // EventBridge permissions for lifecycle events
            new iam.PolicyStatement({
              sid: 'EventBridgeLifecyclePermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
              conditions: {
                StringEquals: {
                  'events:source': 'media-workflow',
                },
                StringLike: {
                  'events:detail-type': ['Lifecycle*', 'Archive*'],
                },
              },
            }),
            // KMS permissions
            new iam.PolicyStatement({
              sid: 'KMSPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'kms:Decrypt',
                'kms:DescribeKey',
              ],
              resources: [props.encryptionKey.keyArn],
            }),
          ],
        }),
      },
    });

    // Archive Handler Role - Permissions for archive and retrieval operations
    this.archiveHandlerRole = new iam.Role(scope, `${id}-ArchiveHandlerRole`, {
      roleName: 'MediaWorkflow-ArchiveHandlerRole',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
      inlinePolicies: {
        ArchiveHandlerPolicy: new iam.PolicyDocument({
          statements: [
            // S3 archive and restore permissions
            new iam.PolicyStatement({
              sid: 'S3ArchivePermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                's3:RestoreObject',
                's3:GetObject',
                's3:GetObjectVersion',
                's3:PutObject',
                's3:CopyObject',
                's3:GetObjectTagging',
                's3:PutObjectTagging',
              ],
              resources: [`${props.mediaBucket.bucketArn}/*`],
            }),
            // DynamoDB permissions for metadata updates
            new iam.PolicyStatement({
              sid: 'DynamoDBArchivePermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
                'dynamodb:Query',
              ],
              resources: [
                props.metadataTable.tableArn,
                `${props.metadataTable.tableArn}/index/*`,
              ],
            }),
            // EventBridge permissions for archive events
            new iam.PolicyStatement({
              sid: 'EventBridgeArchivePermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
              conditions: {
                StringEquals: {
                  'events:source': 'media-workflow',
                },
                StringLike: {
                  'events:detail-type': ['Archive*', 'Retrieval*'],
                },
              },
            }),
            // SNS permissions for archive notifications
            new iam.PolicyStatement({
              sid: 'SNSArchivePermissions',
              effect: iam.Effect.ALLOW,
              actions: ['sns:Publish'],
              resources: [props.notificationTopic.topicArn],
            }),
            // KMS permissions
            new iam.PolicyStatement({
              sid: 'KMSPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'kms:Encrypt',
                'kms:Decrypt',
                'kms:ReEncrypt*',
                'kms:GenerateDataKey*',
                'kms:DescribeKey',
              ],
              resources: [props.encryptionKey.keyArn],
            }),
          ],
        }),
      },
    });

    // Deletion Handler Role - Permissions for deletion and quarantine operations
    this.deletionHandlerRole = new iam.Role(scope, `${id}-DeletionHandlerRole`, {
      roleName: 'MediaWorkflow-DeletionHandlerRole',
      assumedBy: new iam.ServicePrincipal('lambda.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole'),
      ],
      inlinePolicies: {
        DeletionHandlerPolicy: new iam.PolicyDocument({
          statements: [
            // S3 deletion and quarantine permissions
            new iam.PolicyStatement({
              sid: 'S3DeletionPermissions',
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
                `${props.mediaBucket.bucketArn}/*`,
                `${props.quarantineBucket.bucketArn}/*`,
              ],
            }),
            // DynamoDB permissions for metadata updates
            new iam.PolicyStatement({
              sid: 'DynamoDBDeletionPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
                'dynamodb:DeleteItem',
                'dynamodb:Query',
              ],
              resources: [
                props.metadataTable.tableArn,
                `${props.metadataTable.tableArn}/index/*`,
              ],
            }),
            // EventBridge permissions for deletion events
            new iam.PolicyStatement({
              sid: 'EventBridgeDeletionPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
              conditions: {
                StringEquals: {
                  'events:source': 'media-workflow',
                },
                StringLike: {
                  'events:detail-type': ['Deletion*', 'Legal Hold*'],
                },
              },
            }),
            // SNS permissions for deletion notifications
            new iam.PolicyStatement({
              sid: 'SNSDeletionPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['sns:Publish'],
              resources: [props.notificationTopic.topicArn],
            }),
            // KMS permissions
            new iam.PolicyStatement({
              sid: 'KMSPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'kms:Encrypt',
                'kms:Decrypt',
                'kms:ReEncrypt*',
                'kms:GenerateDataKey*',
                'kms:DescribeKey',
              ],
              resources: [props.encryptionKey.keyArn],
            }),
          ],
        }),
      },
    });

    // Step Functions Execution Role - Permissions for workflow orchestration
    this.stepFunctionsExecutionRole = new iam.Role(scope, `${id}-StepFunctionsExecutionRole`, {
      roleName: 'MediaWorkflow-StepFunctionsExecutionRole',
      assumedBy: new iam.CompositePrincipal(
        new iam.ServicePrincipal('events.amazonaws.com'),
        new iam.ServicePrincipal('states.amazonaws.com')
      ),
      inlinePolicies: {
        StepFunctionsExecutionPolicy: new iam.PolicyDocument({
          statements: [
            // Step Functions execution permissions
            new iam.PolicyStatement({
              sid: 'StepFunctionsExecutionPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'states:StartExecution',
                'states:DescribeExecution',
                'states:StopExecution',
              ],
              resources: props.imageProcessingStateMachine ? [
                props.imageProcessingStateMachine.stateMachineArn,
                props.videoProcessingStateMachine!.stateMachineArn,
                props.documentProcessingStateMachine!.stateMachineArn,
                props.genericProcessingStateMachine!.stateMachineArn,
              ] : ['*'], // Fallback for initial creation
            }),
            // Lambda invocation permissions
            new iam.PolicyStatement({
              sid: 'LambdaInvocationPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['lambda:InvokeFunction'],
              resources: ['arn:aws:lambda:*:*:function:MediaWorkflow-*'],
            }),
            // DynamoDB permissions for workflow state
            new iam.PolicyStatement({
              sid: 'DynamoDBWorkflowPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'dynamodb:PutItem',
                'dynamodb:GetItem',
                'dynamodb:UpdateItem',
                'dynamodb:Query',
              ],
              resources: [
                props.metadataTable.tableArn,
                props.workflowTable.tableArn,
                props.processingJobTable.tableArn,
              ],
            }),
            // SNS permissions for workflow notifications
            new iam.PolicyStatement({
              sid: 'SNSWorkflowPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['sns:Publish'],
              resources: [props.notificationTopic.topicArn],
            }),
            // EventBridge permissions for workflow events
            new iam.PolicyStatement({
              sid: 'EventBridgeWorkflowPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['events:PutEvents'],
              resources: [props.eventBus.eventBusArn],
            }),
            // CloudWatch Logs permissions
            new iam.PolicyStatement({
              sid: 'CloudWatchLogsPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'logs:CreateLogGroup',
                'logs:CreateLogStream',
                'logs:PutLogEvents',
                'logs:DescribeLogGroups',
                'logs:DescribeLogStreams',
              ],
              resources: ['arn:aws:logs:*:*:log-group:/aws/stepfunctions/*'],
            }),
          ],
        }),
      },
    });

    // API Gateway Role - Permissions for API operations
    this.apiGatewayRole = new iam.Role(scope, `${id}-APIGatewayRole`, {
      roleName: 'MediaWorkflow-APIGatewayRole',
      assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com'),
      inlinePolicies: {
        APIGatewayPolicy: new iam.PolicyDocument({
          statements: [
            // Lambda invocation permissions
            new iam.PolicyStatement({
              sid: 'LambdaInvocationPermissions',
              effect: iam.Effect.ALLOW,
              actions: ['lambda:InvokeFunction'],
              resources: ['arn:aws:lambda:*:*:function:MediaWorkflow-*'],
            }),
            // CloudWatch Logs permissions for API Gateway logging
            new iam.PolicyStatement({
              sid: 'CloudWatchLogsPermissions',
              effect: iam.Effect.ALLOW,
              actions: [
                'logs:CreateLogGroup',
                'logs:CreateLogStream',
                'logs:PutLogEvents',
                'logs:DescribeLogGroups',
                'logs:DescribeLogStreams',
              ],
              resources: ['arn:aws:logs:*:*:log-group:/aws/apigateway/*'],
            }),
          ],
        }),
      },
    });
  }

  /**
   * Creates resource-based policies for cross-service access
   */
  public createResourceBasedPolicies(props: SecurityResourcesProps): void {
    // S3 bucket policy for secure access
    props.mediaBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyInsecureConnections',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:*'],
        resources: [
          props.mediaBucket.bucketArn,
          `${props.mediaBucket.bucketArn}/*`,
        ],
        conditions: {
          Bool: {
            'aws:SecureTransport': 'false',
          },
        },
      })
    );

    // S3 bucket policy for encryption enforcement
    props.mediaBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyUnencryptedObjectUploads',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject'],
        resources: [`${props.mediaBucket.bucketArn}/*`],
        conditions: {
          StringNotEquals: {
            's3:x-amz-server-side-encryption': 'aws:kms',
          },
        },
      })
    );

    // Quarantine bucket policy
    props.quarantineBucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyInsecureConnections',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:*'],
        resources: [
          props.quarantineBucket.bucketArn,
          `${props.quarantineBucket.bucketArn}/*`,
        ],
        conditions: {
          Bool: {
            'aws:SecureTransport': 'false',
          },
        },
      })
    );

    // EventBridge resource policy for secure event publishing
    const eventBusPolicy = new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          sid: 'AllowMediaWorkflowServices',
          effect: iam.Effect.ALLOW,
          principals: [
            new iam.ArnPrincipal(this.uploadLambdaRole.roleArn),
            new iam.ArnPrincipal(this.s3UploadHandlerRole.roleArn),
            new iam.ArnPrincipal(this.classificationLambdaRole.roleArn),
            new iam.ArnPrincipal(this.processingLambdaRole.roleArn),
            new iam.ArnPrincipal(this.lifecycleManagerRole.roleArn),
            new iam.ArnPrincipal(this.archiveHandlerRole.roleArn),
            new iam.ArnPrincipal(this.deletionHandlerRole.roleArn),
            new iam.ArnPrincipal(this.stepFunctionsExecutionRole.roleArn),
          ],
          actions: ['events:PutEvents'],
          resources: [props.eventBus.eventBusArn],
          conditions: {
            StringEquals: {
              'events:source': 'media-workflow',
            },
          },
        }),
      ],
    });

    // Apply EventBridge policy (Note: CDK doesn't directly support EventBridge resource policies,
    // so this would need to be applied via custom resource or CloudFormation template)
  }
}