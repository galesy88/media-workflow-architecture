# Design Document: Media Workflow Architecture

## 1. System Overview

### 1.1 Architecture Vision

The Media Workflow Architecture is a serverless, event-driven system built on AWS that provides comprehensive media file lifecycle management. The system follows a microservices architecture pattern with loose coupling through EventBridge, enabling scalable and resilient media processing workflows.

### 1.2 Core Design Principles

- **Event-Driven Architecture**: All components communicate through events, enabling loose coupling and scalability
- **Serverless-First**: Lambda functions provide compute with automatic scaling and cost optimization
- **Infrastructure as Code**: Complete system defined using AWS CDK with TypeScript
- **Security by Design**: Encryption at rest and in transit, least privilege IAM, comprehensive audit logging
- **Observability**: Comprehensive monitoring, logging, and distributed tracing with X-Ray
- **Resilience**: Circuit breakers, retry logic, dead letter queues, and graceful degradation

### 1.3 System Boundaries

**In Scope:**
- File upload and validation
- Media classification using AI services
- Media processing operations (resize, crop, convert, etc.)
- Lifecycle management and archival
- Workflow orchestration
- Monitoring and alerting

**Out of Scope:**
- User authentication and authorization (delegated to external systems)
- Content delivery network (CDN) management
- Real-time streaming capabilities
- Advanced video editing features

## 2. System Architecture

### 2.1 High-Level Architecture

```
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   API Gateway   │────│   Upload Lambda  │────│   S3 Bucket     │
└─────────────────┘    └──────────────────┘    └─────────────────┘
         │                       │                       │
         │                       ▼                       │
         │              ┌──────────────────┐             │
         │              │   EventBridge    │◄────────────┘
         │              └──────────────────┘
         │                       │
         ▼                       ▼
┌─────────────────┐    ┌──────────────────┐
│   DynamoDB      │    │   SQS Queues     │
│   Metadata      │    │   - Classification│
└─────────────────┘    │   - Processing   │
                       │   - Archive      │
                       └──────────────────┘
                                │
                                ▼
                       ┌──────────────────┐
                       │   Lambda         │
                       │   Functions      │
                       │   - Classification│
                       │   - Processing   │
                       │   - Lifecycle    │
                       │   - Archive      │
                       │   - Deletion     │
                       └──────────────────┘
                                │
                                ▼
                       ┌──────────────────┐
                       │   Step Functions │
                       │   Workflows      │
                       └──────────────────┘
```

### 2.2 Component Architecture

#### 2.2.1 API Layer
- **API Gateway**: RESTful endpoints for file upload and management
- **Authentication**: API key-based authentication with usage plans
- **Rate Limiting**: Configurable throttling and quota management

#### 2.2.2 Storage Layer
- **Primary Storage**: S3 bucket with versioning and lifecycle policies
- **Quarantine Storage**: Separate S3 bucket for deleted files
- **Metadata Storage**: DynamoDB tables for file metadata and workflow state
- **Encryption**: KMS customer-managed keys for all data at rest

#### 2.2.3 Processing Layer
- **Lambda Functions**: Serverless compute for all processing operations
- **Step Functions**: Workflow orchestration for complex processing pipelines
- **AI Services**: Rekognition and Textract for content analysis

#### 2.2.4 Event Layer
- **EventBridge**: Central event bus for system-wide event routing
- **SQS Queues**: Reliable message processing with dead letter queues
- **SNS Topics**: Notification delivery for different event types

#### 2.2.5 Monitoring Layer
- **CloudWatch**: Metrics, logs, and alarms
- **X-Ray**: Distributed tracing across all components
- **Custom Dashboards**: Operational visibility and business metrics

## 3. Component Design

### 3.1 File Upload & Validation Component

#### 3.1.1 Upload Lambda Function
**Purpose**: Handle direct file uploads and generate presigned URLs for large files

**API Endpoints**:
- `POST /upload` - Direct file upload (files < 10MB)
- `GET /upload/presigned` - Generate presigned URL for large files
- `GET /upload/{fileId}` - Retrieve file metadata
- `DELETE /upload/{fileId}` - Delete file

**Input Validation**:
```typescript
interface UploadRequest {
  fileName: string;        // Required, validated against allowed patterns
  fileSize: number;        // Required, max 50MB
  contentType: string;     // Required, validated against allowed MIME types
  metadata?: Record<string, string>; // Optional custom metadata
}
```

**Processing Flow**:
1. Validate request parameters and file constraints
2. Generate unique fileId using UUID v4
3. Extract EXIF metadata if image file
4. Calculate file checksum for integrity verification
5. Store initial metadata in DynamoDB
6. Upload file to S3 or generate presigned URL
7. Publish file upload event to EventBridge

**Error Handling**:
- File size validation (max 50MB)
- MIME type validation against allowlist
- Filename sanitization and validation
- Duplicate file detection based on checksum
- S3 upload failure handling with retry logic

#### 3.1.2 S3 Upload Handler
**Purpose**: Process S3 object creation events and update metadata

**Trigger**: S3 ObjectCreated events on uploads/ prefix

**Processing Flow**:
1. Extract file information from S3 event
2. Retrieve and validate file metadata from S3
3. Update DynamoDB with final file information
4. Publish file uploaded event to EventBridge

### 3.2 Media Classification Component

#### 3.2.1 Classification Lambda Function
**Purpose**: Analyze uploaded media using AWS AI services

**Trigger**: SQS messages from classification queue (EventBridge → SQS)

**AI Service Integration**:
- **Images**: AWS Rekognition for label detection, face detection, text extraction
- **Documents**: AWS Textract for text extraction, table detection, form analysis
- **Videos**: Metadata extraction and thumbnail generation
- **Audio**: Basic metadata extraction

**Processing Flow**:
1. Retrieve file from S3 using fileId
2. Determine media type and select appropriate AI service
3. Call AI service APIs with appropriate parameters
4. Process and normalize AI service responses
5. Store classification results in DynamoDB
6. Publish classification complete event to EventBridge

**Classification Output**:
```typescript
interface ClassificationResult {
  confidence: number;           // Overall confidence score (0-1)
  tags: string[];              // Detected labels/tags
  technicalMetadata: {         // Technical file properties
    dimensions?: { width: number; height: number };
    duration?: number;
    format: string;
    colorSpace?: string;
  };
  contentMetadata?: {          // Content-specific metadata
    faces?: FaceDetection[];
    text?: TextDetection[];
    objects?: ObjectDetection[];
  };
}
```

### 3.3 Media Processing Component

#### 3.3.1 Processing Lambda Function
**Purpose**: Execute media processing operations based on requests

**Trigger**: SQS messages from processing queue

**Supported Operations**:

**Image Operations**:
- Resize: Width/height with aspect ratio preservation
- Crop: Rectangular region extraction
- Format conversion: JPEG, PNG, WebP, TIFF
- Quality adjustment: Compression settings
- Thumbnail generation: Multiple sizes

**Video Operations**:
- Thumbnail extraction: Frame capture at specified time
- Trim: Start/end time-based clipping
- Metadata extraction: Duration, resolution, codec information

**Document Operations**:
- Text extraction: OCR using Textract
- Format conversion: PDF to image, text extraction
- Page splitting: Multi-page document handling

