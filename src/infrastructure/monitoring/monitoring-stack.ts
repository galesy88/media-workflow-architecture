import * as cdk from 'aws-cdk-lib';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cloudwatchActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as events from 'aws-cdk-lib/aws-events';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

export interface MonitoringStackProps extends cdk.StackProps {
  // Resources to monitor
  mediaBucket: s3.Bucket;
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
  
  // Step Functions
  imageProcessingStateMachine: sfn.StateMachine;
  videoProcessingStateMachine: sfn.StateMachine;
  documentProcessingStateMachine: sfn.StateMachine;
  genericProcessingStateMachine: sfn.StateMachine;
  
  // API Gateway
  uploadApi: apigateway.RestApi;
}

export class MonitoringStack extends cdk.Stack {
  public mainDashboard: cloudwatch.Dashboard;
  public operationalDashboard: cloudwatch.Dashboard;
  public businessDashboard: cloudwatch.Dashboard;
  public readonly errorNotificationTopic: sns.Topic;
  public readonly criticalAlarmTopic: sns.Topic;

  constructor(scope: Construct, id: string, props: MonitoringStackProps) {
    super(scope, id, props);

    // SNS topics for different alert severities
    this.errorNotificationTopic = new sns.Topic(this, 'ErrorNotificationTopic', {
      topicName: 'MediaWorkflow-ErrorAlerts',
      displayName: 'Media Workflow Error Alerts',
    });

    this.criticalAlarmTopic = new sns.Topic(this, 'CriticalAlarmTopic', {
      topicName: 'MediaWorkflow-CriticalAlarms',
      displayName: 'Media Workflow Critical Alarms',
    });

    // Create comprehensive dashboards
    this.createMainDashboard(props);
    this.createOperationalDashboard(props);
    this.createBusinessDashboard(props);

    // Create CloudWatch alarms
    this.createLambdaAlarms(props);
    this.createDynamoDBAlarms(props);
    this.createSQSAlarms(props);
    this.createS3Alarms(props);
    this.createStepFunctionsAlarms(props);
    this.createAPIGatewayAlarms(props);
    this.createCustomBusinessAlarms(props);

    // Create log groups with proper retention
    this.createLogGroups(props);

    // Output monitoring resources
    new cdk.CfnOutput(this, 'MainDashboardUrl', {
      value: `https://${this.region}.console.aws.amazon.com/cloudwatch/home?region=${this.region}#dashboards:name=${this.mainDashboard.dashboardName}`,
      description: 'URL to the main monitoring dashboard',
    });

    new cdk.CfnOutput(this, 'ErrorNotificationTopicArn', {
      value: this.errorNotificationTopic.topicArn,
      description: 'ARN of the error notification topic',
    });

    new cdk.CfnOutput(this, 'CriticalAlarmTopicArn', {
      value: this.criticalAlarmTopic.topicArn,
      description: 'ARN of the critical alarm topic',
    });
  }

