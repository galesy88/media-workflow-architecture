import * as cdk from 'aws-cdk-lib';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as events from 'aws-cdk-lib/aws-events';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as logs from 'aws-cdk-lib/aws-logs';
import { Construct } from 'constructs';
import { IAMRolesAndPolicies, SecurityResourcesProps } from './iam-roles';
import { EncryptionConfig, EncryptionConfigProps } from './encryption-config';
import { AuthConfig, AuthConfigProps } from './auth-config';

export interface SecurityIntegrationProps {
  // Core resources
  mediaBucket: s3.Bucket;
  quarantineBucket: s3.Bucket;
  metadataTable: dynamodb.Table;
  workflowTable: dynamodb.Table;
  processingJobTable: dynamodb.Table;
  eventBus: events.EventBus;
  processingQueue: sqs.Queue;
  notificationTopic: sns.Topic;
  
  // Lambda functions
  uploadLambda: lambda.Function;
  s3UploadHandler: lambda.Function;
  classificationLambda: lambda.Function;
  processingLambda: lambda.Function;
  lifecycleManagerLambda: lambda.Function;
  archiveHandlerLambda: lambda.Function;
  deletionHandlerLambda: lambda.Function;
  
  // API Gateway
  uploadApi: apigateway.RestApi;
  
  // Step Functions (optional - may not be created yet)
  imageProcessingStateMachine?: sfn.StateMachine;
  videoProcessingStateMachine?: sfn.StateMachine;
  documentProcessingStateMachine?: sfn.StateMachine;
  genericProcessingStateMachine?: sfn.StateMachine;
  
  // Configuration options
  encryptionConfig?: EncryptionConfigProps;
  authConfig?: Partial<AuthConfigProps>;
}

/**
 * Integrates all security components for the media workflow architecture
 */
export class SecurityIntegration {
  public readonly encryptionConfig: EncryptionConfig;
  public readonly iamRolesAndPolicies: IAMRolesAndPolicies;
  public readonly authConfig: AuthConfig;
  public readonly auditLogGroup: logs.LogGroup;

  constructor(scope: Construct, id: string, props: SecurityIntegrationProps) {
    // Create audit log group for security events
    this.auditLogGroup = new logs.LogGroup(scope, `${id}-AuditLogs`, {
      logGroupName: '/aws/mediaworkflow/audit',
      retention: logs.RetentionDays.ONE_YEAR, // Long retention for audit logs
      removalPolicy: cdk.RemovalPolicy.RETAIN, // Always retain audit logs
    });

    // Initialize encryption configuration
    this.encryptionConfig = new EncryptionConfig(scope, `${id}-Encryption`, props.encryptionConfig);

    // Initialize IAM roles and policies
    const securityResourcesProps: SecurityResourcesProps = {
      mediaBucket: props.mediaBucket,
      quarantineBucket: props.quarantineBucket,
      metadataTable: props.metadataTable,
      workflowTable: props.workflowTable,
      processingJobTable: props.processingJobTable,
      eventBus: props.eventBus,
      processingQueue: props.processingQueue,
      notificationTopic: props.notificationTopic,
      encryptionKey: this.encryptionConfig.mediaWorkflowKey,
      imageProcessingStateMachine: props.imageProcessingStateMachine,
      videoProcessingStateMachine: props.videoProcessingStateMachine,
      documentProcessingStateMachine: props.documentProcessingStateMachine,
      genericProcessingStateMachine: props.genericProcessingStateMachine,
    };

    this.iamRolesAndPolicies = new IAMRolesAndPolicies(scope, `${id}-IAM`, securityResourcesProps);

    // Initialize authentication configuration
    const authConfigProps: AuthConfigProps = {
      apiGateway: props.uploadApi,
      enableApiKey: true,
      enableCognito: false, // Can be enabled later
      enableCustomAuthorizer: false, // Can be enabled later
      rateLimitPerSecond: 100,
      burstLimit: 200,
      dailyQuota: 10000,
      ...props.authConfig,
    };

    this.authConfig = new AuthConfig(scope, `${id}-Auth`, authConfigProps);

    // Apply security configurations to all resources
    this.applySecurityConfigurations(props);

    // Update Lambda function roles
    this.updateLambdaRoles(props);

    // Configure resource-based policies
    this.configureResourceBasedPolicies(props);

    // Set up security monitoring
    this.setupSecurityMonitoring(scope, id);
  }