**Processing Parameters**:
```typescript
interface ProcessingRequest {
  fileId: string;
  operation: 'resize' | 'crop' | 'convert' | 'thumbnail' | 'trim' | 'extract';
  parameters: {
    // Resize parameters
    width?: number;
    height?: number;
    maintainAspectRatio?: boolean;
    
    // Crop parameters
    x?: number;
    y?: number;
    cropWidth?: number;
    cropHeight?: number;
    
    // Format conversion
    targetFormat?: string;
    quality?: number;
    
    // Video parameters
    startTime?: number;
    endTime?: number;
    timeOffset?: number;
  };
}
```

**Processing Flow**:
1. Retrieve processing request from SQS message
2. Download source file from S3
3. Execute processing operation using Sharp (images) or FFmpeg (videos)
4. Upload processed file(s) to S3
5. Update metadata with processing results
6. Publish processing complete event

**Error Handling**:
- Invalid parameter validation
- Processing timeout handling (15-minute Lambda limit)
- Memory optimization for large files
- Temporary file cleanup
- Processing failure retry logic
### 3.4 Workflow Orchestration Component

#### 3.4.1 Step Functions State Machines
**Purpose**: Orchestrate complex media processing workflows

**Workflow Types**:
1. **Image Processing Workflow**: Classification → Processing → Notification
2. **Video Processing Workflow**: Classification → Parallel(Thumbnail + Metadata) → Processing → Notification
3. **Document Processing Workflow**: Parallel(Classification + Text Extraction) → Processing → Notification
4. **Generic Processing Workflow**: Basic classification → Notification

**State Machine Design Pattern**:
```typescript
interface WorkflowInput {
  fileId: string;
  fileName: string;
  mediaType: string;
  bucketName: string;
  objectKey: string;
  metadata?: Record<string, any>;
  processingRequests?: ProcessingRequest[];
}
```

**Common Workflow Steps**:
1. **Start Workflow**: Record execution in DynamoDB
2. **Classification**: Invoke classification Lambda
3. **Update Metadata**: Store classification results
4. **Conditional Processing**: Check if processing required
5. **Parallel Processing**: Execute multiple operations concurrently
6. **Complete Workflow**: Update status and send notifications
7. **Error Handling**: Handle failures and send error notifications

**Error Handling Strategy**:
- Automatic retry with exponential backoff
- Dead letter queue for failed executions
- Partial failure handling in parallel branches
- Workflow state persistence for debugging
- Error notification routing

#### 3.4.2 Workflow Execution Tracking
**Purpose**: Track workflow execution state and provide visibility

**DynamoDB Schema**:
```typescript
interface WorkflowExecution {
  executionId: string;        // Partition key (Step Functions execution name)
  fileId: string;            // GSI partition key
  workflowType: string;      // image-processing, video-processing, etc.
  status: 'running' | 'completed' | 'failed';
  createdAt: string;         // ISO timestamp
  completedAt?: string;      // ISO timestamp
  input: WorkflowInput;      // Original input
  output?: any;              // Final output
  error?: string;            // Error details if failed
}
```

### 3.5 Lifecycle Management Component

#### 3.5.1 Lifecycle Manager Lambda
**Purpose**: Manage file lifecycle transitions and archival policies

**Trigger**: 
- Scheduled CloudWatch Events (daily)
- SQS messages for manual archive requests

**Lifecycle Policies**:
```typescript
interface LifecyclePolicy {
  mediaType: 'image' | 'video' | 'document' | 'default';
  rules: {
    transitionToIA: number;      // Days to Infrequent Access
    transitionToGlacier: number; // Days to Glacier
    transitionToDeepArchive: number; // Days to Deep Archive
    expiration?: number;         // Days to deletion (optional)
  };
}

// Default policies
const DEFAULT_POLICIES: LifecyclePolicy[] = [
  {
    mediaType: 'default',
    rules: {
      transitionToIA: 30,
      transitionToGlacier: 90,
      transitionToDeepArchive: 365
    }
  },
  {
    mediaType: 'video',
    rules: {
      transitionToIA: 7,        // Faster transition for large files
      transitionToGlacier: 30,
      transitionToDeepArchive: 90
    }
  },
  {
    mediaType: 'document',
    rules: {
      transitionToIA: 60,       // Slower transition for frequently accessed
      transitionToGlacier: 180,
      transitionToDeepArchive: 730
    }
  }
];
```

**Processing Flow**:
1. Query DynamoDB for files eligible for transition
2. Apply media-type specific lifecycle policies
3. Update S3 object tags for lifecycle management
4. Update file metadata with new storage class
5. Publish lifecycle transition events

#### 3.5.2 Archive Handler Lambda
**Purpose**: Handle archive and retrieval operations

**Trigger**: SQS messages from archive operations queue

**Archive Operations**:
- **Archive Request**: Move file to Glacier or Deep Archive
- **Retrieval Request**: Initiate restore from archive storage
- **Retrieval Completion**: Handle restored file availability

**Retrieval Tiers**:
```typescript
enum RetrievalTier {
  EXPEDITED = 'Expedited',  // 1-5 minutes, higher cost
  STANDARD = 'Standard',    // 3-5 hours, standard cost
  BULK = 'Bulk'            // 5-12 hours, lower cost
}
```

**Processing Flow**:
1. Parse archive/retrieval request from SQS
2. Validate request parameters and file status
3. Execute S3 archive or restore operation
4. Update file metadata with operation status
5. Send notifications on completion
6. Handle retrieval expiration (restored files available for 1-365 days)

### 3.6 Deletion & Compliance Component

#### 3.6.1 Deletion Handler Lambda
**Purpose**: Handle file deletion with quarantine and legal hold support

**Trigger**: SQS messages from deletion operations queue

**Deletion Types**:
- **Quarantine Deletion**: Move to quarantine bucket (30-day retention)
- **Immediate Deletion**: Permanent deletion with authorization
- **Legal Hold**: Prevent deletion until hold is removed
- **Restoration**: Restore quarantined files

**Quarantine Process**:
```typescript
interface DeletionRequest {
  fileId: string;
  requestedBy: string;
  reason: string;
  deletionType: 'quarantine' | 'immediate';
  legalHold?: {
    holdId: string;
    expirationDate?: string;
    reason: string;
  };
}
```

**Processing Flow**:
1. Validate deletion request and authorization
2. Check for legal holds or retention policies
3. Move file to quarantine bucket or delete immediately
4. Update metadata with deletion status
5. Schedule permanent deletion after quarantine period
6. Send deletion confirmation notifications

**Compliance Features**:
- Audit logging for all deletion operations
- Legal hold management with expiration dates
- Retention policy enforcement
- Restoration capabilities within quarantine period
- Compliance reporting and metrics
## 4. Data Models

### 4.1 DynamoDB Schema Design

#### 4.1.1 File Metadata Table
**Table Name**: `MediaWorkflow-FileMetadata`

**Primary Key**: `fileId` (String)

