import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';

export interface EncryptionConfigProps {
  keyRotationEnabled?: boolean;
  keyDeletionWindow?: cdk.Duration;
  crossAccountAccess?: string[];
}

/**
 * Configures encryption for all media workflow resources using AWS KMS
 */
export class EncryptionConfig {
  public readonly mediaWorkflowKey: kms.Key;
  public readonly keyAlias: kms.Alias;

  constructor(scope: Construct, id: string, props: EncryptionConfigProps = {}) {
    // Create KMS key for media workflow encryption
    this.mediaWorkflowKey = new kms.Key(scope, `${id}-MediaWorkflowKey`, {
      description: 'KMS key for Media Workflow Architecture encryption',
      enableKeyRotation: props.keyRotationEnabled ?? true,
      pendingWindow: props.keyDeletionWindow ?? cdk.Duration.days(30),
      removalPolicy: cdk.RemovalPolicy.DESTROY, // For development - change to RETAIN for production
      policy: this.createKeyPolicy(scope, props.crossAccountAccess),
    });

    // Create key alias for easier reference
    this.keyAlias = new kms.Alias(scope, `${id}-MediaWorkflowKeyAlias`, {
      aliasName: 'alias/media-workflow-encryption-key',
      targetKey: this.mediaWorkflowKey,
    });
  }

  /**
   * Creates a comprehensive KMS key policy with least privilege access
   */
  private createKeyPolicy(scope: Construct, crossAccountAccess?: string[]): iam.PolicyDocument {
    const statements: iam.PolicyStatement[] = [];

    // Root account permissions (required for key management)
    statements.push(
      new iam.PolicyStatement({
        sid: 'EnableRootAccountPermissions',
        effect: iam.Effect.ALLOW,
        principals: [new iam.AccountRootPrincipal()],
        actions: ['kms:*'],
        resources: ['*'],
      })
    );

    // Service permissions for AWS services used by media workflow
    statements.push(
      new iam.PolicyStatement({
        sid: 'AllowAWSServicesAccess',
        effect: iam.Effect.ALLOW,
        principals: [
          new iam.ServicePrincipal('s3.amazonaws.com'),
          new iam.ServicePrincipal('dynamodb.amazonaws.com'),
          new iam.ServicePrincipal('sqs.amazonaws.com'),
          new iam.ServicePrincipal('sns.amazonaws.com'),
          new iam.ServicePrincipal('lambda.amazonaws.com'),
          new iam.ServicePrincipal('events.amazonaws.com'),
          new iam.ServicePrincipal('states.amazonaws.com'),
        ],
        actions: [
          'kms:Encrypt',
          'kms:Decrypt',
          'kms:ReEncrypt*',
          'kms:GenerateDataKey*',
          'kms:DescribeKey',
        ],
        resources: ['*'],
        conditions: {
          StringEquals: {
            'kms:ViaService': [
              `s3.${cdk.Stack.of(scope).region}.amazonaws.com`,
              `dynamodb.${cdk.Stack.of(scope).region}.amazonaws.com`,
              `sqs.${cdk.Stack.of(scope).region}.amazonaws.com`,
              `sns.${cdk.Stack.of(scope).region}.amazonaws.com`,
            ],
          },
        },
      })
    );

    // Lambda execution role permissions
    statements.push(
      new iam.PolicyStatement({
        sid: 'AllowLambdaExecutionRoles',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ArnPrincipal(`arn:aws:iam::${cdk.Stack.of(scope).account}:role/MediaWorkflow-*`)],
        actions: [
          'kms:Encrypt',
          'kms:Decrypt',
          'kms:ReEncrypt*',
          'kms:GenerateDataKey*',
          'kms:DescribeKey',
        ],
        resources: ['*'],
      })
    );

    // CloudWatch Logs permissions for encrypted log groups
    statements.push(
      new iam.PolicyStatement({
        sid: 'AllowCloudWatchLogsAccess',
        effect: iam.Effect.ALLOW,
        principals: [new iam.ServicePrincipal(`logs.${cdk.Stack.of(scope).region}.amazonaws.com`)],
        actions: [
          'kms:Encrypt',
          'kms:Decrypt',
          'kms:ReEncrypt*',
          'kms:GenerateDataKey*',
          'kms:DescribeKey',
        ],
        resources: ['*'],
        conditions: {
          ArnEquals: {
            'kms:EncryptionContext:aws:logs:arn': `arn:aws:logs:${cdk.Stack.of(scope).region}:${cdk.Stack.of(scope).account}:log-group:/aws/lambda/MediaWorkflow-*`,
          },
        },
      })
    );

