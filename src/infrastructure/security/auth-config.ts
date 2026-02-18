import * as apigateway from 'aws-cdk-lib/aws-apigateway';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';

export interface AuthConfigProps {
  apiGateway: apigateway.RestApi;
  enableCognito?: boolean;
  enableApiKey?: boolean;
  enableCustomAuthorizer?: boolean;
  rateLimitPerSecond?: number;
  burstLimit?: number;
  dailyQuota?: number;
}

/**
 * Configures authentication and authorization for the media workflow API
 */
export class AuthConfig {
  public userPool?: cognito.UserPool;
  public userPoolClient?: cognito.UserPoolClient;
  public cognitoAuthorizer?: apigateway.CognitoUserPoolsAuthorizer;
  public customAuthorizer?: apigateway.RequestAuthorizer;
  public apiKey?: apigateway.ApiKey;
  public usagePlan?: apigateway.UsagePlan;
  public readonly accessLogGroup: logs.LogGroup;

  constructor(scope: Construct, id: string, props: AuthConfigProps) {
    // Create CloudWatch Log Group for API access logging
    this.accessLogGroup = new logs.LogGroup(scope, `${id}-APIAccessLogs`, {
      logGroupName: '/aws/apigateway/MediaWorkflow-AccessLogs',
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Configure Cognito User Pool if enabled
    if (props.enableCognito) {
      this.setupCognitoAuth(scope, id);
    }

    // Configure API Key authentication if enabled
    if (props.enableApiKey) {
      this.setupApiKeyAuth(scope, id, props);
    }

    // Configure custom authorizer if enabled
    if (props.enableCustomAuthorizer) {
      this.setupCustomAuthorizer(scope, id);
    }

    // Configure API Gateway logging and monitoring
    this.configureApiGatewayLogging(props.apiGateway);

    // Configure request validation
    this.configureRequestValidation(props.apiGateway);
  }

  /**
   * Sets up Cognito User Pool authentication
   */
  private setupCognitoAuth(scope: Construct, id: string): void {
    // Create Cognito User Pool
    this.userPool = new cognito.UserPool(scope, `${id}-UserPool`, {
      userPoolName: 'MediaWorkflow-UserPool',
      selfSignUpEnabled: false, // Admin-only user creation for security
      signInAliases: {
        email: true,
        username: true,
      },
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      mfa: cognito.Mfa.REQUIRED,
      mfaSecondFactor: {
        sms: false,
        otp: true,
      },
      deviceTracking: {
        challengeRequiredOnNewDevice: true,
        deviceOnlyRememberedOnUserPrompt: true,
      },
      userVerification: {
        emailSubject: 'Media Workflow - Verify your email',
        emailBody: 'Your verification code is {####}',
        emailStyle: cognito.VerificationEmailStyle.CODE,
      },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Create User Pool Client
    this.userPoolClient = new cognito.UserPoolClient(scope, `${id}-UserPoolClient`, {
      userPool: this.userPool,
      userPoolClientName: 'MediaWorkflow-WebClient',
      generateSecret: false, // For web applications
      authFlows: {
        userSrp: true,
        userPassword: false, // Disable less secure auth flows
        adminUserPassword: false,
      },
      oAuth: {
        flows: {
          authorizationCodeGrant: true,
          implicitCodeGrant: false, // Disable for security
        },
        scopes: [
          cognito.OAuthScope.OPENID,
          cognito.OAuthScope.EMAIL,
          cognito.OAuthScope.PROFILE,
        ],
        callbackUrls: ['https://localhost:3000/callback'], // Update for production
        logoutUrls: ['https://localhost:3000/logout'],
      },
      preventUserExistenceErrors: true,
      refreshTokenValidity: cdk.Duration.days(30),
      accessTokenValidity: cdk.Duration.hours(1),
      idTokenValidity: cdk.Duration.hours(1),
    });

    // Create Cognito Authorizer
    this.cognitoAuthorizer = new apigateway.CognitoUserPoolsAuthorizer(scope, `${id}-CognitoAuthorizer`, {
      cognitoUserPools: [this.userPool],
      authorizerName: 'MediaWorkflow-CognitoAuthorizer',
      identitySource: 'method.request.header.Authorization',
      resultsCacheTtl: cdk.Duration.minutes(5),
    });

    // Create admin user group
    new cognito.CfnUserPoolGroup(scope, `${id}-AdminGroup`, {
      userPoolId: this.userPool.userPoolId,
      groupName: 'MediaWorkflow-Admins',
      description: 'Administrators with full access to media workflow',
      precedence: 1,
    });

    // Create regular user group
    new cognito.CfnUserPoolGroup(scope, `${id}-UsersGroup`, {
      userPoolId: this.userPool.userPoolId,
      groupName: 'MediaWorkflow-Users',
      description: 'Regular users with limited access to media workflow',
      precedence: 10,
    });
  }

  /**
   * Sets up API Key authentication with usage plans
   */
  private setupApiKeyAuth(scope: Construct, id: string, props: AuthConfigProps): void {
    // Create API Key
    this.apiKey = new apigateway.ApiKey(scope, `${id}-APIKey`, {
      apiKeyName: 'MediaWorkflow-APIKey',
      description: 'API key for Media Workflow access',
      enabled: true,
    });

    // Create Usage Plan with rate limiting
    this.usagePlan = new apigateway.UsagePlan(scope, `${id}-UsagePlan`, {
      name: 'MediaWorkflow-UsagePlan',
      description: 'Usage plan for Media Workflow API with rate limiting',
      throttle: {
        rateLimit: props.rateLimitPerSecond || 100,
        burstLimit: props.burstLimit || 200,
      },
      quota: {
        limit: props.dailyQuota || 10000,
        period: apigateway.Period.DAY,
      },
    });

    // Associate API Key with Usage Plan
    this.usagePlan.addApiKey(this.apiKey);

    // Associate Usage Plan with API Gateway stage
    this.usagePlan.addApiStage({
      stage: props.apiGateway.deploymentStage,
    });
  }

  /**
   * Sets up custom Lambda authorizer
   */
  private setupCustomAuthorizer(scope: Construct, id: string): void {
    // Create Lambda function for custom authorization
    const authorizerFunction = new lambda.Function(scope, `${id}-AuthorizerFunction`, {
      functionName: 'MediaWorkflow-CustomAuthorizer',
      runtime: lambda.Runtime.NODEJS_18_X,
      handler: 'authorizer.handler',
      code: lambda.Code.fromInline(`
        exports.handler = async (event) => {
          console.log('Authorization event:', JSON.stringify(event, null, 2));
          
          // Extract token from Authorization header
          const token = event.authorizationToken;
          
          if (!token) {
            throw new Error('Unauthorized');
          }
          
          // Validate token (implement your validation logic here)
          const isValid = await validateToken(token);
          
          if (!isValid) {
            throw new Error('Unauthorized');
          }
          
          // Extract principal ID from token
          const principalId = extractPrincipalId(token);
          
          // Generate policy
          const policy = generatePolicy(principalId, 'Allow', event.methodArn);
          
          return policy;
        };
        
        async function validateToken(token) {
          // Implement token validation logic
          // This could validate JWT tokens, API keys, etc.
          return token.startsWith('valid-');
        }
        
        function extractPrincipalId(token) {
          // Extract user/principal ID from token
          return token.replace('valid-', '');
        }
        
        function generatePolicy(principalId, effect, resource) {
          const authResponse = {
            principalId: principalId,
          };
          
          if (effect && resource) {
            const policyDocument = {
              Version: '2012-10-17',
              Statement: [
                {
                  Action: 'execute-api:Invoke',
                  Effect: effect,
                  Resource: resource,
                },
              ],
            };
            authResponse.policyDocument = policyDocument;
          }
          
          // Add context information
          authResponse.context = {
            userId: principalId,
            timestamp: new Date().toISOString(),
          };
          
          return authResponse;
        }
      `),
      timeout: cdk.Duration.seconds(30),
      memorySize: 256,
      logRetention: logs.RetentionDays.ONE_MONTH,
    });

    // Grant CloudWatch Logs permissions
    authorizerFunction.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'logs:CreateLogGroup',
          'logs:CreateLogStream',
          'logs:PutLogEvents',
        ],
        resources: ['arn:aws:logs:*:*:*'],
      })
    );

    // Create Custom Authorizer
    this.customAuthorizer = new apigateway.RequestAuthorizer(scope, `${id}-CustomAuthorizer`, {
      handler: authorizerFunction,
      authorizerName: 'MediaWorkflow-CustomAuthorizer',
      identitySources: [apigateway.IdentitySource.header('Authorization')],
      resultsCacheTtl: cdk.Duration.minutes(5),
    });
  }