**Attributes**:
```typescript
interface FileMetadata {
  fileId: string;              // Partition key
  originalName: string;        // Original filename
  size: number;               // File size in bytes
  mimeType: string;           // MIME type
  mediaType: 'image' | 'video' | 'document' | 'audio' | 'unknown';
  format: string;             // File format (jpeg, mp4, pdf, etc.)
  uploadedAt: string;         // ISO timestamp
  uploadedBy: string;         // User identifier
  checksum: string;           // SHA-256 checksum
  s3Key: string;              // S3 object key
  s3Bucket: string;           // S3 bucket name
  storageClass: string;       // Current S3 storage class
  status: 'uploaded' | 'classified' | 'processed' | 'archived' | 'deleted';
  
  // Classification results
  classification?: {
    confidence: number;
    tags: string[];
    technicalMetadata: Record<string, any>;
    contentMetadata?: Record<string, any>;
  };
  
  // Processing history
  processingHistory?: ProcessingRecord[];
  
  // Lifecycle information
  lastAccessedAt?: string;
  archivedAt?: string;
  deletedAt?: string;
  quarantineUntil?: string;
  legalHold?: boolean;
  
  // Versioning
  version: number;
  versions?: FileVersion[];
}

interface ProcessingRecord {
  jobId: string;
  operation: string;
  parameters: Record<string, any>;
  status: 'pending' | 'completed' | 'failed';
  createdAt: string;
  completedAt?: string;
  outputFiles?: string[];      // S3 keys of generated files
  error?: string;
}

interface FileVersion {
  versionId: string;
  s3Key: string;
  createdAt: string;
  reason: string;              // 'processing', 'manual', etc.
}
```

**Global Secondary Indexes**:
1. **UploadDateIndex**: `uploadedBy` (PK) + `uploadedAt` (SK)
2. **StatusIndex**: `status` (PK) + `uploadedAt` (SK)
3. **MediaTypeIndex**: `mediaType` (PK) + `uploadedAt` (SK)
4. **StorageClassIndex**: `storageClass` (PK) + `lastAccessedAt` (SK)

#### 4.1.2 Workflow Executions Table
**Table Name**: `MediaWorkflow-WorkflowExecutions`

**Primary Key**: `executionId` (String)

```typescript
interface WorkflowExecution {
  executionId: string;         // Partition key (Step Functions execution name)
  fileId: string;             // File being processed
  workflowType: string;       // Workflow type identifier
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  createdAt: string;          // ISO timestamp
  startedAt?: string;         // When execution actually started
  completedAt?: string;       // When execution completed
  
  // Input and output
  input: WorkflowInput;       // Original workflow input
  output?: any;               // Final workflow output
  
  // Step tracking
  currentStep?: string;       // Current step name
  completedSteps: string[];   // List of completed step names
  
  // Error information
  error?: {
    stepName: string;
    errorCode: string;
    errorMessage: string;
    retryCount: number;
  };
  
  // Metrics
  duration?: number;          // Execution duration in milliseconds
  stepCount: number;          // Total number of steps
}
```

**Global Secondary Indexes**:
1. **FileIdIndex**: `fileId` (PK) + `createdAt` (SK)
2. **StatusIndex**: `status` (PK) + `createdAt` (SK)

#### 4.1.3 Processing Jobs Table
**Table Name**: `MediaWorkflow-ProcessingJobs`

**Primary Key**: `jobId` (String)

```typescript
interface ProcessingJob {
  jobId: string;              // Partition key
  fileId: string;             // File being processed
  executionId?: string;       // Associated workflow execution
  jobType: 'resize' | 'crop' | 'convert' | 'thumbnail' | 'trim' | 'extract';
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';
  
  // Timing
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  
  // Processing details
  parameters: Record<string, any>;
  inputLocation: string;      // S3 location of input file
  outputLocations?: string[]; // S3 locations of output files
  
  // Results and metrics
  result?: {
    outputFiles: OutputFile[];
    processingTime: number;
    metadata?: Record<string, any>;
  };
  
  // Error handling
  error?: {
    errorCode: string;
    errorMessage: string;
    retryCount: number;
    maxRetries: number;
  };
}

interface OutputFile {
  s3Key: string;
  s3Bucket: string;
  size: number;
  format: string;
  metadata?: Record<string, any>;
}
```

**Global Secondary Indexes**:
1. **FileIdIndex**: `fileId` (PK) + `createdAt` (SK)
2. **StatusIndex**: `status` (PK) + `createdAt` (SK)

### 4.2 Event Schemas

#### 4.2.1 File Upload Event
```typescript
interface FileUploadEvent {
  eventType: 'file.uploaded';
  fileId: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  bucketName: string;
  objectKey: string;
  uploadedBy: string;
  timestamp: string;
  source: string;
  correlationId?: string;
  metadata?: Record<string, string>;
}
```

#### 4.2.2 Classification Complete Event
```typescript
interface FileClassificationEvent {
  eventType: 'file.classified';
  fileId: string;
  fileName: string;
  mediaType: 'image' | 'video' | 'document' | 'audio';
  classification: {
    confidence: number;
    tags: string[];
    technicalMetadata: Record<string, any>;
    contentMetadata?: Record<string, any>;
  };
  timestamp: string;
  source: string;
  correlationId?: string;
}
```

#### 4.2.3 Processing Complete Event
```typescript
interface FileProcessingEvent {
  eventType: 'file.processed';
  fileId: string;
  fileName: string;
  processingType: 'resize' | 'crop' | 'convert' | 'trim' | 'thumbnail' | 'extract';
  inputLocation: string;
  outputLocation: string;
  processingTime: number;
  operations: Array<{
    type: string;
    parameters: Record<string, any>;
  }>;
  timestamp: string;
  source: string;
  correlationId?: string;
}
```

#### 4.2.4 Workflow Events
```typescript
interface WorkflowEvent {
  eventType: 'workflow.started' | 'workflow.completed' | 'workflow.failed';
  fileId: string;
  workflowId: string;
  workflowType: string;
  stepName?: string;
  stepStatus?: 'pending' | 'running' | 'succeeded' | 'failed';
  retryCount?: number;
  timestamp: string;
  source: string;
  correlationId?: string;
  errorDetails?: {
    errorCode: string;
    errorMessage: string;
    stackTrace?: string;
  };
}
```

#### 4.2.5 Archive Events
```typescript
interface FileArchiveEvent {
  eventType: 'file.archive';
  fileId: string;
  fileName: string;
  fromStorageClass: string;
  toStorageClass: string;
  reason: 'age-based' | 'manual' | 'policy-based';
  scheduledDate?: string;
  timestamp: string;
  source: string;
  correlationId?: string;
}
```
## 5. API Contracts

### 5.1 Upload API

#### 5.1.1 Direct File Upload
**Endpoint**: `POST /upload`
**Authentication**: API Key required

**Request**:
```typescript
// Headers
Content-Type: multipart/form-data
X-API-Key: <api-key>

// Form Data
file: <binary-file-data>
metadata: <optional-json-string>
```

**Response**:
```typescript
// Success (201 Created)
{
  "fileId": "uuid-v4",
  "fileName": "example.jpg",
  "fileSize": 1024000,
  "contentType": "image/jpeg",
  "uploadUrl": "https://s3.amazonaws.com/bucket/key",
  "status": "uploaded",
  "uploadedAt": "2024-01-15T10:30:00Z"
}

// Error (400 Bad Request)
{
  "error": "INVALID_FILE_TYPE",
  "message": "File type not supported",
  "supportedTypes": ["image/jpeg", "image/png", "video/mp4"]
}
```

#### 5.1.2 Presigned URL Generation
**Endpoint**: `GET /upload/presigned`
**Authentication**: API Key required

**Request**:
```typescript
// Query Parameters
fileName: string;        // Required
fileSize: number;        // Required
contentType: string;     // Required
expiresIn?: number;      // Optional, default 3600 seconds
```

**Response**:
```typescript
// Success (200 OK)
{
  "fileId": "uuid-v4",
  "uploadUrl": "https://s3.amazonaws.com/bucket/key?X-Amz-Signature=...",
  "expiresAt": "2024-01-15T11:30:00Z",
  "fields": {
    "key": "uploads/uuid-v4/example.jpg",
    "Content-Type": "image/jpeg",
    "x-amz-meta-file-id": "uuid-v4"
  }
}
```