  /**
   * Applies encryption and security configurations to all resources
   */
  private applySecurityConfigurations(props: SecurityIntegrationProps): void {
    // Configure S3 bucket encryption
    this.encryptionConfig.configureS3Encryption(props.mediaBucket);
    this.encryptionConfig.configureS3Encryption(props.quarantineBucket);

    // Configure DynamoDB table encryption
    this.encryptionConfig.configureDynamoDBEncryption(props.metadataTable);
    this.encryptionConfig.configureDynamoDBEncryption(props.workflowTable);
    this.encryptionConfig.configureDynamoDBEncryption(props.processingJobTable);

    // Configure SQS queue encryption
    this.encryptionConfig.configureSQSEncryption(props.processingQueue);

    // Configure SNS topic encryption
    this.encryptionConfig.configureSNSEncryption(props.notificationTopic);
  }

  /**
   * Updates Lambda function roles with security-focused IAM roles
   */
  private updateLambdaRoles(props: SecurityIntegrationProps): void {
    // Update upload Lambda role
    const uploadLambdaRole = props.uploadLambda.role;
    if (uploadLambdaRole) {
      // The role is already created, but we can add additional policies if needed
      this.addAuditLoggingPolicy(uploadLambdaRole, 'upload');
    }

    // Update S3 upload handler role
    const s3UploadHandlerRole = props.s3UploadHandler.role;
    if (s3UploadHandlerRole) {
      this.addAuditLoggingPolicy(s3UploadHandlerRole, 's3-upload');
    }

    // Update classification Lambda role
    const classificationLambdaRole = props.classificationLambda.role;
    if (classificationLambdaRole) {
      this.addAuditLoggingPolicy(classificationLambdaRole, 'classification');
    }

    // Update processing Lambda role
    const processingLambdaRole = props.processingLambda.role;
    if (processingLambdaRole) {
      this.addAuditLoggingPolicy(processingLambdaRole, 'processing');
    }

    // Update lifecycle manager role
    const lifecycleManagerRole = props.lifecycleManagerLambda.role;
    if (lifecycleManagerRole) {
      this.addAuditLoggingPolicy(lifecycleManagerRole, 'lifecycle');
    }

    // Update archive handler role
    const archiveHandlerRole = props.archiveHandlerLambda.role;
    if (archiveHandlerRole) {
      this.addAuditLoggingPolicy(archiveHandlerRole, 'archive');
    }

    // Update deletion handler role
    const deletionHandlerRole = props.deletionHandlerLambda.role;
    if (deletionHandlerRole) {
      this.addAuditLoggingPolicy(deletionHandlerRole, 'deletion');
    }
  }

  /**
   * Adds audit logging policy to Lambda roles
   */
  private addAuditLoggingPolicy(role: cdk.aws_iam.IRole, serviceName: string): void {
    role.addToPrincipalPolicy(
      new cdk.aws_iam.PolicyStatement({
        sid: `AuditLogging${serviceName}`,
        effect: cdk.aws_iam.Effect.ALLOW,
        actions: [
          'logs:CreateLogStream',
          'logs:PutLogEvents',
        ],
        resources: [
          `${this.auditLogGroup.logGroupArn}:log-stream:${serviceName}-*`,
        ],
      })
    );
  }

  /**
   * Configures resource-based policies for cross-service access
   */
  private configureResourceBasedPolicies(props: SecurityIntegrationProps): void {
    // Create and apply resource-based policies
    this.iamRolesAndPolicies.createResourceBasedPolicies({
      mediaBucket: props.mediaBucket,
      quarantineBucket: props.quarantineBucket,
      metadataTable: props.metadataTable,
      workflowTable: props.workflowTable,
      processingJobTable: props.processingJobTable,
      eventBus: props.eventBus,
      processingQueue: props.processingQueue,
      notificationTopic: props.notificationTopic,
      encryptionKey: this.encryptionConfig.mediaWorkflowKey,
    });
  }

  /**
   * Sets up security monitoring and alerting
   */
  private setupSecurityMonitoring(scope: Construct, id: string): void {
    // Create CloudWatch alarms for security events
    const securityAlarms = [
      {
        name: 'UnauthorizedAPIAccess',
        metricName: '4XXError',
        threshold: 10,
        description: 'Alert on high number of 4XX errors (potential unauthorized access)',
      },
      {
        name: 'FailedAuthentication',
        metricName: 'Count',
        threshold: 5,
        description: 'Alert on authentication failures',
      },
      {
        name: 'UnusualDataAccess',
        metricName: 'DataRetrieved',
        threshold: 1000,
        description: 'Alert on unusual data access patterns',
      },
    ];

    // Create metric filters for security events
    new logs.MetricFilter(scope, `${id}-UnauthorizedAccessFilter`, {
      logGroup: this.authConfig.accessLogGroup,
      metricNamespace: 'MediaWorkflow/Security',
      metricName: 'UnauthorizedAccess',
      filterPattern: logs.FilterPattern.literal('[timestamp, requestId, ip, caller, user, requestTime, httpMethod, resourcePath, status="401", ...]'),
      metricValue: '1',
    });

    new logs.MetricFilter(scope, `${id}-ForbiddenAccessFilter`, {
      logGroup: this.authConfig.accessLogGroup,
      metricNamespace: 'MediaWorkflow/Security',
      metricName: 'ForbiddenAccess',
      filterPattern: logs.FilterPattern.literal('[timestamp, requestId, ip, caller, user, requestTime, httpMethod, resourcePath, status="403", ...]'),
      metricValue: '1',
    });

    // Create security dashboard
    // Note: CloudWatch Dashboard creation would go here
    // For brevity, not implementing the full dashboard in this example
  }