  private createMainDashboard(props: MonitoringStackProps): void {
    this.mainDashboard = new cloudwatch.Dashboard(this, 'MainDashboard', {
      dashboardName: 'MediaWorkflow-MainDashboard',
      defaultInterval: cdk.Duration.hours(1),
    });

    // System Overview Row
    this.mainDashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: '# Media Workflow System Overview\n\nReal-time monitoring of the media workflow architecture.',
        width: 24,
        height: 2,
      })
    );

    // Key Metrics Row
    this.mainDashboard.addWidgets(
      // Upload Rate
      new cloudwatch.SingleValueWidget({
        title: 'Upload Rate (per hour)',
        metrics: [
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Invocations',
            dimensionsMap: {
              FunctionName: props.uploadLambda.functionName,
            },
            statistic: 'Sum',
            period: cdk.Duration.hours(1),
          }),
        ],
        width: 6,
        height: 6,
      }),
      
      // Processing Queue Depth
      new cloudwatch.SingleValueWidget({
        title: 'Processing Queue Depth',
        metrics: [
          new cloudwatch.Metric({
            namespace: 'AWS/SQS',
            metricName: 'ApproximateNumberOfVisibleMessages',
            dimensionsMap: {
              QueueName: props.processingQueue.queueName,
            },
            statistic: 'Average',
          }),
        ],
        width: 6,
        height: 6,
      }),
      
      // Error Rate
      new cloudwatch.SingleValueWidget({
        title: 'System Error Rate (%)',
        metrics: [
          new cloudwatch.MathExpression({
            expression: '(errors / invocations) * 100',
            usingMetrics: {
              errors: new cloudwatch.Metric({
                namespace: 'AWS/Lambda',
                metricName: 'Errors',
                dimensionsMap: {
                  FunctionName: props.uploadLambda.functionName,
                },
                statistic: 'Sum',
              }),
              invocations: new cloudwatch.Metric({
                namespace: 'AWS/Lambda',
                metricName: 'Invocations',
                dimensionsMap: {
                  FunctionName: props.uploadLambda.functionName,
                },
                statistic: 'Sum',
              }),
            },
          }),
        ],
        width: 6,
        height: 6,
      }),
      
      // Storage Utilization
      new cloudwatch.SingleValueWidget({
        title: 'Storage Used (GB)',
        metrics: [
          new cloudwatch.Metric({
            namespace: 'AWS/S3',
            metricName: 'BucketSizeBytes',
            dimensionsMap: {
              BucketName: props.mediaBucket.bucketName,
              StorageType: 'StandardStorage',
            },
            statistic: 'Average',
            period: cdk.Duration.days(1),
          }),
        ],
        width: 6,
        height: 6,
      })
    );

    // Lambda Performance Row
    this.mainDashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Lambda Function Invocations',
        left: [
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Invocations',
            dimensionsMap: { FunctionName: props.uploadLambda.functionName },
            label: 'Upload',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Invocations',
            dimensionsMap: { FunctionName: props.classificationLambda.functionName },
            label: 'Classification',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Invocations',
            dimensionsMap: { FunctionName: props.processingLambda.functionName },
            label: 'Processing',
          }),
        ],
        width: 12,
        height: 6,
      }),
      
      new cloudwatch.GraphWidget({
        title: 'Lambda Function Duration',
        left: [
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Duration',
            dimensionsMap: { FunctionName: props.uploadLambda.functionName },
            label: 'Upload',
            statistic: 'Average',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Duration',
            dimensionsMap: { FunctionName: props.classificationLambda.functionName },
            label: 'Classification',
            statistic: 'Average',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Duration',
            dimensionsMap: { FunctionName: props.processingLambda.functionName },
            label: 'Processing',
            statistic: 'Average',
          }),
        ],
        width: 12,
        height: 6,
      })
    );

    // Queue Metrics Row
    this.mainDashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'SQS Queue Metrics',
        left: [
          new cloudwatch.Metric({
            namespace: 'AWS/SQS',
            metricName: 'NumberOfMessagesSent',
            dimensionsMap: { QueueName: props.processingQueue.queueName },
            label: 'Messages Sent',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/SQS',
            metricName: 'NumberOfMessagesReceived',
            dimensionsMap: { QueueName: props.processingQueue.queueName },
            label: 'Messages Received',
          }),
        ],
        right: [
          new cloudwatch.Metric({
            namespace: 'AWS/SQS',
            metricName: 'ApproximateNumberOfVisibleMessages',
            dimensionsMap: { QueueName: props.processingQueue.queueName },
            label: 'Queue Depth',
          }),
        ],
        width: 24,
        height: 6,
      })
    );
  }

  private createOperationalDashboard(props: MonitoringStackProps): void {
    this.operationalDashboard = new cloudwatch.Dashboard(this, 'OperationalDashboard', {
      dashboardName: 'MediaWorkflow-OperationalDashboard',
      defaultInterval: cdk.Duration.minutes(5),
    });

    // Error Tracking Row
    this.operationalDashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: '# Operational Monitoring\n\nDetailed system health and error tracking.',
        width: 24,
        height: 2,
      })
    );

    this.operationalDashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Lambda Errors by Function',
        left: [
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Errors',
            dimensionsMap: { FunctionName: props.uploadLambda.functionName },
            label: 'Upload Errors',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Errors',
            dimensionsMap: { FunctionName: props.classificationLambda.functionName },
            label: 'Classification Errors',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Errors',
            dimensionsMap: { FunctionName: props.processingLambda.functionName },
            label: 'Processing Errors',
          }),
        ],
        width: 12,
        height: 6,
      }),
      
      new cloudwatch.GraphWidget({
        title: 'Lambda Throttles and Timeouts',
        left: [
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Throttles',
            dimensionsMap: { FunctionName: props.uploadLambda.functionName },
            label: 'Upload Throttles',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/Lambda',
            metricName: 'Throttles',
            dimensionsMap: { FunctionName: props.classificationLambda.functionName },
            label: 'Classification Throttles',
          }),
        ],
        width: 12,
        height: 6,
      })
    );

    // DynamoDB Performance Row
    this.operationalDashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'DynamoDB Read/Write Capacity',
        left: [
          new cloudwatch.Metric({
            namespace: 'AWS/DynamoDB',
            metricName: 'ConsumedReadCapacityUnits',
            dimensionsMap: { TableName: props.metadataTable.tableName },
            label: 'Metadata Read',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/DynamoDB',
            metricName: 'ConsumedWriteCapacityUnits',
            dimensionsMap: { TableName: props.metadataTable.tableName },
            label: 'Metadata Write',
          }),
        ],
        width: 12,
        height: 6,
      }),
      
      new cloudwatch.GraphWidget({
        title: 'DynamoDB Throttles and Errors',
        left: [
          new cloudwatch.Metric({
            namespace: 'AWS/DynamoDB',
            metricName: 'ThrottledRequests',
            dimensionsMap: { TableName: props.metadataTable.tableName },
            label: 'Throttled Requests',
          }),
          new cloudwatch.Metric({
            namespace: 'AWS/DynamoDB',
            metricName: 'SystemErrors',
            dimensionsMap: { TableName: props.metadataTable.tableName },
            label: 'System Errors',
          }),
        ],
        width: 12,
        height: 6,
      })
    );
  }

  private createBusinessDashboard(props: MonitoringStackProps): void {
    this.businessDashboard = new cloudwatch.Dashboard(this, 'BusinessDashboard', {
      dashboardName: 'MediaWorkflow-BusinessDashboard',
      defaultInterval: cdk.Duration.hours(1),
    });

    this.businessDashboard.addWidgets(
      new cloudwatch.TextWidget({
        markdown: '# Business Metrics\n\nKey performance indicators and business insights.',
        width: 24,
        height: 2,
      })
    );

    // Custom business metrics will be added here
    // These would typically come from custom metrics published by the Lambda functions
    this.businessDashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Files Processed by Type',
        left: [
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'FilesProcessed',
            dimensionsMap: { MediaType: 'image' },
            label: 'Images',
            statistic: 'Sum',
          }),
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'FilesProcessed',
            dimensionsMap: { MediaType: 'video' },
            label: 'Videos',
            statistic: 'Sum',
          }),
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'FilesProcessed',
            dimensionsMap: { MediaType: 'document' },
            label: 'Documents',
            statistic: 'Sum',
          }),
        ],
        width: 12,
        height: 6,
      }),
      
      new cloudwatch.GraphWidget({
        title: 'Processing Time by Media Type',
        left: [
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'ProcessingTime',
            dimensionsMap: { MediaType: 'image' },
            label: 'Image Processing Time',
            statistic: 'Average',
          }),
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'ProcessingTime',
            dimensionsMap: { MediaType: 'video' },
            label: 'Video Processing Time',
            statistic: 'Average',
          }),
        ],
        width: 12,
        height: 6,
      })
    );

    // Storage tier distribution
    this.businessDashboard.addWidgets(
      new cloudwatch.GraphWidget({
        title: 'Storage Tier Distribution',
        left: [
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'StorageDistribution',
            dimensionsMap: { StorageTier: 'Standard' },
            label: 'Standard',
            statistic: 'Sum',
          }),
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'StorageDistribution',
            dimensionsMap: { StorageTier: 'IA' },
            label: 'Infrequent Access',
            statistic: 'Sum',
          }),
          new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'StorageDistribution',
            dimensionsMap: { StorageTier: 'Glacier' },
            label: 'Glacier',
            statistic: 'Sum',
          }),
        ],
        width: 24,
        height: 6,
      })
    );
  }
  private createLambdaAlarms(props: MonitoringStackProps): void {
    const lambdaFunctions = [
      { name: 'Upload', func: props.uploadLambda },
      { name: 'S3UploadHandler', func: props.s3UploadHandler },
      { name: 'Classification', func: props.classificationLambda },
      { name: 'Processing', func: props.processingLambda },
      { name: 'LifecycleManager', func: props.lifecycleManagerLambda },
      { name: 'ArchiveHandler', func: props.archiveHandlerLambda },
      { name: 'DeletionHandler', func: props.deletionHandlerLambda },
    ];

    lambdaFunctions.forEach(({ name, func }) => {
      // Error rate alarm
      new cloudwatch.Alarm(this, `${name}ErrorRateAlarm`, {
        alarmName: `MediaWorkflow-${name}-ErrorRate`,
        alarmDescription: `High error rate for ${name} Lambda function`,
        metric: new cloudwatch.MathExpression({
          expression: '(errors / invocations) * 100',
          usingMetrics: {
            errors: new cloudwatch.Metric({
              namespace: 'AWS/Lambda',
              metricName: 'Errors',
              dimensionsMap: { FunctionName: func.functionName },
              statistic: 'Sum',
              period: cdk.Duration.minutes(5),
            }),
            invocations: new cloudwatch.Metric({
              namespace: 'AWS/Lambda',
              metricName: 'Invocations',
              dimensionsMap: { FunctionName: func.functionName },
              statistic: 'Sum',
              period: cdk.Duration.minutes(5),
            }),
          },
        }),
        threshold: 5, // 5% error rate
        evaluationPeriods: 2,
        datapointsToAlarm: 2,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));

      // Duration alarm
      new cloudwatch.Alarm(this, `${name}DurationAlarm`, {
        alarmName: `MediaWorkflow-${name}-Duration`,
        alarmDescription: `High duration for ${name} Lambda function`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/Lambda',
          metricName: 'Duration',
          dimensionsMap: { FunctionName: func.functionName },
          statistic: 'Average',
          period: cdk.Duration.minutes(5),
        }),
        threshold: func.timeout ? func.timeout.toMilliseconds() * 0.8 : 240000, // 80% of timeout
        evaluationPeriods: 3,
        datapointsToAlarm: 2,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));

      // Throttle alarm
      new cloudwatch.Alarm(this, `${name}ThrottleAlarm`, {
        alarmName: `MediaWorkflow-${name}-Throttles`,
        alarmDescription: `Throttles detected for ${name} Lambda function`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/Lambda',
          metricName: 'Throttles',
          dimensionsMap: { FunctionName: func.functionName },
          statistic: 'Sum',
          period: cdk.Duration.minutes(5),
        }),
        threshold: 1,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cloudwatchActions.SnsAction(this.criticalAlarmTopic));
    });
  }

  private createDynamoDBAlarms(props: MonitoringStackProps): void {
    const tables = [
      { name: 'Metadata', table: props.metadataTable },
      { name: 'Workflow', table: props.workflowTable },
      { name: 'ProcessingJob', table: props.processingJobTable },
    ];

    tables.forEach(({ name, table }) => {
      // Throttle alarm
      new cloudwatch.Alarm(this, `${name}TableThrottleAlarm`, {
        alarmName: `MediaWorkflow-${name}Table-Throttles`,
        alarmDescription: `Throttled requests for ${name} DynamoDB table`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/DynamoDB',
          metricName: 'ThrottledRequests',
          dimensionsMap: { TableName: table.tableName },
          statistic: 'Sum',
          period: cdk.Duration.minutes(5),
        }),
        threshold: 1,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cloudwatchActions.SnsAction(this.criticalAlarmTopic));

      // System errors alarm
      new cloudwatch.Alarm(this, `${name}TableSystemErrorsAlarm`, {
        alarmName: `MediaWorkflow-${name}Table-SystemErrors`,
        alarmDescription: `System errors for ${name} DynamoDB table`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/DynamoDB',
          metricName: 'SystemErrors',
          dimensionsMap: { TableName: table.tableName },
          statistic: 'Sum',
          period: cdk.Duration.minutes(5),
        }),
        threshold: 1,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cloudwatchActions.SnsAction(this.criticalAlarmTopic));
    });
  }

  private createSQSAlarms(props: MonitoringStackProps): void {
    // Processing queue depth alarm
    new cloudwatch.Alarm(this, 'ProcessingQueueDepthAlarm', {
      alarmName: 'MediaWorkflow-ProcessingQueue-Depth',
      alarmDescription: 'High message count in processing queue',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/SQS',
        metricName: 'ApproximateNumberOfVisibleMessages',
        dimensionsMap: { QueueName: props.processingQueue.queueName },
        statistic: 'Average',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 100,
      evaluationPeriods: 3,
      datapointsToAlarm: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));

    // Processing queue age alarm
    new cloudwatch.Alarm(this, 'ProcessingQueueAgeAlarm', {
      alarmName: 'MediaWorkflow-ProcessingQueue-Age',
      alarmDescription: 'Old messages in processing queue',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/SQS',
        metricName: 'ApproximateAgeOfOldestMessage',
        dimensionsMap: { QueueName: props.processingQueue.queueName },
        statistic: 'Maximum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 900, // 15 minutes
      evaluationPeriods: 2,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));
  }

  private createS3Alarms(props: MonitoringStackProps): void {
    // S3 4xx errors alarm
    new cloudwatch.Alarm(this, 'S3ClientErrorsAlarm', {
      alarmName: 'MediaWorkflow-S3-ClientErrors',
      alarmDescription: 'High rate of S3 client errors (4xx)',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/S3',
        metricName: '4xxErrors',
        dimensionsMap: { BucketName: props.mediaBucket.bucketName },
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 10,
      evaluationPeriods: 2,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));

    // S3 5xx errors alarm
    new cloudwatch.Alarm(this, 'S3ServerErrorsAlarm', {
      alarmName: 'MediaWorkflow-S3-ServerErrors',
      alarmDescription: 'S3 server errors (5xx)',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/S3',
        metricName: '5xxErrors',
        dimensionsMap: { BucketName: props.mediaBucket.bucketName },
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.criticalAlarmTopic));
  }

  private createStepFunctionsAlarms(props: MonitoringStackProps): void {
    const stateMachines = [
      { name: 'ImageProcessing', sm: props.imageProcessingStateMachine },
      { name: 'VideoProcessing', sm: props.videoProcessingStateMachine },
      { name: 'DocumentProcessing', sm: props.documentProcessingStateMachine },
      { name: 'GenericProcessing', sm: props.genericProcessingStateMachine },
    ];

    stateMachines.forEach(({ name, sm }) => {
      // Execution failures alarm
      new cloudwatch.Alarm(this, `${name}StateMachineFailuresAlarm`, {
        alarmName: `MediaWorkflow-${name}StateMachine-Failures`,
        alarmDescription: `Failed executions for ${name} state machine`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/States',
          metricName: 'ExecutionsFailed',
          dimensionsMap: { StateMachineArn: sm.stateMachineArn },
          statistic: 'Sum',
          period: cdk.Duration.minutes(5),
        }),
        threshold: 1,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));

      // Execution timeouts alarm
      new cloudwatch.Alarm(this, `${name}StateMachineTimeoutsAlarm`, {
        alarmName: `MediaWorkflow-${name}StateMachine-Timeouts`,
        alarmDescription: `Timed out executions for ${name} state machine`,
        metric: new cloudwatch.Metric({
          namespace: 'AWS/States',
          metricName: 'ExecutionsTimedOut',
          dimensionsMap: { StateMachineArn: sm.stateMachineArn },
          statistic: 'Sum',
          period: cdk.Duration.minutes(5),
        }),
        threshold: 1,
        evaluationPeriods: 1,
        datapointsToAlarm: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));
    });
  }

  private createAPIGatewayAlarms(props: MonitoringStackProps): void {
    // API Gateway 4xx errors alarm
    new cloudwatch.Alarm(this, 'APIGateway4xxErrorsAlarm', {
      alarmName: 'MediaWorkflow-APIGateway-4xxErrors',
      alarmDescription: 'High rate of API Gateway client errors (4xx)',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/ApiGateway',
        metricName: '4XXError',
        dimensionsMap: { ApiName: props.uploadApi.restApiName },
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 20,
      evaluationPeriods: 2,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));

    // API Gateway 5xx errors alarm
    new cloudwatch.Alarm(this, 'APIGateway5xxErrorsAlarm', {
      alarmName: 'MediaWorkflow-APIGateway-5xxErrors',
      alarmDescription: 'API Gateway server errors (5xx)',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/ApiGateway',
        metricName: '5XXError',
        dimensionsMap: { ApiName: props.uploadApi.restApiName },
        statistic: 'Sum',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 5,
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.criticalAlarmTopic));

    // API Gateway latency alarm
    new cloudwatch.Alarm(this, 'APIGatewayLatencyAlarm', {
      alarmName: 'MediaWorkflow-APIGateway-Latency',
      alarmDescription: 'High API Gateway latency',
      metric: new cloudwatch.Metric({
        namespace: 'AWS/ApiGateway',
        metricName: 'Latency',
        dimensionsMap: { ApiName: props.uploadApi.restApiName },
        statistic: 'Average',
        period: cdk.Duration.minutes(5),
      }),
      threshold: 5000, // 5 seconds
      evaluationPeriods: 3,
      datapointsToAlarm: 2,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));
  }

  private createCustomBusinessAlarms(props: MonitoringStackProps): void {
    // File processing success rate alarm
    new cloudwatch.Alarm(this, 'FileProcessingSuccessRateAlarm', {
      alarmName: 'MediaWorkflow-FileProcessing-SuccessRate',
      alarmDescription: 'Low file processing success rate',
      metric: new cloudwatch.MathExpression({
        expression: '(successful / total) * 100',
        usingMetrics: {
          successful: new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'FilesProcessed',
            dimensionsMap: { Status: 'Success' },
            statistic: 'Sum',
            period: cdk.Duration.minutes(15),
          }),
          total: new cloudwatch.Metric({
            namespace: 'MediaWorkflow/Business',
            metricName: 'FilesProcessed',
            dimensionsMap: { Status: 'Total' },
            statistic: 'Sum',
            period: cdk.Duration.minutes(15),
          }),
        },
      }),
      threshold: 95, // 95% success rate
      comparisonOperator: cloudwatch.ComparisonOperator.LESS_THAN_THRESHOLD,
      evaluationPeriods: 2,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));

    // Storage cost alarm (estimated)
    new cloudwatch.Alarm(this, 'StorageCostAlarm', {
      alarmName: 'MediaWorkflow-Storage-Cost',
      alarmDescription: 'High storage costs detected',
      metric: new cloudwatch.Metric({
        namespace: 'MediaWorkflow/Business',
        metricName: 'EstimatedStorageCost',
        statistic: 'Maximum',
        period: cdk.Duration.hours(1),
      }),
      threshold: 1000, // $1000 per hour
      evaluationPeriods: 1,
      datapointsToAlarm: 1,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    }).addAlarmAction(new cloudwatchActions.SnsAction(this.errorNotificationTopic));
  }

  private createLogGroups(props: MonitoringStackProps): void {
    // Create log groups for Lambda functions with proper retention
    const lambdaFunctions = [
      props.uploadLambda,
      props.s3UploadHandler,
      props.classificationLambda,
      props.processingLambda,
      props.lifecycleManagerLambda,
      props.archiveHandlerLambda,
      props.deletionHandlerLambda,
    ];

    lambdaFunctions.forEach((func, index) => {
      new logs.LogGroup(this, `LambdaLogGroup${index}`, {
        logGroupName: `/aws/lambda/${func.functionName}`,
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      });
    });

    // Create log group for API Gateway
    new logs.LogGroup(this, 'APIGatewayLogGroup', {
      logGroupName: `/aws/apigateway/${props.uploadApi.restApiName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Create log group for EventBridge
    new logs.LogGroup(this, 'EventBridgeLogGroup', {
      logGroupName: `/aws/events/${props.eventBus.eventBusName}`,
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Create log group for custom application logs
    new logs.LogGroup(this, 'ApplicationLogGroup', {
      logGroupName: '/mediaworkflow/application',
      retention: logs.RetentionDays.THREE_MONTHS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Create log group for audit logs
    new logs.LogGroup(this, 'AuditLogGroup', {
      logGroupName: '/mediaworkflow/audit',
      retention: logs.RetentionDays.ONE_YEAR,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
  }
}