#### 5.1.3 File Metadata Retrieval
**Endpoint**: `GET /upload/{fileId}`
**Authentication**: API Key required

**Response**:
```typescript
// Success (200 OK)
{
  "fileId": "uuid-v4",
  "originalName": "example.jpg",
  "size": 1024000,
  "mimeType": "image/jpeg",
  "mediaType": "image",
  "status": "processed",
  "uploadedAt": "2024-01-15T10:30:00Z",
  "uploadedBy": "user-123",
  "storageClass": "STANDARD",
  "classification": {
    "confidence": 0.95,
    "tags": ["landscape", "mountain", "sky"],
    "technicalMetadata": {
      "width": 1920,
      "height": 1080,
      "colorSpace": "sRGB"
    }
  },
  "processingHistory": [
    {
      "jobId": "job-uuid",
      "operation": "resize",
      "status": "completed",
      "createdAt": "2024-01-15T10:35:00Z",
      "outputFiles": ["processed/uuid-v4/thumbnail.jpg"]
    }
  ]
}

// Error (404 Not Found)
{
  "error": "FILE_NOT_FOUND",
  "message": "File with ID uuid-v4 not found"
}
```

#### 5.1.4 File Deletion
**Endpoint**: `DELETE /upload/{fileId}`
**Authentication**: API Key required

**Request Body** (Optional):
```typescript
{
  "reason": "user_request",
  "deletionType": "quarantine" | "immediate",
  "legalHold": {
    "holdId": "hold-123",
    "reason": "litigation_hold",
    "expirationDate": "2024-12-31T23:59:59Z"
  }
}
```

**Response**:
```typescript
// Success (200 OK)
{
  "fileId": "uuid-v4",
  "status": "quarantined",
  "deletedAt": "2024-01-15T10:45:00Z",
  "quarantineUntil": "2024-02-14T10:45:00Z",
  "message": "File moved to quarantine. Can be restored until quarantine expiration."
}
```

### 5.2 Processing API (Internal)

#### 5.2.1 Processing Request
**Used by**: Step Functions workflows

```typescript
interface ProcessingRequest {
  fileId: string;
  bucketName: string;
  objectKey: string;
  operation: 'resize' | 'crop' | 'convert' | 'thumbnail' | 'trim' | 'extract';
  parameters: {
    // Image resize parameters
    width?: number;
    height?: number;
    maintainAspectRatio?: boolean;
    
    // Image crop parameters
    x?: number;
    y?: number;
    cropWidth?: number;
    cropHeight?: number;
    
    // Format conversion parameters
    targetFormat?: string;
    quality?: number;
    
    // Video parameters
    startTime?: number;
    endTime?: number;
    timeOffset?: number;
    
    // Thumbnail parameters
    sizes?: Array<{ width: number; height: number; suffix: string }>;
  };
}
```

#### 5.2.2 Processing Response
```typescript
interface ProcessingResponse {
  jobId: string;
  fileId: string;
  status: 'completed' | 'failed';
  processingTime: number;
  outputFiles: Array<{
    s3Key: string;
    s3Bucket: string;
    size: number;
    format: string;
    metadata?: Record<string, any>;
  }>;
  error?: {
    errorCode: string;
    errorMessage: string;
  };
}
```

### 5.3 Archive API (Internal)

#### 5.3.1 Archive Request
```typescript
interface ArchiveRequest {
  fileId: string;
  targetTier: 'GLACIER' | 'DEEP_ARCHIVE';
  reason: 'age-based' | 'manual' | 'policy-based';
  requestedBy: string;
}
```

#### 5.3.2 Retrieval Request
```typescript
interface RetrievalRequest {
  fileId: string;
  retrievalTier: 'Expedited' | 'Standard' | 'Bulk';
  requestedBy: string;
  reason: string;
}
```

#### 5.3.3 Retrieval Response
```typescript
interface RetrievalResponse {
  requestId: string;
  fileId: string;
  status: 'pending' | 'in_progress' | 'available' | 'failed';
  estimatedCompletionTime?: string;
  availableUntil?: string;
  downloadUrl?: string;
}
```

## 6. Error Handling & Resilience Patterns

### 6.1 Circuit Breaker Pattern

#### 6.1.1 Implementation
```typescript
interface CircuitBreakerConfig {
  failureThreshold: number;    // Number of failures before opening
  recoveryTimeout: number;     // Time before attempting recovery
  monitoringWindow: number;    // Time window for failure counting
}

class CircuitBreaker {
  private state: 'CLOSED' | 'OPEN' | 'HALF_OPEN' = 'CLOSED';
  private failureCount = 0;
  private lastFailureTime?: Date;
  
  async execute<T>(operation: () => Promise<T>): Promise<T> {
    if (this.state === 'OPEN') {
      if (this.shouldAttemptRecovery()) {
        this.state = 'HALF_OPEN';
      } else {
        throw new Error('Circuit breaker is OPEN');
      }
    }
    
    try {
      const result = await operation();
      this.onSuccess();
      return result;
    } catch (error) {
      this.onFailure();
      throw error;
    }
  }
}
```

#### 6.1.2 Service-Specific Circuit Breakers
- **S3 Operations**: 5 failures in 60 seconds → 30-second recovery timeout
- **DynamoDB Operations**: 3 failures in 30 seconds → 15-second recovery timeout
- **AI Services**: 10 failures in 300 seconds → 60-second recovery timeout
- **EventBridge**: 5 failures in 60 seconds → 30-second recovery timeout

### 6.2 Retry Logic with Exponential Backoff

#### 6.2.1 Retry Configuration
```typescript
interface RetryConfig {
  maxAttempts: number;
  initialDelayMs: number;
  maxDelayMs: number;
  backoffMultiplier: number;
  retryableErrors: string[];
}

const DEFAULT_RETRY_CONFIG: RetryConfig = {
  maxAttempts: 3,
  initialDelayMs: 1000,
  maxDelayMs: 30000,
  backoffMultiplier: 2,
  retryableErrors: [
    'ThrottlingException',
    'ServiceUnavailable',
    'InternalServerError',
    'NetworkError'
  ]
};
```

#### 6.2.2 Service-Specific Retry Policies
- **DynamoDB**: Exponential backoff for throttling, max 5 attempts
- **S3**: Linear backoff for 5xx errors, max 3 attempts
- **Lambda Invocation**: Exponential backoff, max 3 attempts
- **AI Services**: Exponential backoff with jitter, max 5 attempts

### 6.3 Dead Letter Queue Handling

#### 6.3.1 DLQ Configuration
```typescript
interface DLQConfig {
  maxReceiveCount: number;     // Messages to DLQ after N failures
  retentionPeriod: number;     // Days to retain DLQ messages
  alarmThreshold: number;      // Messages in DLQ before alarm
}

const DLQ_CONFIGS = {
  processing: { maxReceiveCount: 3, retentionPeriod: 14, alarmThreshold: 5 },
  classification: { maxReceiveCount: 3, retentionPeriod: 14, alarmThreshold: 3 },
  archive: { maxReceiveCount: 3, retentionPeriod: 14, alarmThreshold: 10 }
};
```

#### 6.3.2 DLQ Processing
- **Monitoring**: CloudWatch alarms on DLQ message count
- **Investigation**: Automated error categorization and reporting
- **Reprocessing**: Manual or automated message reprocessing
- **Escalation**: Critical error notifications to operations team

