# Media Workflow Architecture

A serverless media processing workflow built with AWS CDK and TypeScript.

## Overview

This project implements a comprehensive media workflow architecture that handles file upload, validation, classification, processing, and lifecycle management using AWS services.

## Architecture

- **Storage**: Amazon S3 with lifecycle policies
- **Database**: Amazon DynamoDB for metadata and workflow state
- **Events**: Amazon EventBridge for event-driven architecture
- **Queues**: Amazon SQS for reliable message processing
- **Notifications**: Amazon SNS for system notifications
- **Compute**: AWS Lambda for serverless processing
- **Orchestration**: AWS Step Functions for workflow management

## Project Structure

```
src/
├── types/           # TypeScript type definitions
├── infrastructure/  # AWS CDK infrastructure code
├── config/         # Configuration management
├── utils/          # Utility functions
└── app.ts          # CDK application entry point
```

## Getting Started

### Prerequisites

- Node.js 18+ 
- AWS CLI configured
- AWS CDK CLI installed

### Installation

```bash
npm install
```

### Build

```bash
npm run build
```

### Testing

```bash
npm test
```

### Deployment

```bash
npm run deploy
```

## Development

### Running Tests

```bash
# Run tests once
npm test

# Run tests in watch mode
npm run test:watch
```

### CDK Commands

```bash
# Synthesize CloudFormation template
npm run synth

# Deploy stack
npm run deploy

# View differences
npm run diff

# Destroy stack
npm run destroy
```

## Configuration

Environment variables can be set to override default configuration:

- `AWS_REGION`: AWS region for deployment
- `MEDIA_BUCKET`: S3 bucket name for media storage
- `METADATA_TABLE`: DynamoDB table for file metadata
- `EVENT_BUS_NAME`: EventBridge custom bus name

## License

MIT