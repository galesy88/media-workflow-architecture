# Media Workflow Lambda Functions

This directory contains the AWS Lambda functions for the Media Workflow Architecture.

## Functions

### upload.ts
Handles API Gateway requests for file upload operations.

**Endpoints:**
- `POST /upload` - Direct file upload with metadata
- `GET /upload/presigned` - Generate presigned URL for large file uploads
- `GET /upload/{fileId}` - Retrieve file metadata
- `DELETE /upload/{fileId}` - Delete file and metadata

**Environment Variables:**
- `MEDIA_BUCKET_NAME` - S3 bucket for media storage
- `METADATA_TABLE_NAME` - DynamoDB table for file metadata
- `EVENT_BUS_NAME` - EventBridge custom bus name
- `NOTIFICATION_TOPIC_ARN` - SNS topic for notifications
- `KMS_KEY_ID` - KMS key for encryption

### s3-upload-handler.ts
Handles S3 ObjectCreated events to validate and process uploaded files.

**Triggers:**
- S3 ObjectCreated events for objects with `uploads/` prefix

**Processing:**
1. Extracts file ID from S3 metadata or object key
2. Validates file size, content type, and calculates checksum
3. Updates file metadata in DynamoDB
4. Publishes events to EventBridge
5. Sends notifications via SNS

**Environment Variables:**
- `METADATA_TABLE_NAME` - DynamoDB table for file metadata
- `EVENT_BUS_NAME` - EventBridge custom bus name
- `NOTIFICATION_TOPIC_ARN` - SNS topic for notifications
- `KMS_KEY_ID` - KMS key for encryption

## File Validation

Both functions use the shared validation utilities from `../utils/file-validation.ts`:

**Supported File Types:**
- Images: JPEG, PNG, GIF, WebP, TIFF, BMP
- Videos: MP4, AVI, MOV, WMV, WebM
- Documents: PDF, DOC, DOCX, TXT, RTF
- Audio: MP3, WAV, FLAC, AAC, OGG

**Size Limits:**
- Minimum: 1 byte
- Maximum: 100MB

**Validation Rules:**
- File name cannot be empty or exceed 255 characters
- File name cannot contain invalid characters: `<>:"/\|?*` or control characters
- Content type must match supported MIME types
- File size must be within allowed limits

## Error Handling

All functions implement comprehensive error handling:
- Input validation with descriptive error messages
- Graceful handling of AWS service errors
- Event publishing failures don't break main flow
- Structured error responses with error codes and timestamps

## Events Published

### file.uploaded
Published when a file is successfully uploaded and validated.

```json
{
  "fileId": "uuid",
  "fileName": "example.jpg",
  "fileSize": 1024,
  "contentType": "image/jpeg",
  "s3Bucket": "bucket-name",
  "s3Key": "uploads/2024-01-15/uuid/example.jpg",
  "checksum": "sha256-hash",
  "uploadedAt": "2024-01-15T10:30:00Z"
}
```

### file.validation.failed
Published when file validation fails.

```json
{
  "fileId": "uuid",
  "fileName": "example.exe",
  "s3Bucket": "bucket-name",
  "s3Key": "uploads/2024-01-15/uuid/example.exe",
  "errors": ["Unsupported content type: application/x-executable"],
  "failedAt": "2024-01-15T10:30:00Z"
}
```

### error.occurred
Published when processing errors occur.

```json
{
  "fileId": "uuid",
  "errorType": "processing_error",
  "errorMessage": "Failed to calculate checksum",
  "severity": "high",
  "occurredAt": "2024-01-15T10:30:00Z"
}
```

## Testing

Run tests with:
```bash
npm test src/lambda/
```

Tests cover:
- Input validation
- Error handling
- API endpoint routing
- File validation logic
- Event publishing (mocked)

## Deployment

Functions are deployed as part of the CDK stack in `src/infrastructure/media-workflow-stack.ts`.

The deployment includes:
- Lambda function configuration
- IAM permissions
- API Gateway integration
- S3 event triggers
- Environment variable setup