### 6.4 Graceful Degradation

#### 6.4.1 Service Degradation Strategies
- **AI Services Unavailable**: Skip classification, mark as "pending_classification"
- **Processing Service Down**: Queue requests for later processing
- **Storage Service Issues**: Use alternative storage or cache
- **Notification Service Down**: Store notifications for later delivery

#### 6.4.2 Fallback Mechanisms
```typescript
interface FallbackStrategy {
  primaryService: string;
  fallbackService?: string;
  degradedMode: boolean;
  userNotification: boolean;
}

const FALLBACK_STRATEGIES = {
  classification: {
    primaryService: 'rekognition',
    fallbackService: 'basic-metadata',
    degradedMode: true,
    userNotification: false
  },
  processing: {
    primaryService: 'lambda-processing',
    fallbackService: 'queue-for-later',
    degradedMode: true,
    userNotification: true
  }
};
```
## 7. Security Design

### 7.1 Encryption Strategy

#### 7.1.1 Encryption at Rest
- **S3 Buckets**: KMS customer-managed keys with automatic key rotation
- **DynamoDB Tables**: Customer-managed KMS encryption
- **SQS Queues**: KMS encryption with customer-managed keys
- **SNS Topics**: KMS encryption for message payload
- **Lambda Environment Variables**: KMS encryption for sensitive data

#### 7.1.2 Encryption in Transit
- **API Gateway**: TLS 1.2+ for all client connections
- **Inter-Service Communication**: AWS service-to-service encryption
- **Lambda to AWS Services**: AWS SDK with TLS encryption
- **EventBridge**: Encrypted event payload transmission

#### 7.1.3 Key Management
```typescript
interface KMSKeyConfig {
  keyId: string;
  description: string;
  keyRotation: boolean;
  keyPolicy: {
    principals: string[];
    actions: string[];
    conditions?: Record<string, any>;
  };
}

const ENCRYPTION_KEYS = {
  mediaWorkflow: {
    keyId: 'alias/media-workflow-key',
    description: 'Media Workflow primary encryption key',
    keyRotation: true,
    keyPolicy: {
      principals: ['lambda-execution-role', 'step-functions-role'],
      actions: ['kms:Encrypt', 'kms:Decrypt', 'kms:GenerateDataKey'],
      conditions: {
        StringEquals: {
          'kms:ViaService': ['s3.region.amazonaws.com', 'dynamodb.region.amazonaws.com']
        }
      }
    }
  }
};
```

### 7.2 IAM Security Model

#### 7.2.1 Principle of Least Privilege
Each component has minimal required permissions:

**Upload Lambda Role**:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:PutObject",
        "s3:PutObjectTagging"
      ],
      "Resource": "arn:aws:s3:::media-workflow-bucket/uploads/*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:PutItem",
        "dynamodb:UpdateItem"
      ],
      "Resource": "arn:aws:dynamodb:region:account:table/MediaWorkflow-FileMetadata"
    },
    {
      "Effect": "Allow",
      "Action": "events:PutEvents",
      "Resource": "arn:aws:events:region:account:event-bus/MediaWorkflowEventBus"
    }
  ]
}
```

**Processing Lambda Role**:
```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "s3:GetObject",
        "s3:PutObject"
      ],
      "Resource": [
        "arn:aws:s3:::media-workflow-bucket/uploads/*",
        "arn:aws:s3:::media-workflow-bucket/processed/*"
      ]
    },
    {
      "Effect": "Allow",
      "Action": [
        "dynamodb:GetItem",
        "dynamodb:UpdateItem",
        "dynamodb:PutItem"
      ],
      "Resource": [
        "arn:aws:dynamodb:region:account:table/MediaWorkflow-FileMetadata",
        "arn:aws:dynamodb:region:account:table/MediaWorkflow-ProcessingJobs"
      ]
    }
  ]
}
```

#### 7.2.2 Cross-Service Access Control
- **EventBridge to SQS**: Service-linked roles with resource-based policies
- **Step Functions to Lambda**: Execution roles with invoke permissions
- **Lambda to AI Services**: Scoped permissions for specific operations

### 7.3 API Security

#### 7.3.1 Authentication & Authorization
```typescript
interface APIKeyConfig {
  keyName: string;
  description: string;
  usagePlan: {
    throttle: {
      rateLimit: number;      // Requests per second
      burstLimit: number;     // Burst capacity
    };
    quota: {
      limit: number;          // Requests per period
      period: 'DAY' | 'WEEK' | 'MONTH';
    };
  };
}

const API_KEY_CONFIG: APIKeyConfig = {
  keyName: 'MediaWorkflow-UploadKey',
  description: 'API key for media upload endpoints',
  usagePlan: {
    throttle: {
      rateLimit: 100,
      burstLimit: 200
    },
    quota: {
      limit: 10000,
      period: 'DAY'
    }
  }
};
```

#### 7.3.2 Input Validation & Sanitization
```typescript
interface ValidationRules {
  fileName: {
    maxLength: number;
    allowedCharacters: RegExp;
    blockedExtensions: string[];
  };
  fileSize: {
    maxSize: number;        // Bytes
    minSize: number;        // Bytes
  };
  contentType: {
    allowedTypes: string[];
    strictValidation: boolean;
  };
}

const VALIDATION_RULES: ValidationRules = {
  fileName: {
    maxLength: 255,
    allowedCharacters: /^[a-zA-Z0-9._-]+$/,
    blockedExtensions: ['.exe', '.bat', '.cmd', '.scr']
  },
  fileSize: {
    maxSize: 50 * 1024 * 1024,  // 50MB
    minSize: 1                   // 1 byte
  },
  contentType: {
    allowedTypes: [
      'image/jpeg', 'image/png', 'image/gif', 'image/webp',
      'video/mp4', 'video/avi', 'video/mov',
      'application/pdf', 'text/plain'
    ],
    strictValidation: true
  }
};
```

### 7.4 Audit Logging

#### 7.4.1 Audit Event Schema
```typescript
interface AuditEvent {
  eventId: string;
  timestamp: string;
  eventType: 'file.uploaded' | 'file.accessed' | 'file.processed' | 'file.deleted' | 'user.authenticated';
  userId?: string;
  fileId?: string;
  sourceIP?: string;
  userAgent?: string;
  action: string;
  resource: string;
  result: 'success' | 'failure';
  errorCode?: string;
  metadata?: Record<string, any>;
}
```

#### 7.4.2 Audit Trail Requirements
- **Immutable Logs**: CloudWatch Logs with retention policies
- **Log Integrity**: Log stream encryption and access controls
- **Compliance Reporting**: Automated audit report generation
- **Real-time Monitoring**: Security event detection and alerting

## 8. Monitoring & Observability

### 8.1 Metrics & KPIs

#### 8.1.1 Business Metrics
```typescript
interface BusinessMetrics {
  // Volume metrics
  filesUploaded: number;
  totalStorageUsed: number;
  processingJobsCompleted: number;
  
  // Performance metrics
  averageUploadTime: number;
  averageProcessingTime: number;
  workflowSuccessRate: number;
  
  // Cost metrics
  storageClassDistribution: Record<string, number>;
  processingCostPerFile: number;
  totalOperationalCost: number;
}
```

#### 8.1.2 Technical Metrics
```typescript
interface TechnicalMetrics {
  // Lambda metrics
  lambdaInvocations: number;
  lambdaErrors: number;
  lambdaDuration: number;
  lambdaConcurrency: number;
  
