import { APIGatewayProxyEvent, APIGatewayProxyResult, ScheduledEvent, Context } from 'aws-lambda';
import { HealthCheckService, SystemHealthStatus } from '../utils/health-check-service';
import { ServiceResilienceManager } from '../utils/service-resilience';
import { CriticalErrorAlertingSystem, AlertSeverity, AlertCategory } from '../utils/critical-error-alerting';
import { logger } from '../utils/logger';

const healthCheckService = new HealthCheckService();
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

export const handler = async (
  event: APIGatewayProxyEvent | ScheduledEvent,
  context: Context
): Promise<APIGatewayProxyResult | void> => {
  logger.info('Health check handler invoked', {
    requestId: context.awsRequestId,
    eventType: 'httpMethod' in event ? 'API' : 'Scheduled'
  });

  try {
    if ('httpMethod' in event) {
      // Handle API Gateway requests
      return await handleApiRequest(event);
    } else {
      // Handle scheduled health checks
      await handleScheduledHealthCheck(event);
    }
  } catch (error) {
    logger.error('Health check handler failed', {
      error: error instanceof Error ? error.message : String(error)
    });

    if ('httpMethod' in event) {
      return {
        statusCode: 500,
        headers: {
          'Content-Type': 'application/json',
          'Access-Control-Allow-Origin': '*'
        },
        body: JSON.stringify({
          error: 'Internal server error',
          message: error instanceof Error ? error.message : String(error)
        })
      };
    }

    throw error;
  }
};

async function handleApiRequest(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const path = event.path;
  const method = event.httpMethod;

  logger.info('Processing API request', { path, method });

  try {
    switch (path) {
      case '/health':
        return await handleHealthCheck(event);
      
      case '/health/system':
        return await handleSystemHealthCheck(event);
      
      case '/health/service':
        return await handleServiceHealthCheck(event);
      
      case '/health/circuit-breakers':
        return await handleCircuitBreakerStatus(event);
      
      case '/health/discovery':
        return await handleServiceDiscovery(event);
      
      default:
        return {
          statusCode: 404,
          headers: {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
          },
          body: JSON.stringify({
            error: 'Not found',
            message: `Path ${path} not found`
          })
        };
    }
  } catch (error) {
    logger.error('API request failed', {
      path,
      method,
      error: error instanceof Error ? error.message : String(error)
    });

    return {
      statusCode: 500,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify({
        error: 'Internal server error',
        message: error instanceof Error ? error.message : String(error)
      })
    };
  }
}

async function handleHealthCheck(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  // Simple health check - just return that the service is running
  const healthStatus = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    service: 'media-workflow-health-check',
    version: process.env.SERVICE_VERSION || '1.0.0',
    uptime: process.uptime(),
    memory: process.memoryUsage()
  };

  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    },
    body: JSON.stringify(healthStatus)
  };
}

async function handleSystemHealthCheck(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const systemHealth = await healthCheckService.performSystemHealthCheck();
  
  // Determine HTTP status code based on overall health
  let statusCode = 200;
  if (systemHealth.overallHealth === 'degraded') {
    statusCode = 207; // Multi-Status
  } else if (systemHealth.overallHealth === 'unhealthy') {
    statusCode = 503; // Service Unavailable
  }

  return {
    statusCode,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    },
    body: JSON.stringify(systemHealth)
  };
}

async function handleServiceHealthCheck(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const serviceName = event.queryStringParameters?.service;
  
  if (!serviceName) {
    return {
      statusCode: 400,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify({
        error: 'Bad request',
        message: 'Service name is required'
      })
    };
  }

  try {
    const serviceHealth = await healthCheckService.checkServiceHealth(serviceName);
    
    const statusCode = serviceHealth.isHealthy ? 200 : 503;
    
    return {
      statusCode,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify(serviceHealth)
    };
  } catch (error) {
    return {
      statusCode: 400,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': '*'
      },
      body: JSON.stringify({
        error: 'Bad request',
        message: error instanceof Error ? error.message : String(error)
      })
    };
  }
}

async function handleCircuitBreakerStatus(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const circuitBreakerMetrics = resilienceManager.getCircuitBreakerMetrics();
  const serviceStatuses = resilienceManager.getAllServiceStatuses();

  const status = {
    circuitBreakers: circuitBreakerMetrics,
    serviceStatuses,
    timestamp: new Date().toISOString()
  };

  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    },
    body: JSON.stringify(status)
  };
}

