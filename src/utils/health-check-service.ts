import { DynamoDBClient, DescribeTableCommand } from '@aws-sdk/client-dynamodb';
import { S3Client, ListBucketsCommand, HeadBucketCommand } from '@aws-sdk/client-s3';
import { EventBridgeClient, ListRulesCommand } from '@aws-sdk/client-eventbridge';
import { SNSClient, ListTopicsCommand } from '@aws-sdk/client-sns';
import { SQSClient, GetQueueAttributesCommand } from '@aws-sdk/client-sqs';
import { RekognitionClient, DescribeProjectsCommand } from '@aws-sdk/client-rekognition';
import { TextractClient, GetDocumentAnalysisCommand } from '@aws-sdk/client-textract';
import { logger } from './logger';
import { ServiceHealthCheck, ServiceStatus } from './service-resilience';

export interface HealthCheckResult {
  serviceName: string;
  isHealthy: boolean;
  responseTime: number;
  timestamp: number;
  details: Record<string, any>;
  error?: string;
}

export interface SystemHealthStatus {
  overallHealth: 'healthy' | 'degraded' | 'unhealthy';
  timestamp: number;
  services: Record<string, HealthCheckResult>;
  summary: {
    totalServices: number;
    healthyServices: number;
    degradedServices: number;
    unhealthyServices: number;
  };
}

export class HealthCheckService {
  private dynamoClient: DynamoDBClient;
  private s3Client: S3Client;
  private eventBridgeClient: EventBridgeClient;
  private snsClient: SNSClient;
  private sqsClient: SQSClient;
  private rekognitionClient: RekognitionClient;
  private textractClient: TextractClient;

  constructor() {
    this.dynamoClient = new DynamoDBClient({});
    this.s3Client = new S3Client({});
    this.eventBridgeClient = new EventBridgeClient({});
    this.snsClient = new SNSClient({});
    this.sqsClient = new SQSClient({});
    this.rekognitionClient = new RekognitionClient({});
    this.textractClient = new TextractClient({});
  }

  /**
   * Perform comprehensive system health check
   */
  async performSystemHealthCheck(): Promise<SystemHealthStatus> {
    const startTime = Date.now();
    
    logger.info('Starting system health check');

    const healthChecks = [
      this.checkDynamoDBHealth(),
      this.checkS3Health(),
      this.checkEventBridgeHealth(),
      this.checkSNSHealth(),
      this.checkSQSHealth(),
      this.checkRekognitionHealth(),
      this.checkTextractHealth()
    ];

    const results = await Promise.allSettled(healthChecks);
    const services: Record<string, HealthCheckResult> = {};
    
    let healthyCount = 0;
    let degradedCount = 0;
    let unhealthyCount = 0;

    results.forEach((result, index) => {
      const serviceNames = [
        'dynamodb', 's3', 'eventbridge', 'sns', 'sqs', 'rekognition', 'textract'
      ];
      const serviceName = serviceNames[index];

      if (result.status === 'fulfilled') {
        services[serviceName] = result.value;
        
        if (result.value.isHealthy) {
          healthyCount++;
        } else {
          unhealthyCount++;
        }
      } else {
        services[serviceName] = {
          serviceName,
          isHealthy: false,
          responseTime: Date.now() - startTime,
          timestamp: Date.now(),
          details: {},
          error: result.reason instanceof Error ? result.reason.message : String(result.reason)
        };
        unhealthyCount++;
      }
    });

    const totalServices = Object.keys(services).length;
    const overallHealth = this.determineOverallHealth(healthyCount, degradedCount, unhealthyCount);

    const systemStatus: SystemHealthStatus = {
      overallHealth,
      timestamp: Date.now(),
      services,
      summary: {
        totalServices,
        healthyServices: healthyCount,
        degradedServices: degradedCount,
        unhealthyServices: unhealthyCount
      }
    };

    logger.info('System health check completed', {
      overallHealth,
      duration: Date.now() - startTime,
      summary: systemStatus.summary
    });

    return systemStatus;
  }