  // API metrics
  apiRequestCount: number;
  apiErrorRate: number;
  apiLatency: number;
  
  // Storage metrics
  s3RequestCount: number;
  s3ErrorRate: number;
  dynamodbThrottling: number;
  
  // Queue metrics
  sqsMessageCount: number;
  sqsDeadLetterCount: number;
  sqsProcessingTime: number;
}
```

### 8.2 Alerting Strategy

#### 8.2.1 Alert Categories
```typescript
interface AlertConfig {
  severity: 'critical' | 'warning' | 'info';
  threshold: number;
  evaluationPeriods: number;
  notificationTargets: string[];
  escalationPolicy?: {
    escalateAfter: number;    // Minutes
    escalationTargets: string[];
  };
}

const ALERT_CONFIGS = {
  highErrorRate: {
    severity: 'critical',
    threshold: 5,             // 5% error rate
    evaluationPeriods: 2,
    notificationTargets: ['ops-team', 'dev-team'],
    escalationPolicy: {
      escalateAfter: 15,
      escalationTargets: ['management']
    }
  },
  deadLetterQueueMessages: {
    severity: 'warning',
    threshold: 10,            // 10 messages in DLQ
    evaluationPeriods: 1,
    notificationTargets: ['dev-team']
  },
  highLatency: {
    severity: 'warning',
    threshold: 5000,          // 5 second latency
    evaluationPeriods: 3,
    notificationTargets: ['ops-team']
  }
};
```

#### 8.2.2 Alert Routing
- **Critical Alerts**: Immediate notification via SMS and email
- **Warning Alerts**: Email notification with 5-minute aggregation
- **Info Alerts**: Dashboard notification only
- **Escalation**: Automatic escalation for unacknowledged critical alerts

### 8.3 Distributed Tracing

#### 8.3.1 X-Ray Integration
```typescript
interface TracingConfig {
  serviceName: string;
  samplingRate: number;
  annotations: string[];
  metadata: string[];
}

