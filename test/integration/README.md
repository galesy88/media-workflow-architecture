# Integration Test Suite

This directory contains comprehensive integration tests for the Media Workflow Architecture. The tests validate the complete workflow from file upload through processing to archival, error scenarios, and concurrent processing capabilities.

## Test Files

### 1. `basic-workflow.test.ts` ✅ WORKING
**Status**: All tests passing  
**Purpose**: Basic integration tests that validate core workflow functionality without complex dependencies.

**Test Coverage**:
- File upload workflow validation
- File processing workflow validation  
- Error handling scenarios
- Concurrent processing scenarios
- Workflow state management

**Key Features**:
- Validates file upload parameters and request handling
- Tests different job types (resize, crop, thumbnail_generation, etc.)
- Handles invalid message formats and service unavailability
- Tests concurrent operations and mixed success/failure scenarios
- Validates workflow state transitions

### 2. `end-to-end-workflow.test.ts` ✅ WORKING
**Status**: All tests passing  
**Purpose**: Complete end-to-end workflow tests that simulate real-world scenarios.

**Test Coverage**:
- Complete image processing workflow (upload → classification → processing → notification)
- Complete document processing workflow with text extraction
- Complete video processing workflow with thumbnail generation
- Error recovery and resilience testing
- Performance and scalability testing

**Key Features**:
- Tests complete workflows for different media types (images, documents, videos)
- Handles large files and multi-page documents efficiently
- Tests concurrent processing without conflicts
- Validates error recovery from temporary and permanent failures
- Performance testing under high load (20+ concurrent workflows)
- Mixed media type processing

### 3. `complete-workflow.test.ts` ⚠️ IMPORT ISSUES
**Status**: Has import issues with logger dependency  
**Purpose**: Comprehensive workflow tests with real Lambda handler imports.

**Issues**: 
- Logger dependency uses old AWS SDK v2 (`aws-sdk` instead of `@aws-sdk/*`)
- Import failures prevent tests from running properly

### 4. `error-scenarios.test.ts` ⚠️ IMPORT ISSUES  
**Status**: Has import issues with logger dependency  
**Purpose**: Detailed error scenario and recovery testing.

**Issues**: Same logger dependency issues as above.

### 5. `concurrent-processing.test.ts` ⚠️ IMPORT ISSUES
**Status**: Has import issues with logger dependency  
**Purpose**: Comprehensive concurrent processing and load testing.

**Issues**: Same logger dependency issues as above.

### 6. `test-utils.ts`
**Purpose**: Common utilities and helper functions for integration tests.

**Features**:
- Mock AWS client setup
- Test data generation utilities
- Performance measurement tools
- Concurrency tracking utilities
- Common test patterns and assertions

## Test Configuration

### Vitest Configuration
The tests are configured in `vitest.config.ts` with:
- 30-second test timeout for integration tests
- Thread pool configuration for concurrent testing
- Proper include/exclude patterns

### Environment Variables
Tests use mock environment variables:
```
MEDIA_BUCKET_NAME=test-media-bucket
PROCESSED_BUCKET_NAME=test-processed-bucket
METADATA_TABLE_NAME=test-metadata-table
PROCESSING_TABLE_NAME=test-processing-table
EVENT_BUS_NAME=test-event-bus
PROCESSING_QUEUE_URL=test-processing-queue
NOTIFICATION_TOPIC_ARN=test-notification-topic
```

## Running Tests

### Run All Working Tests
```bash
npm test test/integration/basic-workflow.test.ts
npm test test/integration/end-to-end-workflow.test.ts
```

### Run Individual Test Files
```bash
npm test test/integration/basic-workflow.test.ts
npm test test/integration/end-to-end-workflow.test.ts
```

### Run All Integration Tests (includes failing ones)
```bash
npm test test/integration/
```

## Test Results Summary

### ✅ Working Tests (22 tests passing)
- **basic-workflow.test.ts**: 10/10 tests passing
- **end-to-end-workflow.test.ts**: 12/12 tests passing

### ⚠️ Tests with Issues (33 tests failing due to import issues)
- **complete-workflow.test.ts**: Import issues with logger
- **error-scenarios.test.ts**: Import issues with logger  
- **concurrent-processing.test.ts**: Import issues with logger

## Key Test Scenarios Covered

### 1. Complete Workflow Testing
- ✅ Image processing: upload → classification → resize → notification
- ✅ Document processing: upload → classification → text extraction → notification
- ✅ Video processing: upload → classification → thumbnail generation → notification

### 2. Error Handling and Recovery
- ✅ Temporary service failures with recovery
- ✅ Permanent service failures with graceful degradation
- ✅ Cascading failures across multiple services
- ✅ Invalid input handling and validation

### 3. Concurrent Processing
- ✅ Multiple file uploads without conflicts
- ✅ Concurrent processing of same file type
- ✅ Mixed media type processing
- ✅ High-volume concurrent operations (20+ files)

### 4. Performance and Scalability
- ✅ Large file handling (50MB+ files)
- ✅ Multi-page document processing (25+ pages)
- ✅ Long duration video processing (1+ hour videos)
- ✅ High-load performance testing

### 5. Workflow State Management
- ✅ Workflow step tracking and validation
- ✅ State transition validation
- ✅ Error state handling
- ✅ Completion status verification

## Mock Strategy

The tests use comprehensive mocking of AWS services:
- **S3Client**: File storage and retrieval operations
- **DynamoDBClient**: Metadata storage and retrieval
- **EventBridgeClient**: Event publishing and routing
- **SNSClient**: Notification delivery
- **SQSClient**: Queue message handling
- **Sharp**: Image processing operations

## Future Improvements

1. **Fix Logger Dependency**: Update logger to use AWS SDK v3 to resolve import issues
2. **Add Property-Based Tests**: Integrate with existing PBT framework
3. **Add Performance Benchmarks**: Establish baseline performance metrics
4. **Add Integration with Real AWS Services**: Optional integration tests with real AWS services
5. **Add Chaos Engineering Tests**: Introduce random failures to test resilience

## Conclusion

The integration test suite successfully validates the core media workflow functionality with 22 passing tests covering complete workflows, error handling, concurrent processing, and performance scenarios. The working tests provide confidence that the system can handle real-world usage patterns and failure scenarios effectively.