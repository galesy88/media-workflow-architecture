import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SQSEvent, SQSRecord } from 'aws-lambda';
import { ProcessingJobType } from '../types/media';

// Mock AWS SDK clients
vi.mock('@aws-sdk/client-s3');
vi.mock('@aws-sdk/client-dynamodb');
vi.mock('@aws-sdk/client-eventbridge');

// Mock sharp with a factory function that returns a mock function
vi.mock('sharp', () => ({
  default: vi.fn(),
}));

// Mock environment variables
process.env.MEDIA_BUCKET_NAME = 'test-media-bucket';
process.env.PROCESSED_BUCKET_NAME = 'test-processed-bucket';
process.env.METADATA_TABLE_NAME = 'test-metadata-table';
process.env.PROCESSING_TABLE_NAME = 'test-processing-table';
process.env.EVENT_BUS_NAME = 'test-event-bus';
process.env.PROCESSING_QUEUE_URL = 'test-queue-url';
process.env.DLQ_URL = 'test-dlq-url';
process.env.ALERT_TOPIC_ARN = 'test-alert-topic';
process.env.ESCALATION_TOPIC_ARN = 'test-escalation-topic';

describe('Media Processor Lambda', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const createSQSEvent = (processingRequest: any): SQSEvent => ({
    Records: [{
      messageId: 'test-message-id',
      receiptHandle: 'test-receipt-handle',
      body: JSON.stringify(processingRequest),
      attributes: {
        ApproximateReceiveCount: '1',
        SentTimestamp: '1234567890',
        SenderId: 'test-sender',
        ApproximateFirstReceiveTimestamp: '1234567890',
      },
      messageAttributes: {},
      md5OfBody: 'test-md5',
      eventSource: 'aws:sqs',
      eventSourceARN: 'arn:aws:sqs:us-east-1:123456789012:test-queue',
      awsRegion: 'us-east-1',
    }],
  });

  // Helper function to setup AWS mocks
  const setupAWSMocks = async (fileContent = 'image-data', contentType = 'image/jpeg') => {
    const { S3Client, GetObjectCommand, PutObjectCommand } = await import('@aws-sdk/client-s3');
    const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');
    const { EventBridgeClient } = await import('@aws-sdk/client-eventbridge');

    const mockStream = {
      on: vi.fn((event, callback) => {
        if (event === 'data') {
          callback(Buffer.from(fileContent));
        } else if (event === 'end') {
          callback();
        }
      }),
    };

    const mockS3Send = vi.fn().mockImplementation((command) => {
      if (command instanceof GetObjectCommand) {
        return Promise.resolve({
          Body: mockStream,
          ContentLength: Buffer.from(fileContent).length,
          ContentType: contentType,
        });
      } else if (command instanceof PutObjectCommand) {
        return Promise.resolve({});
      }
      return Promise.resolve({});
    });

    const mockDynamoSend = vi.fn().mockResolvedValue({});
    const mockEventBridgeSend = vi.fn().mockResolvedValue({});

    vi.mocked(S3Client).mockImplementation(() => ({ send: mockS3Send } as any));
    vi.mocked(DynamoDBClient).mockImplementation(() => ({ send: mockDynamoSend } as any));
    vi.mocked(EventBridgeClient).mockImplementation(() => ({ send: mockEventBridgeSend } as any));

    return { mockS3Send, mockDynamoSend, mockEventBridgeSend };
  };

  describe('Image Processing', () => {
    it('should process image resize request', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.RESIZE,
        parameters: {
          width: 800,
          height: 600,
          maintainAspectRatio: true,
          quality: 90,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharpInstance = {
        resize: vi.fn().mockReturnThis(),
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('processed-image-data')),
        metadata: vi.fn().mockResolvedValue({
          width: 1920,
          height: 1080,
          format: 'jpeg',
        }),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharpInstance as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      expect(mockSharpInstance.resize).toHaveBeenCalledWith(800, 600, {
        fit: 'inside',
        withoutEnlargement: true,
      });
      expect(mockSharpInstance.jpeg).toHaveBeenCalledWith({ quality: 90 });
    });

    it('should process image crop request', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.CROP,
        parameters: {
          x: 100,
          y: 100,
          width: 400,
          height: 300,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharp = {
        extract: vi.fn().mockReturnThis(),
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('cropped-image-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      expect(mockSharp.extract).toHaveBeenCalledWith({
        left: 100,
        top: 100,
        width: 400,
        height: 300,
      });
    });

    it('should generate image thumbnail', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.THUMBNAIL_GENERATION,
        parameters: {
          size: 150,
          quality: 80,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharp = {
        resize: vi.fn().mockReturnThis(),
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('thumbnail-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      expect(mockSharp.resize).toHaveBeenCalledWith(150, 150, {
        fit: 'inside',
        withoutEnlargement: true,
      });
    });
  });

  describe('Error Handling', () => {
    it('should handle missing required fields', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        // Missing jobType, s3Bucket, s3Key
      };

      const event = createSQSEvent(processingRequest);

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).rejects.toThrow('Missing required fields');
    });

    it('should handle invalid message format', async () => {
      const event: SQSEvent = {
        Records: [{
          messageId: 'test-message-id',
          receiptHandle: 'test-receipt-handle',
          body: 'invalid-json',
          attributes: {
            ApproximateReceiveCount: '1',
            SentTimestamp: '1234567890',
            SenderId: 'test-sender',
            ApproximateFirstReceiveTimestamp: '1234567890',
          },
          messageAttributes: {},
          md5OfBody: 'test-md5',
          eventSource: 'aws:sqs',
          eventSourceARN: 'arn:aws:sqs:us-east-1:123456789012:test-queue',
          awsRegion: 'us-east-1',
        }],
      };

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).rejects.toThrow('Invalid message format');
    });

    it('should handle unsupported job type', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: 'UNSUPPORTED_TYPE',
        parameters: {},
        s3Bucket: 'test-bucket',
        s3Key: 'test-file.txt',
        contentType: 'text/plain',
      };

      const event = createSQSEvent(processingRequest);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).rejects.toThrow('Unsupported job type');
    });
  });

  describe('Video Processing', () => {
    it('should handle video thumbnail generation with placeholder', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.THUMBNAIL_GENERATION,
        parameters: {
          size: 150,
          quality: 80,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-video.mp4',
        contentType: 'video/mp4',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp for placeholder generation
      const mockSharp = {
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('placeholder-thumbnail')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
    });
  });

  describe('Format Conversion', () => {
    it('should convert image format with target format specified', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.FORMAT_CONVERSION,
        parameters: {
          targetFormat: 'png',
          quality: 95,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharp = {
        png: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('converted-image-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      expect(mockSharp.png).toHaveBeenCalledWith({ quality: 95 });
    });

    it('should use default format when no target format specified for images', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.FORMAT_CONVERSION,
        parameters: {
          quality: 80,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharp = {
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('converted-image-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      // Should default to JPEG for images
      expect(mockSharp.jpeg).toHaveBeenCalledWith({ quality: 80 });
    });

    it('should use default format when no target format specified for documents', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.FORMAT_CONVERSION,
        parameters: {},
        s3Bucket: 'test-bucket',
        s3Key: 'test-document.txt',
        contentType: 'text/plain',
      };

      const event = createSQSEvent(processingRequest);

      await setupAWSMocks('document content', 'text/plain');

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
    });

    it('should handle invalid target format gracefully', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.FORMAT_CONVERSION,
        parameters: {
          targetFormat: 'invalid-format',
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue({} as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).rejects.toThrow('Unsupported target format');
    });

    it('should handle format conversion with missing parameters gracefully', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.FORMAT_CONVERSION,
        parameters: {
          // No targetFormat or quality specified
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharp = {
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('converted-image-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      // Should use default quality (90) and default format (jpeg)
      expect(mockSharp.jpeg).toHaveBeenCalledWith({ quality: 90 });
    });

    it('should handle format conversion with invalid quality parameter', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.FORMAT_CONVERSION,
        parameters: {
          targetFormat: 'png',
          quality: 150, // Invalid quality > 100
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharp = {
        png: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('converted-image-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      // Should clamp quality to 100
      expect(mockSharp.png).toHaveBeenCalledWith({ quality: 100 });
    });
  });

  describe('Document Processing', () => {
    it('should extract text from plain text document', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.TEXT_EXTRACTION,
        parameters: {
          outputFormat: 'txt',
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-document.txt',
        contentType: 'text/plain',
      };

      const event = createSQSEvent(processingRequest);

      await setupAWSMocks('This is test document content.', 'text/plain');

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
    });
  });

  describe('Parameter Validation', () => {
    it('should validate and fix resize parameters with missing dimensions', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.RESIZE,
        parameters: {
          // Missing width and height
          maintainAspectRatio: true,
          quality: 90,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharpInstance = {
        resize: vi.fn().mockReturnThis(),
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('processed-image-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharpInstance as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      // Should use default dimensions (800x600)
      expect(mockSharpInstance.resize).toHaveBeenCalledWith(800, 600, {
        fit: 'inside',
        withoutEnlargement: true,
      });
    });

    it('should validate crop parameters and provide defaults for missing values', async () => {
      const processingRequest = {
        fileId: 'test-file-id',
        jobType: ProcessingJobType.CROP,
        parameters: {
          // Missing required crop parameters - should use defaults
          quality: 90,
        },
        s3Bucket: 'test-bucket',
        s3Key: 'test-image.jpg',
        contentType: 'image/jpeg',
      };

      const event = createSQSEvent(processingRequest);

      // Mock Sharp
      const mockSharp = {
        extract: vi.fn().mockReturnThis(),
        jpeg: vi.fn().mockReturnThis(),
        toBuffer: vi.fn().mockResolvedValue(Buffer.from('cropped-image-data')),
      };

      const { default: sharp } = await import('sharp');
      vi.mocked(sharp).mockReturnValue(mockSharp as any);

      await setupAWSMocks();

      const { handler } = await import('./media-processor');
      
      await expect(handler(event)).resolves.toBeUndefined();
      
      // Should use default crop parameters (x=0, y=0, width=100, height=100)
      expect(mockSharp.extract).toHaveBeenCalledWith({
        left: 0,
        top: 0,
        width: 100,
        height: 100,
      });
    });
  });
});