const TRACING_CONFIGS = {
  uploadLambda: {
    serviceName: 'media-workflow-upload',
    samplingRate: 0.1,        // 10% sampling
    annotations: ['fileId', 'userId', 'mediaType'],
    metadata: ['fileSize', 'processingTime']
  },
  processingLambda: {
    serviceName: 'media-workflow-processing',
    samplingRate: 0.2,        // 20% sampling for processing
    annotations: ['fileId', 'operation', 'status'],
    metadata: ['inputSize', 'outputSize', 'duration']
  }
};
```

#### 8.3.2 Trace Correlation
- **Correlation ID**: UUID propagated through all components
- **Request Tracing**: End-to-end request tracking across services
- **Error Correlation**: Link errors to specific request traces
- **Performance Analysis**: Identify bottlenecks in processing pipeline

### 8.4 Dashboards

#### 8.4.1 Operational Dashboard
- **System Health**: Service availability and error rates
- **Performance Metrics**: Latency, throughput, and resource utilization
- **Queue Status**: Message counts and processing rates
- **Cost Tracking**: Daily/monthly cost breakdown by service

#### 8.4.2 Business Dashboard
- **Upload Trends**: Files uploaded over time by media type
- **Processing Statistics**: Success rates and processing times
- **Storage Analytics**: Storage class distribution and lifecycle transitions
- **User Activity**: Upload patterns and usage statistics
## 9. Correctness Properties for Property-Based Testing

### 9.1 File Upload Properties

#### 9.1.1 Upload Integrity Property
**Validates: Requirements 2.1.4**
```typescript
property('uploaded file checksum matches calculated checksum', 
  fc.record({
    fileName: fc.string({ minLength: 1, maxLength: 255 }),
    fileContent: fc.uint8Array({ minLength: 1, maxLength: 1024 * 1024 }),
    contentType: fc.constantFrom('image/jpeg', 'image/png', 'video/mp4', 'application/pdf')
  }),
  async ({ fileName, fileContent, contentType }) => {
    // Upload file
    const uploadResult = await uploadFile(fileName, fileContent, contentType);
    
    // Calculate expected checksum
    const expectedChecksum = calculateSHA256(fileContent);
    
    // Retrieve file metadata
    const metadata = await getFileMetadata(uploadResult.fileId);
    
    // Property: stored checksum must match calculated checksum
    expect(metadata.checksum).toBe(expectedChecksum);
  }
);
```

#### 9.1.2 Upload Event Publishing Property
**Validates: Requirements 2.1.5**
```typescript
property('file upload publishes exactly one upload event',
  fc.record({
    fileName: fc.string({ minLength: 1, maxLength: 255 }),
    fileSize: fc.integer({ min: 1, max: 50 * 1024 * 1024 }),
    contentType: fc.constantFrom('image/jpeg', 'image/png', 'video/mp4')
  }),
  async ({ fileName, fileSize, contentType }) => {
    const eventCapture = new EventCapture();
    
    // Upload file
    const uploadResult = await uploadFile(fileName, Buffer.alloc(fileSize), contentType);
    
    // Wait for event processing
    await eventCapture.waitForEvents(1000);
    
    // Property: exactly one upload event should be published
    const uploadEvents = eventCapture.getEventsByType('file.uploaded');
    expect(uploadEvents).toHaveLength(1);
    expect(uploadEvents[0].detail.fileId).toBe(uploadResult.fileId);
  }
);
```

### 9.2 Media Classification Properties

#### 9.2.1 Classification Confidence Property
**Validates: Requirements 2.2.5**
```typescript
property('classification confidence is between 0 and 1',
  fc.record({
    mediaType: fc.constantFrom('image', 'video', 'document'),
    fileContent: fc.uint8Array({ minLength: 1024, maxLength: 1024 * 1024 })
  }),
  async ({ mediaType, fileContent }) => {
    // Create and upload test file
    const fileId = await createTestFile(mediaType, fileContent);
    
    // Trigger classification
    await triggerClassification(fileId);
    
    // Wait for classification completion
    const metadata = await waitForClassification(fileId);
    
    // Property: confidence must be between 0 and 1
    expect(metadata.classification.confidence).toBeGreaterThanOrEqual(0);
    expect(metadata.classification.confidence).toBeLessThanOrEqual(1);
  }
);
```

#### 9.2.2 Classification Idempotency Property
**Validates: Requirements 2.2.1**
```typescript
property('classifying the same file multiple times produces consistent results',
  fc.record({
    mediaType: fc.constantFrom('image', 'document'),
    fileContent: fc.uint8Array({ minLength: 1024, maxLength: 512 * 1024 })
  }),
  async ({ mediaType, fileContent }) => {
    const fileId = await createTestFile(mediaType, fileContent);
    
    // Classify file multiple times
    const results = await Promise.all([
      classifyFile(fileId),
      classifyFile(fileId),
      classifyFile(fileId)
    ]);
    
    // Property: all classification results should be identical
    expect(results[0]).toEqual(results[1]);
    expect(results[1]).toEqual(results[2]);
  }
);
```

### 9.3 Media Processing Properties

#### 9.3.1 Image Resize Preservation Property
**Validates: Requirements 2.3.1**
```typescript
property('image resize preserves aspect ratio when specified',
  fc.record({
    originalWidth: fc.integer({ min: 100, max: 4000 }),
    originalHeight: fc.integer({ min: 100, max: 4000 }),
    targetWidth: fc.integer({ min: 50, max: 2000 }),
    maintainAspectRatio: fc.boolean()
  }),
  async ({ originalWidth, originalHeight, targetWidth, maintainAspectRatio }) => {
    // Create test image
    const testImage = await createTestImage(originalWidth, originalHeight);
    const fileId = await uploadTestFile(testImage, 'image/jpeg');
    
    // Process image
    const result = await processImage(fileId, {
      operation: 'resize',
      parameters: {
        width: targetWidth,
        maintainAspectRatio
      }
    });
    
    // Get processed image metadata
    const processedMetadata = await getProcessedImageMetadata(result.outputFiles[0]);
    
    if (maintainAspectRatio) {
      // Property: aspect ratio should be preserved
      const originalRatio = originalWidth / originalHeight;
      const processedRatio = processedMetadata.width / processedMetadata.height;
      expect(Math.abs(originalRatio - processedRatio)).toBeLessThan(0.01);
    }
    
    // Property: width should match target
    expect(processedMetadata.width).toBe(targetWidth);
  }
);
```

#### 9.3.2 Processing History Property
**Validates: Requirements 2.3.5**
```typescript
property('processing operations are recorded in file history',
  fc.array(
    fc.record({
      operation: fc.constantFrom('resize', 'crop', 'convert'),
      parameters: fc.record({
        width: fc.integer({ min: 50, max: 1000 }),
        height: fc.integer({ min: 50, max: 1000 })
      })
    }),
    { minLength: 1, maxLength: 5 }
  ),
  async (operations) => {
    // Create test file
    const fileId = await createTestImageFile();
    
    // Execute operations sequentially
    for (const operation of operations) {
      await processImage(fileId, operation);
    }
    
    // Get file metadata
    const metadata = await getFileMetadata(fileId);
    
    // Property: processing history should contain all operations
    expect(metadata.processingHistory).toHaveLength(operations.length);
    
    operations.forEach((operation, index) => {
      expect(metadata.processingHistory[index].operation).toBe(operation.operation);
      expect(metadata.processingHistory[index].status).toBe('completed');
    });
  }
);
```

### 9.4 Workflow Orchestration Properties

#### 9.4.1 Workflow State Consistency Property
**Validates: Requirements 2.7.5**
```typescript
property('workflow execution state is consistently tracked',
  fc.record({
    mediaType: fc.constantFrom('image', 'video', 'document'),
    processingRequests: fc.array(
      fc.record({
        type: fc.constantFrom('resize', 'convert', 'thumbnail'),
        parameters: fc.record({})
      }),
      { minLength: 0, maxLength: 3 }
    )
  }),
  async ({ mediaType, processingRequests }) => {
    // Create test file and trigger workflow
    const fileId = await createTestFile(mediaType);
    const executionId = await startWorkflow(fileId, processingRequests);
    
    // Wait for workflow completion
    await waitForWorkflowCompletion(executionId);
    
    // Get workflow execution record
    const execution = await getWorkflowExecution(executionId);
    
    // Property: workflow must have consistent state
    expect(execution.status).toBeOneOf(['completed', 'failed']);
    expect(execution.completedAt).toBeDefined();
    expect(execution.duration).toBeGreaterThan(0);
    
    if (execution.status === 'completed') {
      expect(execution.error).toBeUndefined();
    } else {
      expect(execution.error).toBeDefined();
    }
  }
);
```

#### 9.4.2 Workflow Event Ordering Property
**Validates: Requirements 5.2.3**
```typescript
property('workflow events are published in correct order',
  fc.record({
    mediaType: fc.constantFrom('image', 'video', 'document')
  }),
  async ({ mediaType }) => {
    const eventCapture = new EventCapture();
    
    // Start workflow
    const fileId = await createTestFile(mediaType);
    const executionId = await startWorkflow(fileId);
    
    // Wait for completion
    await waitForWorkflowCompletion(executionId);
    
    // Get captured events
    const workflowEvents = eventCapture.getEventsByFileId(fileId)
      .filter(e => e.detail.eventType.startsWith('workflow.'))
      .sort((a, b) => new Date(a.detail.timestamp).getTime() - new Date(b.detail.timestamp).getTime());
    
    // Property: events should be in correct order
    expect(workflowEvents[0].detail.eventType).toBe('workflow.started');
    expect(workflowEvents[workflowEvents.length - 1].detail.eventType)
      .toBeOneOf(['workflow.completed', 'workflow.failed']);
  }
);
```

### 9.5 Lifecycle Management Properties

#### 9.5.1 Storage Class Transition Property
**Validates: Requirements 2.4.1**
```typescript
property('files transition to appropriate storage classes based on age',
  fc.record({
    mediaType: fc.constantFrom('image', 'video', 'document'),
    ageInDays: fc.integer({ min: 1, max: 400 })
  }),
  async ({ mediaType, ageInDays }) => {
    // Create file with backdated timestamp
    const fileId = await createTestFileWithAge(mediaType, ageInDays);
    
    // Trigger lifecycle evaluation
    await evaluateLifecyclePolicies(fileId);
    
    // Get updated metadata
    const metadata = await getFileMetadata(fileId);
    
    // Get expected storage class based on age and media type
    const expectedStorageClass = getExpectedStorageClass(mediaType, ageInDays);
    
    // Property: storage class should match lifecycle policy
    expect(metadata.storageClass).toBe(expectedStorageClass);
  }
);
```

#### 9.5.2 Archive Retrieval Property
**Validates: Requirements 2.5.2**
```typescript
property('archived files can be retrieved with correct tier timing',
  fc.record({
    storageClass: fc.constantFrom('GLACIER', 'DEEP_ARCHIVE'),
    retrievalTier: fc.constantFrom('Expedited', 'Standard', 'Bulk')
  }),
  async ({ storageClass, retrievalTier }) => {
    // Create archived file
    const fileId = await createArchivedFile(storageClass);
    
    // Request retrieval
    const retrievalRequest = await requestRetrieval(fileId, retrievalTier);
    
    // Property: estimated completion time should be within expected range
    const estimatedTime = new Date(retrievalRequest.estimatedCompletionTime);
    const requestTime = new Date(retrievalRequest.requestedAt);
    const timeDiff = estimatedTime.getTime() - requestTime.getTime();
    
    const expectedRange = getExpectedRetrievalTime(storageClass, retrievalTier);
    expect(timeDiff).toBeGreaterThanOrEqual(expectedRange.min);
    expect(timeDiff).toBeLessThanOrEqual(expectedRange.max);
  }
);
```

### 9.6 Error Handling Properties

#### 9.6.1 Circuit Breaker Property
**Validates: Requirements 3.2.1**
```typescript
property('circuit breaker opens after threshold failures and recovers',
  fc.record({
    failureCount: fc.integer({ min: 1, max: 10 }),
    recoveryDelay: fc.integer({ min: 1000, max: 10000 })
  }),
  async ({ failureCount, recoveryDelay }) => {
    const circuitBreaker = new CircuitBreaker({
      failureThreshold: 3,
      recoveryTimeout: recoveryDelay
    });
    
    // Cause failures to open circuit breaker
    for (let i = 0; i < failureCount; i++) {
      try {
        await circuitBreaker.execute(() => Promise.reject(new Error('Service unavailable')));
      } catch (error) {
        // Expected failures
      }
    }
    
    if (failureCount >= 3) {
      // Property: circuit breaker should be open
      expect(circuitBreaker.getState()).toBe('OPEN');
      
      // Property: should reject immediately when open
      await expect(
        circuitBreaker.execute(() => Promise.resolve('success'))
      ).rejects.toThrow('Circuit breaker is OPEN');
      
      // Wait for recovery timeout
      await new Promise(resolve => setTimeout(resolve, recoveryDelay + 100));
      
      // Property: should attempt recovery after timeout
      const result = await circuitBreaker.execute(() => Promise.resolve('recovered'));
      expect(result).toBe('recovered');
      expect(circuitBreaker.getState()).toBe('CLOSED');
    }
  }
);
```

#### 9.6.2 Retry Logic Property
**Validates: Requirements 3.2.3**
```typescript
property('retry logic respects exponential backoff timing',
  fc.record({
    maxAttempts: fc.integer({ min: 2, max: 5 }),
    initialDelay: fc.integer({ min: 100, max: 1000 }),
    backoffMultiplier: fc.float({ min: 1.5, max: 3.0 })
  }),
  async ({ maxAttempts, initialDelay, backoffMultiplier }) => {
    const retryTimes: number[] = [];
    let attemptCount = 0;
    
    const retryableOperation = async () => {
      attemptCount++;
      retryTimes.push(Date.now());
      
      if (attemptCount < maxAttempts) {
        throw new Error('Retryable error');
      }
      return 'success';
    };
    
    // Execute with retry logic
    const result = await executeWithRetry(retryableOperation, {
      maxAttempts,
      initialDelayMs: initialDelay,
      backoffMultiplier
    });
    
    expect(result).toBe('success');
    expect(attemptCount).toBe(maxAttempts);
    
    // Property: delays should follow exponential backoff
    for (let i = 1; i < retryTimes.length; i++) {
      const actualDelay = retryTimes[i] - retryTimes[i - 1];
      const expectedDelay = initialDelay * Math.pow(backoffMultiplier, i - 1);
      
      // Allow 10% tolerance for timing variations
      expect(actualDelay).toBeGreaterThanOrEqual(expectedDelay * 0.9);
      expect(actualDelay).toBeLessThanOrEqual(expectedDelay * 1.1);
    }
  }
);
```

### 9.7 Concurrent Processing Properties

#### 9.7.1 Concurrent Upload Property
**Validates: Requirements 3.1.2**
```typescript
property('concurrent file uploads do not interfere with each other',
  fc.array(
    fc.record({
      fileName: fc.string({ minLength: 1, maxLength: 100 }),
      fileSize: fc.integer({ min: 1024, max: 1024 * 1024 }),
      contentType: fc.constantFrom('image/jpeg', 'image/png')
    }),
    { minLength: 2, maxLength: 10 }
  ),
  async (uploadRequests) => {
    // Execute concurrent uploads
    const uploadPromises = uploadRequests.map(async (request, index) => {
      const fileContent = Buffer.alloc(request.fileSize, index); // Unique content per file
      return uploadFile(`${request.fileName}-${index}`, fileContent, request.contentType);
    });
    
    const results = await Promise.all(uploadPromises);
    
    // Property: all uploads should succeed
    expect(results).toHaveLength(uploadRequests.length);
    results.forEach(result => {
      expect(result.fileId).toBeDefined();
      expect(result.status).toBe('uploaded');
    });
    
    // Property: all file IDs should be unique
    const fileIds = results.map(r => r.fileId);
    const uniqueFileIds = new Set(fileIds);
    expect(uniqueFileIds.size).toBe(fileIds.length);
    
    // Property: all files should be retrievable
    for (const result of results) {
      const metadata = await getFileMetadata(result.fileId);
      expect(metadata).toBeDefined();
      expect(metadata.fileId).toBe(result.fileId);
    }
  }
);
```

## 10. Deployment & Operations

### 10.1 Infrastructure Deployment

#### 10.1.1 CDK Deployment Strategy
```typescript
interface DeploymentConfig {
  environment: 'dev' | 'staging' | 'prod';
  region: string;
  stackName: string;
  parameters: {
    retentionPeriod: number;
    monitoringLevel: 'basic' | 'detailed';
    backupEnabled: boolean;
  };
}