  /**
   * Configures API Gateway logging and monitoring
   */
  private configureApiGatewayLogging(api: apigateway.RestApi): void {
    // Create CloudWatch role for API Gateway
    const apiGatewayCloudWatchRole = new iam.Role(api, 'APIGatewayCloudWatchRole', {
      assumedBy: new iam.ServicePrincipal('apigateway.amazonaws.com'),
      managedPolicies: [
        iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AmazonAPIGatewayPushToCloudWatchLogs'),
      ],
    });

    // Configure API Gateway account settings for logging
    new apigateway.CfnAccount(api, 'APIGatewayAccount', {
      cloudWatchRoleArn: apiGatewayCloudWatchRole.roleArn,
    });

    // Update deployment options for enhanced logging
    const deployment = api.latestDeployment;
    if (deployment) {
      new apigateway.CfnStage(api, 'APIStageWithLogging', {
        restApiId: api.restApiId,
        deploymentId: deployment.deploymentId,
        stageName: 'v1',
        accessLogSetting: {
          destinationArn: this.accessLogGroup.logGroupArn,
          format: JSON.stringify({
            requestId: '$context.requestId',
            ip: '$context.identity.sourceIp',
            caller: '$context.identity.caller',
            user: '$context.identity.user',
            requestTime: '$context.requestTime',
            httpMethod: '$context.httpMethod',
            resourcePath: '$context.resourcePath',
            status: '$context.status',
            protocol: '$context.protocol',
            responseLength: '$context.responseLength',
            responseTime: '$context.responseTime',
            error: '$context.error.message',
            integrationError: '$context.integration.error',
          }),
        },
        methodSettings: [
          {
            resourcePath: '/*',
            httpMethod: '*',
            loggingLevel: 'INFO',
            dataTraceEnabled: true,
            metricsEnabled: true,
            throttlingRateLimit: 100,
            throttlingBurstLimit: 200,
          },
        ],
      });
    }
  }