  /**
   * Check DynamoDB health
   */
  async checkDynamoDBHealth(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const serviceName = 'dynamodb';

    try {
      // Try to describe a table (using metadata table if available)
      const tableName = process.env.METADATA_TABLE_NAME || 'test-table';
      
      const result = await this.dynamoClient.send(new DescribeTableCommand({
        TableName: tableName
      }));

      const responseTime = Date.now() - startTime;
      const isHealthy = result.Table?.TableStatus === 'ACTIVE';

      return {
        serviceName,
        isHealthy,
        responseTime,
        timestamp: Date.now(),
        details: {
          tableStatus: result.Table?.TableStatus,
          itemCount: result.Table?.ItemCount,
          tableSizeBytes: result.Table?.TableSizeBytes
        }
      };

    } catch (error) {
      const responseTime = Date.now() - startTime;
      
      return {
        serviceName,
        isHealthy: false,
        responseTime,
        timestamp: Date.now(),
        details: {},
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Check S3 health
   */
  async checkS3Health(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const serviceName = 's3';

    try {
      // Try to list buckets or check a specific bucket
      const bucketName = process.env.MEDIA_BUCKET_NAME;
      
      if (bucketName) {
        await this.s3Client.send(new HeadBucketCommand({
          Bucket: bucketName
        }));
      } else {
        await this.s3Client.send(new ListBucketsCommand({}));
      }

      const responseTime = Date.now() - startTime;

      return {
        serviceName,
        isHealthy: true,
        responseTime,
        timestamp: Date.now(),
        details: {
          bucketChecked: bucketName || 'list-buckets'
        }
      };

    } catch (error) {
      const responseTime = Date.now() - startTime;
      
      return {
        serviceName,
        isHealthy: false,
        responseTime,
        timestamp: Date.now(),
        details: {},
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Check EventBridge health
   */
  async checkEventBridgeHealth(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const serviceName = 'eventbridge';

    try {
      const eventBusName = process.env.EVENT_BUS_NAME || 'default';
      
      const result = await this.eventBridgeClient.send(new ListRulesCommand({
        EventBusName: eventBusName,
        Limit: 1
      }));

      const responseTime = Date.now() - startTime;

      return {
        serviceName,
        isHealthy: true,
        responseTime,
        timestamp: Date.now(),
        details: {
          eventBusName,
          rulesCount: result.Rules?.length || 0
        }
      };

    } catch (error) {
      const responseTime = Date.now() - startTime;
      
      return {
        serviceName,
        isHealthy: false,
        responseTime,
        timestamp: Date.now(),
        details: {},
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Check SNS health
   */
  async checkSNSHealth(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const serviceName = 'sns';

    try {
      const result = await this.snsClient.send(new ListTopicsCommand({
        NextToken: undefined
      }));

      const responseTime = Date.now() - startTime;

      return {
        serviceName,
        isHealthy: true,
        responseTime,
        timestamp: Date.now(),
        details: {
          topicsCount: result.Topics?.length || 0
        }
      };

    } catch (error) {
      const responseTime = Date.now() - startTime;
      
      return {
        serviceName,
        isHealthy: false,
        responseTime,
        timestamp: Date.now(),
        details: {},
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Check SQS health
   */
  async checkSQSHealth(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const serviceName = 'sqs';

    try {
      const queueUrl = process.env.PROCESSING_QUEUE_URL;
      
      if (queueUrl) {
        const result = await this.sqsClient.send(new GetQueueAttributesCommand({
          QueueUrl: queueUrl,
          AttributeNames: ['ApproximateNumberOfMessages', 'ApproximateNumberOfMessagesNotVisible']
        }));

        const responseTime = Date.now() - startTime;
        const messageCount = parseInt(result.Attributes?.ApproximateNumberOfMessages || '0');
        const inFlightCount = parseInt(result.Attributes?.ApproximateNumberOfMessagesNotVisible || '0');

        return {
          serviceName,
          isHealthy: true,
          responseTime,
          timestamp: Date.now(),
          details: {
            queueUrl,
            messagesInQueue: messageCount,
            messagesInFlight: inFlightCount
          }
        };
      } else {
        // If no specific queue, just test the service is available
        return {
          serviceName,
          isHealthy: true,
          responseTime: Date.now() - startTime,
          timestamp: Date.now(),
          details: {
            note: 'No specific queue configured for health check'
          }
        };
      }

    } catch (error) {
      const responseTime = Date.now() - startTime;
      
      return {
        serviceName,
        isHealthy: false,
        responseTime,
        timestamp: Date.now(),
        details: {},
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Check Rekognition health
   */
  async checkRekognitionHealth(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const serviceName = 'rekognition';

    try {
      // Try to list projects (this is a lightweight operation)
      await this.rekognitionClient.send(new DescribeProjectsCommand({
        MaxResults: 1
      }));

      const responseTime = Date.now() - startTime;

      return {
        serviceName,
        isHealthy: true,
        responseTime,
        timestamp: Date.now(),
        details: {
          note: 'Service available'
        }
      };

    } catch (error) {
      const responseTime = Date.now() - startTime;
      
      // Some errors are expected (like no projects), so we check for service availability
      const isServiceError = error instanceof Error && 
        (error.message.includes('UnauthorizedOperation') || 
         error.message.includes('AccessDenied') ||
         error.message.includes('InvalidParameterException'));

      return {
        serviceName,
        isHealthy: !isServiceError,
        responseTime,
        timestamp: Date.now(),
        details: {},
        error: error instanceof Error ? error.message : String(error)
      };
    }
  }

  /**
   * Check Textract health
   */
  async checkTextractHealth(): Promise<HealthCheckResult> {
    const startTime = Date.now();
    const serviceName = 'textract';

    try {
      // Try a lightweight operation - this will fail but tells us the service is available
      await this.textractClient.send(new GetDocumentAnalysisCommand({
        JobId: 'test-job-id'
      }));

      const responseTime = Date.now() - startTime;

      return {
        serviceName,
        isHealthy: true,
        responseTime,
        timestamp: Date.now(),
        details: {
          note: 'Service available'
        }
      };

    } catch (error) {
      const responseTime = Date.now() - startTime;
      
      // InvalidJobIdException means the service is available
      const isServiceAvailable = error instanceof Error && 
        (error.message.includes('InvalidJobIdException') ||
         error.message.includes('InvalidParameterException'));

      return {
        serviceName,
        isHealthy: isServiceAvailable,
        responseTime,
        timestamp: Date.now(),
        details: {},
        error: isServiceAvailable ? undefined : (error instanceof Error ? error.message : String(error))
      };
    }
  }

  /**
   * Check specific service health
   */
  async checkServiceHealth(serviceName: string): Promise<HealthCheckResult> {
    switch (serviceName.toLowerCase()) {
      case 'dynamodb':
        return this.checkDynamoDBHealth();
      case 's3':
        return this.checkS3Health();
      case 'eventbridge':
        return this.checkEventBridgeHealth();
      case 'sns':
        return this.checkSNSHealth();
      case 'sqs':
        return this.checkSQSHealth();
      case 'rekognition':
        return this.checkRekognitionHealth();
      case 'textract':
        return this.checkTextractHealth();
      default:
        throw new Error(`Unknown service: ${serviceName}`);
    }
  }

  /**
   * Determine overall system health
   */
  private determineOverallHealth(
    healthy: number, 
    degraded: number, 
    unhealthy: number
  ): 'healthy' | 'degraded' | 'unhealthy' {
    const total = healthy + degraded + unhealthy;
    
    if (unhealthy === 0 && degraded === 0) {
      return 'healthy';
    }
    
    if (unhealthy / total > 0.5) {
      return 'unhealthy';
    }
    
    return 'degraded';
  }

  /**
   * Create service health check configuration
   */
  static createHealthCheckConfig(serviceName: string): ServiceHealthCheck {
    const baseConfig = {
      serviceName,
      timeout: 30000, // 30 seconds
      healthyThreshold: 2,
      unhealthyThreshold: 3,
      interval: 60000 // 1 minute
    };

    switch (serviceName.toLowerCase()) {
      case 'dynamodb':
        return {
          ...baseConfig,
          timeout: 10000, // 10 seconds for DynamoDB
          interval: 30000 // 30 seconds
        };
      
      case 's3':
        return {
          ...baseConfig,
          timeout: 15000, // 15 seconds for S3
          interval: 60000 // 1 minute
        };
      
      case 'rekognition':
      case 'textract':
        return {
          ...baseConfig,
          timeout: 45000, // 45 seconds for ML services
          interval: 300000, // 5 minutes
          unhealthyThreshold: 2 // More sensitive for ML services
        };
      
      default:
        return baseConfig;
    }
  }

  /**
   * Get service discovery information
   */
  async getServiceDiscoveryInfo(): Promise<Record<string, any>> {
    return {
      services: {
        dynamodb: {
          endpoint: process.env.DYNAMODB_ENDPOINT || 'default',
          region: process.env.AWS_REGION || 'us-east-1',
          tables: {
            metadata: process.env.METADATA_TABLE_NAME,
            processing: process.env.PROCESSING_TABLE_NAME
          }
        },
        s3: {
          endpoint: process.env.S3_ENDPOINT || 'default',
          region: process.env.AWS_REGION || 'us-east-1',
          buckets: {
            media: process.env.MEDIA_BUCKET_NAME,
            processed: process.env.PROCESSED_BUCKET_NAME
          }
        },
        eventbridge: {
          eventBusName: process.env.EVENT_BUS_NAME || 'default'
        },
        sqs: {
          processingQueue: process.env.PROCESSING_QUEUE_URL,
          dlq: process.env.DLQ_URL
        },
        sns: {
          alertTopic: process.env.ALERT_TOPIC_ARN,
          escalationTopic: process.env.ESCALATION_TOPIC_ARN
        }
      },
      timestamp: Date.now()
    };
  }
}