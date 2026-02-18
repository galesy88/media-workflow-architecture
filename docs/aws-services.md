# AWS Services Configuration

This document describes the AWS services configured in the Media Workflow Architecture.

## Services Overview

### Amazon S3 (Simple Storage Service)
- **Purpose**: Primary storage for media files
- **Configuration**:
  - KMS encryption enabled
  - Versioning enabled
  - Lifecycle policies for automatic tier transitions
  - CORS configuration for web uploads
- **Lifecycle Rules**:
  - Standard → IA: 30 days
  - IA → Glacier: 90 days
  - Glacier → Deep Archive: 365 days

### Amazon DynamoDB
Three tables are configured:

#### 1. FileMetadata Table
- **Purpose**: Store file metadata and classification results
- **Partition Key**: `fileId` (String)
- **GSI**: `UploadDateIndex` (uploadedBy, uploadedAt)
- **Features**: Point-in-time recovery, KMS encryption

#### 2. WorkflowExecutions Table
- **Purpose**: Track workflow execution state
- **Partition Key**: `executionId` (String)
- **GSI**: `FileIdIndex` (fileId, createdAt)
- **Features**: Point-in-time recovery, KMS encryption

#### 3. ProcessingJobs Table
- **Purpose**: Track individual processing jobs
- **Partition Key**: `jobId` (String)
- **GSI**: `FileIdIndex` (fileId, createdAt)
- **Features**: Point-in-time recovery, KMS encryption

### Amazon EventBridge
- **Purpose**: Event-driven architecture backbone
- **Configuration**: Custom event bus for media workflow events
- **Event Types**: File upload, processing, workflow state changes

### Amazon SQS (Simple Queue Service)
- **Purpose**: Reliable message processing
- **Configuration**:
  - Processing queue with 15-minute visibility timeout
  - Dead letter queue for failed messages (3 max receives)
  - KMS encryption enabled
  - Long polling (20 seconds)

### Amazon SNS (Simple Notification Service)
- **Purpose**: System notifications and alerts
- **Configuration**:
  - KMS encryption enabled
  - Topic for workflow notifications

### AWS KMS (Key Management Service)
- **Purpose**: Encryption key management
- **Configuration**:
  - Customer-managed key for all services
  - Key rotation enabled
  - Used by S3, DynamoDB, SQS, and SNS

## Security Features

1. **Encryption at Rest**: All data encrypted using KMS
2. **Encryption in Transit**: TLS for all API communications
3. **IAM Roles**: Least privilege access for all services
4. **Resource Policies**: Fine-grained access control

## Monitoring and Logging

1. **CloudWatch**: Metrics and alarms for all services
2. **X-Ray**: Distributed tracing capability
3. **Audit Logging**: All operations logged for compliance

## Cost Optimization

1. **S3 Lifecycle**: Automatic tier transitions reduce storage costs
2. **DynamoDB**: Pay-per-request billing mode
3. **Lambda**: Serverless compute reduces idle costs
4. **SQS**: Long polling reduces API calls

## Scalability

1. **Auto-scaling**: DynamoDB and Lambda scale automatically
2. **Parallel Processing**: SQS enables concurrent job processing
3. **Event-driven**: Loose coupling allows independent scaling
4. **Regional**: Can be deployed across multiple regions