async function handleServiceDiscovery(event: APIGatewayProxyEvent): Promise<APIGatewayProxyResult> {
  const discoveryInfo = await healthCheckService.getServiceDiscoveryInfo();

  return {
    statusCode: 200,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*'
    },
    body: JSON.stringify(discoveryInfo)
  };
}

async function handleScheduledHealthCheck(event: ScheduledEvent): Promise<void> {
  logger.info('Processing scheduled health check', {
    source: event.source,
    detailType: event['detail-type']
  });

  try {
    // Perform comprehensive system health check
    const systemHealth = await healthCheckService.performSystemHealthCheck();
    
    // Check for unhealthy services and send alerts
    await checkForUnhealthyServices(systemHealth);
    
    // Update service statuses in resilience manager
    await updateServiceStatuses(systemHealth);
    
    logger.info('Scheduled health check completed', {
      overallHealth: systemHealth.overallHealth,
      summary: systemHealth.summary
    });

  } catch (error) {
    logger.error('Scheduled health check failed', {
      error: error instanceof Error ? error.message : String(error)
    });

    // Send alert about health check failure
    const alert = CriticalErrorAlertingSystem.createAlertFromError(
      error instanceof Error ? error : new Error(String(error)),
      'health-check-service',
      AlertSeverity.HIGH,
      {
        eventType: 'scheduled-health-check',
        source: event.source
      }
    );

    try {
      await alertingSystem.sendAlert(alert);
    } catch (alertError) {
      logger.error('Failed to send health check failure alert', {
        error: alertError instanceof Error ? alertError.message : String(alertError)
      });
    }

    throw error;
  }
}

async function checkForUnhealthyServices(systemHealth: SystemHealthStatus): Promise<void> {
  const unhealthyServices = Object.entries(systemHealth.services)
    .filter(([_, service]) => !service.isHealthy);

  for (const [serviceName, serviceHealth] of unhealthyServices) {
    logger.warn('Unhealthy service detected', {
      serviceName,
      error: serviceHealth.error,
      responseTime: serviceHealth.responseTime
    });

    // Send alert for unhealthy service
    const alert = {
      id: '',
      severity: AlertSeverity.HIGH,
      category: AlertCategory.SERVICE_UNAVAILABLE,
      title: `Service ${serviceName} is unhealthy`,
      description: serviceHealth.error || 'Service health check failed',
      source: 'health-check-service',
      timestamp: Date.now(),
      metadata: {
        serviceName,
        responseTime: serviceHealth.responseTime,
        details: serviceHealth.details,
        healthCheckTimestamp: serviceHealth.timestamp
      },
      affectedServices: [serviceName],
      escalationLevel: 0,
      suppressionKey: `service-unhealthy-${serviceName}`
    };

    try {
      await alertingSystem.sendAlert(alert);
    } catch (error) {
      logger.error('Failed to send unhealthy service alert', {
        serviceName,
        error: error instanceof Error ? error.message : String(error)
      });
    }
  }
}

async function updateServiceStatuses(systemHealth: SystemHealthStatus): Promise<void> {
  // Update service statuses in the resilience manager
  for (const [serviceName, serviceHealth] of Object.entries(systemHealth.services)) {
    if (!serviceHealth.isHealthy) {
      resilienceManager.markServiceUnhealthy(
        serviceName, 
        serviceHealth.error || 'Health check failed'
      );
    } else {
      // Only mark as healthy if it was previously unhealthy
      const currentStatus = resilienceManager.getServiceStatus(serviceName);
      if (currentStatus && !currentStatus.isHealthy) {
        resilienceManager.markServiceHealthy(serviceName);
      }
    }
  }
}

// Health check configurations for different services
export const getHealthCheckConfigurations = () => {
  return {
    dynamodb: HealthCheckService.createHealthCheckConfig('dynamodb'),
    s3: HealthCheckService.createHealthCheckConfig('s3'),
    eventbridge: HealthCheckService.createHealthCheckConfig('eventbridge'),
    sns: HealthCheckService.createHealthCheckConfig('sns'),
    sqs: HealthCheckService.createHealthCheckConfig('sqs'),
    rekognition: HealthCheckService.createHealthCheckConfig('rekognition'),
    textract: HealthCheckService.createHealthCheckConfig('textract')
  };
};