  /**
   * Configures request validation for API endpoints
   */
  private configureRequestValidation(api: apigateway.RestApi): void {
    // Create request validator for body and parameters
    const requestValidator = new apigateway.RequestValidator(api, 'RequestValidator', {
      restApi: api,
      requestValidatorName: 'MediaWorkflow-RequestValidator',
      validateRequestBody: true,
      validateRequestParameters: true,
    });

    // Create common request models
    const uploadRequestModel = new apigateway.Model(api, 'UploadRequestModel', {
      restApi: api,
      contentType: 'application/json',
      modelName: 'UploadRequest',
      schema: {
        type: apigateway.JsonSchemaType.OBJECT,
        properties: {
          fileName: {
            type: apigateway.JsonSchemaType.STRING,
            minLength: 1,
            maxLength: 255,
            pattern: '^[a-zA-Z0-9._-]+$',
          },
          fileSize: {
            type: apigateway.JsonSchemaType.NUMBER,
            minimum: 1,
            maximum: 5368709120, // 5GB max
          },
          contentType: {
            type: apigateway.JsonSchemaType.STRING,
            enum: [
              'image/jpeg',
              'image/png',
              'image/gif',
              'image/webp',
              'video/mp4',
              'video/avi',
              'video/mov',
              'application/pdf',
              'application/msword',
              'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            ],
          },
          metadata: {
            type: apigateway.JsonSchemaType.OBJECT,
            additionalProperties: {
              type: apigateway.JsonSchemaType.STRING,
            },
          },
        },
        required: ['fileName', 'fileSize', 'contentType'],
        additionalProperties: false,
      },
    });

    // Create error response model
    const errorResponseModel = new apigateway.Model(api, 'ErrorResponseModel', {
      restApi: api,
      contentType: 'application/json',
      modelName: 'ErrorResponse',
      schema: {
        type: apigateway.JsonSchemaType.OBJECT,
        properties: {
          errorCode: { type: apigateway.JsonSchemaType.STRING },
          errorMessage: { type: apigateway.JsonSchemaType.STRING },
          timestamp: { type: apigateway.JsonSchemaType.STRING },
          requestId: { type: apigateway.JsonSchemaType.STRING },
          details: { type: apigateway.JsonSchemaType.OBJECT },
        },
        required: ['errorCode', 'errorMessage', 'timestamp', 'requestId'],
      },
    });
  }

  /**
   * Creates method options with appropriate authentication
   */
  public createSecureMethodOptions(authType: 'cognito' | 'apikey' | 'custom' | 'none' = 'apikey'): apigateway.MethodOptions {
    const baseOptions: apigateway.MethodOptions = {
      methodResponses: [
        {
          statusCode: '200',
          responseModels: {
            'application/json': apigateway.Model.EMPTY_MODEL,
          },
        },
        {
          statusCode: '400',
          responseModels: {
            'application/json': apigateway.Model.ERROR_MODEL,
          },
        },
        {
          statusCode: '401',
          responseModels: {
            'application/json': apigateway.Model.ERROR_MODEL,
          },
        },
        {
          statusCode: '403',
          responseModels: {
            'application/json': apigateway.Model.ERROR_MODEL,
          },
        },
        {
          statusCode: '500',
          responseModels: {
            'application/json': apigateway.Model.ERROR_MODEL,
          },
        },
      ],
    };

    switch (authType) {
      case 'cognito':
        return {
          ...baseOptions,
          authorizer: this.cognitoAuthorizer,
          authorizationType: apigateway.AuthorizationType.COGNITO,
        };
      case 'apikey':
        return {
          ...baseOptions,
          apiKeyRequired: true,
        };
      case 'custom':
        return {
          ...baseOptions,
          authorizer: this.customAuthorizer,
          authorizationType: apigateway.AuthorizationType.CUSTOM,
        };
      case 'none':
      default:
        return baseOptions;
    }
  }

  /**
   * Creates CORS configuration for secure cross-origin requests
   */
  public createCorsOptions(): apigateway.CorsOptions {
    return {
      allowOrigins: ['https://localhost:3000'], // Update for production domains
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: [
        'Content-Type',
        'X-Amz-Date',
        'Authorization',
        'X-Api-Key',
        'X-Amz-Security-Token',
        'X-Amz-User-Agent',
      ],
      allowCredentials: true,
      maxAge: cdk.Duration.hours(1),
    };
  }
}