  /**
   * Creates a security audit function for logging security events
   */
  public createSecurityAuditFunction(scope: Construct, id: string): lambda.Function {
    const auditFunction = new lambda.Function(scope, `${id}-SecurityAudit`, {
      functionName: 'MediaWorkflow-SecurityAudit',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'security-audit.handler',
      code: lambda.Code.fromInline(`
        const AWS = require('aws-sdk');
        const cloudWatchLogs = new AWS.CloudWatchLogs();
        
        exports.handler = async (event) => {
          console.log('Security audit event:', JSON.stringify(event, null, 2));
          
          const auditEvent = {
            timestamp: new Date().toISOString(),
            eventType: event.eventType || 'unknown',
            resourceType: event.resourceType || 'unknown',
            resourceId: event.resourceId || 'unknown',
            userId: event.userId || 'system',
            action: event.action || 'unknown',
            result: event.result || 'unknown',
            sourceIp: event.sourceIp || 'unknown',
            userAgent: event.userAgent || 'unknown',
            details: event.details || {},
          };
          
          // Log to CloudWatch
          const logParams = {
            logGroupName: '${this.auditLogGroup.logGroupName}',
            logStreamName: \`security-audit-\${new Date().toISOString().split('T')[0]}\`,
            logEvents: [
              {
                timestamp: Date.now(),
                message: JSON.stringify(auditEvent),
              },
            ],
          };
          
          try {
            await cloudWatchLogs.putLogEvents(logParams).promise();
            console.log('Audit event logged successfully');
          } catch (error) {
            if (error.code === 'ResourceNotFoundException') {
              // Create log stream if it doesn't exist
              await cloudWatchLogs.createLogStream({
                logGroupName: logParams.logGroupName,
                logStreamName: logParams.logStreamName,
              }).promise();
              
              // Retry logging
              await cloudWatchLogs.putLogEvents(logParams).promise();
            } else {
              throw error;
            }
          }
          
          return {
            statusCode: 200,
            body: JSON.stringify({ message: 'Security audit event processed' }),
          };
        };
      `),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      logRetention: logs.RetentionDays.ONE_MONTH,
      environment: {
        AUDIT_LOG_GROUP: this.auditLogGroup.logGroupName,
      },
    });

    // Grant permissions to write to audit log group
    this.auditLogGroup.grantWrite(auditFunction);

    return auditFunction;
  }

  /**
   * Validates the security configuration
   */
  public validateSecurityConfiguration(): boolean {
    // Validate encryption configuration
    if (!this.encryptionConfig.validateEncryptionConfig()) {
      throw new Error('Encryption configuration validation failed');
    }

    // Additional validation logic would go here
    return true;
  }

  /**
   * Outputs security-related information
   */
  public createSecurityOutputs(scope: Construct): void {
    new cdk.CfnOutput(scope, 'EncryptionKeyId', {
      value: this.encryptionConfig.mediaWorkflowKey.keyId,
      description: 'KMS Key ID for media workflow encryption',
    });

    new cdk.CfnOutput(scope, 'EncryptionKeyArn', {
      value: this.encryptionConfig.mediaWorkflowKey.keyArn,
      description: 'KMS Key ARN for media workflow encryption',
    });

    new cdk.CfnOutput(scope, 'AuditLogGroupName', {
      value: this.auditLogGroup.logGroupName,
      description: 'CloudWatch Log Group for security audit logs',
    });

    if (this.authConfig.apiKey) {
      new cdk.CfnOutput(scope, 'APIKeyId', {
        value: this.authConfig.apiKey.keyId,
        description: 'API Key ID for media workflow access',
      });
    }

    if (this.authConfig.userPool) {
      new cdk.CfnOutput(scope, 'UserPoolId', {
        value: this.authConfig.userPool.userPoolId,
        description: 'Cognito User Pool ID for authentication',
      });
    }

    if (this.authConfig.userPoolClient) {
      new cdk.CfnOutput(scope, 'UserPoolClientId', {
        value: this.authConfig.userPoolClient.userPoolClientId,
        description: 'Cognito User Pool Client ID',
      });
    }
  }
}