    // Cross-account access if specified
    if (crossAccountAccess && crossAccountAccess.length > 0) {
      statements.push(
        new iam.PolicyStatement({
          sid: 'AllowCrossAccountAccess',
          effect: iam.Effect.ALLOW,
          principals: crossAccountAccess.map(accountId => new iam.AccountPrincipal(accountId)),
          actions: [
            'kms:Decrypt',
            'kms:DescribeKey',
          ],
          resources: ['*'],
          conditions: {
            StringEquals: {
              'kms:ViaService': [
                `s3.${cdk.Stack.of(scope).region}.amazonaws.com`,
                `dynamodb.${cdk.Stack.of(scope).region}.amazonaws.com`,
              ],
            },
          },
        })
      );
    }

    return new iam.PolicyDocument({
      statements,
    });
  }

  /**
   * Configures S3 bucket encryption with KMS
   */
  public configureS3Encryption(bucket: s3.Bucket): void {
    // Encryption is already configured in bucket creation, but we can add additional policies
    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyUnencryptedObjectUploads',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:PutObject'],
        resources: [`${bucket.bucketArn}/*`],
        conditions: {
          StringNotEquals: {
            's3:x-amz-server-side-encryption': 'aws:kms',
            's3:x-amz-server-side-encryption-aws-kms-key-id': this.mediaWorkflowKey.keyArn,
          },
        },
      })
    );

    bucket.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyInsecureConnections',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['s3:*'],
        resources: [bucket.bucketArn, `${bucket.bucketArn}/*`],
        conditions: {
          Bool: {
            'aws:SecureTransport': 'false',
          },
        },
      })
    );
  }

  /**
   * Configures DynamoDB table encryption with KMS
   */
  public configureDynamoDBEncryption(table: dynamodb.Table): void {
    // Encryption is configured during table creation
    // Add additional access policies if needed
    table.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyUnencryptedAccess',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: [
          'dynamodb:PutItem',
          'dynamodb:UpdateItem',
          'dynamodb:BatchWriteItem',
        ],
        resources: [table.tableArn],
        conditions: {
          Bool: {
            'aws:SecureTransport': 'false',
          },
        },
      })
    );
  }

  /**
   * Configures SQS queue encryption with KMS
   */
  public configureSQSEncryption(queue: sqs.Queue): void {
    // Encryption is configured during queue creation
    // Add resource policy for secure access
    queue.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyInsecureAccess',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['sqs:*'],
        resources: [queue.queueArn],
        conditions: {
          Bool: {
            'aws:SecureTransport': 'false',
          },
        },
      })
    );
  }

  /**
   * Configures SNS topic encryption with KMS
   */
  public configureSNSEncryption(topic: sns.Topic): void {
    // Encryption is configured during topic creation
    // Add resource policy for secure access
    topic.addToResourcePolicy(
      new iam.PolicyStatement({
        sid: 'DenyInsecureAccess',
        effect: iam.Effect.DENY,
        principals: [new iam.AnyPrincipal()],
        actions: ['sns:*'],
        resources: [topic.topicArn],
        conditions: {
          Bool: {
            'aws:SecureTransport': 'false',
          },
        },
      })
    );
  }

  /**
   * Creates encryption context for consistent encryption across services
   */
  public createEncryptionContext(resourceType: string, resourceId: string): Record<string, string> {
    return {
      'aws:mediaworkflow:resource-type': resourceType,
      'aws:mediaworkflow:resource-id': resourceId,
      'aws:mediaworkflow:environment': process.env.NODE_ENV || 'development',
    };
  }

  /**
   * Validates encryption configuration across all resources
   */
  public validateEncryptionConfig(): boolean {
    // This would contain validation logic for encryption configuration
    // For now, return true as a placeholder
    return true;
  }
}