const DEPLOYMENT_CONFIGS: Record<string, DeploymentConfig> = {
  dev: {
    environment: 'dev',
    region: 'us-east-1',
    stackName: 'MediaWorkflow-Dev',
    parameters: {
      retentionPeriod: 7,
      monitoringLevel: 'basic',
      backupEnabled: false
    }
  },
  prod: {
    environment: 'prod',
    region: 'us-east-1',
    stackName: 'MediaWorkflow-Prod',
    parameters: {
      retentionPeriod: 90,
      monitoringLevel: 'detailed',
      backupEnabled: true
    }
  }
};
```

#### 10.1.2 Deployment Pipeline
1. **Pre-deployment Validation**:
   - Run all unit and integration tests
   - Validate CDK synthesis
   - Security scanning
   - Cost estimation

2. **Deployment Stages**:
   - Deploy to development environment
   - Run smoke tests
   - Deploy to staging environment
   - Run full test suite
   - Manual approval for production
   - Deploy to production with blue-green strategy

3. **Post-deployment Validation**:
   - Health checks on all services
   - End-to-end workflow testing
   - Performance validation
   - Monitoring setup verification

### 10.2 Operational Procedures

#### 10.2.1 Monitoring Runbooks
```typescript
interface RunbookProcedure {
  alertName: string;
  severity: 'critical' | 'warning';
  description: string;
  investigationSteps: string[];
  resolutionSteps: string[];
  escalationCriteria: string;
}

const RUNBOOK_PROCEDURES: RunbookProcedure[] = [
  {
    alertName: 'HighErrorRate',
    severity: 'critical',
    description: 'Error rate exceeds 5% for more than 5 minutes',
    investigationSteps: [
      'Check CloudWatch dashboard for affected services',
      'Review recent deployments and changes',
      'Examine error logs in CloudWatch Logs',
      'Check AWS service health dashboard'
    ],
    resolutionSteps: [
      'If deployment-related, consider rollback',
      'If service-related, check circuit breaker status',
      'Scale up affected Lambda functions if needed',
      'Engage AWS support if AWS service issue'
    ],
    escalationCriteria: 'If error rate remains above 10% for more than 15 minutes'
  }
];
```

#### 10.2.2 Backup and Recovery
- **Data Backup**: DynamoDB point-in-time recovery enabled
- **S3 Versioning**: Enabled on all buckets with lifecycle policies
- **Cross-Region Replication**: For critical data in production
- **Recovery Testing**: Monthly recovery drills and validation

#### 10.2.3 Capacity Planning
- **Lambda Concurrency**: Monitor and adjust reserved concurrency
- **DynamoDB Scaling**: Auto-scaling based on utilization
- **S3 Request Patterns**: Monitor request rates and optimize
- **Cost Optimization**: Regular review of storage classes and lifecycle policies

### 10.3 Maintenance Procedures

#### 10.3.1 Regular Maintenance Tasks
- **Weekly**: Review error logs and dead letter queues
- **Monthly**: Analyze cost reports and optimize resources
- **Quarterly**: Security review and access audit
- **Annually**: Disaster recovery testing and documentation updates

#### 10.3.2 Update Procedures
- **Lambda Runtime Updates**: Automated testing and gradual rollout
- **Dependency Updates**: Security patches applied within 48 hours
- **Configuration Changes**: Version controlled and tested in staging
- **Schema Changes**: Backward-compatible with migration strategies

This comprehensive design document provides detailed specifications for implementing the Media Workflow Architecture system, covering all aspects from system architecture to operational procedures, with property-based testing specifications to ensure correctness and reliability.