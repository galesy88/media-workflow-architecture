import * as cdk from 'aws-cdk-lib';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

export interface XRayConfigProps {
  // Lambda functions to enable tracing for
  lambdaFunctions: lambda.Function[];
  
  // API Gateway to enable tracing for
  apiGateway?: apigateway.RestApi;
  
  // Step Functions to enable tracing for
  stateMachines?: sfn.StateMachine[];
}

export class XRayConfig extends Construct {
  constructor(scope: Construct, id: string, props: XRayConfigProps) {
    super(scope, id);

    // Enable X-Ray tracing for all Lambda functions
    this.enableLambdaTracing(props.lambdaFunctions);

    // Enable X-Ray tracing for API Gateway if provided
    if (props.apiGateway) {
      this.enableApiGatewayTracing(props.apiGateway);
    }

    // Enable X-Ray tracing for Step Functions if provided
    if (props.stateMachines) {
      this.enableStepFunctionsTracing(props.stateMachines);
    }

    // Create X-Ray service map and sampling rules
    this.createSamplingRules();
  }

  private enableLambdaTracing(lambdaFunctions: lambda.Function[]): void {
    lambdaFunctions.forEach((func) => {
      // Enable X-Ray tracing (note: _X_AMZN_TRACE_ID is reserved and set automatically by Lambda runtime)
      func.addEnvironment('AWS_XRAY_TRACING_NAME', func.functionName);
      func.addEnvironment('AWS_XRAY_CONTEXT_MISSING', 'LOG_ERROR');
      
      // Add environment variable to indicate X-Ray is enabled
      func.addEnvironment('XRAY_ENABLED', 'true');

      // Add X-Ray permissions
      func.addToRolePolicy(new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'xray:PutTraceSegments',
          'xray:PutTelemetryRecords',
          'xray:GetSamplingRules',
          'xray:GetSamplingTargets',
        ],
        resources: ['*'],
      }));

      // Configure tracing mode
      const cfnFunction = func.node.defaultChild as lambda.CfnFunction;
      cfnFunction.tracingConfig = {
        mode: 'Active',
      };
    });
  }

  private enableApiGatewayTracing(apiGateway: apigateway.RestApi): void {
    // Enable X-Ray tracing for API Gateway
    const cfnStage = apiGateway.deploymentStage.node.defaultChild as apigateway.CfnStage;
    cfnStage.tracingEnabled = true;

    // Add X-Ray permissions to API Gateway execution role
    const apiGatewayRole = new iam.Role(this, 'ApiGatewayXRayRole', {
      assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com'),
      inlinePolicies: {
        XRayPolicy: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              effect: iam.Effect.ALLOW,
              actions: [
                'xray:PutTraceSegments',
                'xray:PutTelemetryRecords',
              ],
              resources: ['*'],
            }),
          ],
        }),
      },
    });
  }

  private enableStepFunctionsTracing(stateMachines: sfn.StateMachine[]): void {
    stateMachines.forEach((stateMachine) => {
      // Enable X-Ray tracing for Step Functions
      const cfnStateMachine = stateMachine.node.defaultChild as sfn.CfnStateMachine;
      cfnStateMachine.tracingConfiguration = {
        enabled: true,
      };

      // Add X-Ray permissions to Step Functions execution role
      stateMachine.addToRolePolicy(new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'xray:PutTraceSegments',
          'xray:PutTelemetryRecords',
          'xray:GetSamplingRules',
          'xray:GetSamplingTargets',
        ],
        resources: ['*'],
      }));
    });
  }

  private createSamplingRules(): void {
    // Create custom sampling rules for different service patterns
    
    // High-priority operations (always sample)
    new cdk.CfnResource(this, 'HighPrioritySamplingRule', {
      type: 'AWS::XRay::SamplingRule',
      properties: {
        SamplingRule: {
          ruleName: 'MediaWorkflow-HighPriority',
          priority: 1000,
          fixedRate: 1.0, // 100% sampling
          reservoirSize: 10,
          serviceName: 'media-workflow',
          serviceType: '*',
          host: '*',
          httpMethod: '*',
          urlPath: '/upload*',
          version: 1,
        },
      },
    });

    // Error operations (always sample)
    new cdk.CfnResource(this, 'ErrorSamplingRule', {
      type: 'AWS::XRay::SamplingRule',
      properties: {
        SamplingRule: {
          ruleName: 'MediaWorkflow-Errors',
          priority: 2000,
          fixedRate: 1.0, // 100% sampling
          reservoirSize: 5,
          serviceName: 'media-workflow',
          serviceType: '*',
          host: '*',
          httpMethod: '*',
          urlPath: '*',
          version: 1,
          attributes: {
            error: 'true',
          },
        },
      },
    });

    // Processing operations (moderate sampling)
    new cdk.CfnResource(this, 'ProcessingSamplingRule', {
      type: 'AWS::XRay::SamplingRule',
      properties: {
        SamplingRule: {
          ruleName: 'MediaWorkflow-Processing',
          priority: 3000,
          fixedRate: 0.1, // 10% sampling
          reservoirSize: 2,
          serviceName: 'media-workflow',
          serviceType: '*',
          host: '*',
          httpMethod: '*',
          urlPath: '*',
          version: 1,
          attributes: {
            operation: 'processing',
          },
        },
      },
    });

    // Classification operations (moderate sampling)
    new cdk.CfnResource(this, 'ClassificationSamplingRule', {
      type: 'AWS::XRay::SamplingRule',
      properties: {
        SamplingRule: {
          ruleName: 'MediaWorkflow-Classification',
          priority: 3100,
          fixedRate: 0.1, // 10% sampling
          reservoirSize: 2,
          serviceName: 'media-workflow',
          serviceType: '*',
          host: '*',
          httpMethod: '*',
          urlPath: '*',
          version: 1,
          attributes: {
            operation: 'classification',
          },
        },
      },
    });

    // Archive operations (low sampling)
    new cdk.CfnResource(this, 'ArchiveSamplingRule', {
      type: 'AWS::XRay::SamplingRule',
      properties: {
        SamplingRule: {
          ruleName: 'MediaWorkflow-Archive',
          priority: 4000,
          fixedRate: 0.05, // 5% sampling
          reservoirSize: 1,
          serviceName: 'media-workflow',
          serviceType: '*',
          host: '*',
          httpMethod: '*',
          urlPath: '*',
          version: 1,
          attributes: {
            operation: 'archive',
          },
        },
      },
    });

    // Default rule (low sampling)
    new cdk.CfnResource(this, 'DefaultSamplingRule', {
      type: 'AWS::XRay::SamplingRule',
      properties: {
        SamplingRule: {
          ruleName: 'MediaWorkflow-Default',
          priority: 9000,
          fixedRate: 0.01, // 1% sampling
          reservoirSize: 1,
          serviceName: 'media-workflow',
          serviceType: '*',
          host: '*',
          httpMethod: '*',
          urlPath: '*',
          version: 1,
        },
      },
    });
  }
}