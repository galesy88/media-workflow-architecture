import { APIGatewayProxyEvent, Context } from 'aws-lambda';
import { handler } from './upload';
import { vi } from 'vitest';

// Mock AWS SDK clients
vi.mock('@aws-sdk/client-s3');
vi.mock('@aws-sdk/client-dynamodb');
vi.mock('@aws-sdk/client-eventbridge');
vi.mock('@aws-sdk/client-sns');
vi.mock('@aws-sdk/s3-request-presigner');

// Mock environment variables
process.env.MEDIA_BUCKET_NAME = 'test-bucket';
process.env.METADATA_TABLE_NAME = 'test-table';
process.env.EVENT_BUS_NAME = 'test-bus';
process.env.NOTIFICATION_TOPIC_ARN = 'test-topic-arn';

describe('Upload Lambda Handler', () => {
  const mockEvent: Partial<APIGatewayProxyEvent> = {
    httpMethod: 'POST',
    resource: '/upload',
    headers: {
      'Content-Type': 'application/json',
    },
    pathParameters: null,
    queryStringParameters: null,
    requestContext: {
      requestId: 'test-request-id',
      identity: {
        sourceIp: '127.0.0.1',
      },
    } as any,
  };

  const mockContext: Partial<Context> = {
    functionName: 'test-upload-handler',
    functionVersion: '$LATEST',
    awsRequestId: 'test-request-id',
    memoryLimitInMB: 128,
    getRemainingTimeInMillis: () => 30000,
  };

  beforeEach(async () => {
    vi.clearAllMocks();
    
    // Mock getSignedUrl
    const { getSignedUrl } = await import('@aws-sdk/s3-request-presigner');
    vi.mocked(getSignedUrl).mockResolvedValue('https://test-bucket.s3.amazonaws.com/test-presigned-url');
  });

  describe('POST /upload', () => {
    it('should validate and accept a valid upload request', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        body: JSON.stringify({
          fileName: 'test.jpg',
          fileSize: 1024,
          contentType: 'image/jpeg',
          metadata: { description: 'Test image' },
        }),
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(200);
      const body = JSON.parse(result.body);
      expect(body).toHaveProperty('fileId');
      expect(body).toHaveProperty('uploadUrl');
      expect(body).toHaveProperty('expiresAt');
      expect(body).toHaveProperty('s3Key');
    });

    it('should reject request with missing body', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        body: null,
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('MISSING_BODY');
    });

    it('should reject request with invalid JSON', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        body: 'invalid json',
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('INVALID_JSON');
    });

    it('should reject request with invalid file size', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        body: JSON.stringify({
          fileName: 'test.jpg',
          fileSize: 0, // Invalid size
          contentType: 'image/jpeg',
        }),
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toContain('File size must be at least');
    });

    it('should reject request with unsupported file type', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        body: JSON.stringify({
          fileName: 'test.exe',
          fileSize: 1024,
          contentType: 'application/x-executable',
        }),
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toContain('Unsupported file type');
    });

    it('should reject request with empty filename', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        body: JSON.stringify({
          fileName: '',
          fileSize: 1024,
          contentType: 'image/jpeg',
        }),
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('VALIDATION_ERROR');
      expect(body.error.message).toContain('File name is required');
    });
  });

  describe('GET /upload/presigned', () => {
    it('should generate presigned URL with valid parameters', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        httpMethod: 'GET',
        resource: '/upload/presigned',
        queryStringParameters: {
          fileName: 'test.jpg',
          fileSize: '1024',
          contentType: 'image/jpeg',
        },
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(200);
      const body = JSON.parse(result.body);
      expect(body).toHaveProperty('fileId');
      expect(body).toHaveProperty('uploadUrl');
      expect(body).toHaveProperty('expiresAt');
      expect(body).toHaveProperty('s3Key');
    });

    it('should reject request with missing query parameters', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        httpMethod: 'GET',
        resource: '/upload/presigned',
        queryStringParameters: null,
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('MISSING_PARAMS');
    });

    it('should reject request with missing required parameters', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        httpMethod: 'GET',
        resource: '/upload/presigned',
        queryStringParameters: {
          fileName: 'test.jpg',
          // Missing fileSize and contentType
        },
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('MISSING_REQUIRED_PARAMS');
    });
  });

  describe('GET /upload/{fileId}', () => {
    it('should return 400 for missing file ID', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        httpMethod: 'GET',
        resource: '/upload/{fileId}',
        pathParameters: null,
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('MISSING_FILE_ID');
    });
  });

  describe('DELETE /upload/{fileId}', () => {
    it('should return 400 for missing file ID', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        httpMethod: 'DELETE',
        resource: '/upload/{fileId}',
        pathParameters: null,
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(400);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('MISSING_FILE_ID');
    });
  });

  describe('Unknown endpoints', () => {
    it('should return 404 for unknown endpoints', async () => {
      const event: APIGatewayProxyEvent = {
        ...mockEvent,
        httpMethod: 'GET',
        resource: '/unknown',
      } as APIGatewayProxyEvent;

      const result = await handler(event, mockContext as Context);

      expect(result.statusCode).toBe(404);
      const body = JSON.parse(result.body);
      expect(body.error.code).toBe('NOT_FOUND');
    });
  });
});