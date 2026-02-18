# Technology Stack

## Core Technologies

- **Language**: TypeScript 5.0+
- **Runtime**: Node.js 20+
- **Infrastructure**: AWS CDK 2.100+
- **Testing**: Vitest with fast-check for property-based testing
- **Build**: TypeScript compiler (tsc) with ES2020 target

## AWS SDK Dependencies

- **Storage**: @aws-sdk/client-s3, @aws-sdk/s3-request-presigner
- **Database**: @aws-sdk/client-dynamodb, @aws-sdk/lib-dynamodb, @aws-sdk/util-dynamodb
- **Events**: @aws-sdk/client-eventbridge
- **Queues**: @aws-sdk/client-sqs, @aws-sdk/client-sns
- **AI Services**: @aws-sdk/client-rekognition, @aws-sdk/client-textract
- **Orchestration**: @aws-sdk/client-sfn
- **Monitoring**: @aws-sdk/client-cloudwatch-logs, aws-xray-sdk-core

## Media Processing Libraries

- **sharp**: Image processing and optimization (v0.32.0)
- **exifr**: EXIF metadata extraction (v7.1.3)

## Development Dependencies

- **@types/aws-lambda**: Lambda function type definitions
- **@types/node**: Node.js type definitions
- **fast-check**: Property-based testing library
- **source-map-support**: Source map support for debugging
- **ts-node**: TypeScript execution for CDK

## Common Commands

### Development
```bash
# Install dependencies
npm install

# Build project
npm run build

# Watch mode for development
npm run watch
```

### Testing
```bash
# Run all tests
npm test

# Run tests in watch mode
npm run test:watch

# Run critical tests only (types, validation, metadata, access control)
npm run test:critical
```

### CDK Operations
```bash
# Synthesize CloudFormation templates
npm run synth

# Deploy to AWS (default environment)
npm run deploy

# Deploy to specific environments
npm run deploy:dev
npm run deploy:staging
npm run deploy:prod

# View deployment diff
npm run diff

# Destroy stack
npm run destroy
```

### Validation & Deployment
```bash
# Validate deployment readiness
npm run deploy:readiness

# Validate deployment post-deployment
npm run deploy:validate

# General project validation
npm run validate
```

## Build Configuration

- **TypeScript**: ES2020 target, CommonJS modules, strict mode enabled
- **Output**: Compiled JavaScript to `lib/` directory
- **Source Maps**: Inline source maps for debugging
- **Testing**: 30s timeout for integration tests, 4 max threads, Node.js environment
- **CDK**: Uses ts-node with prefer-ts-exts for direct TypeScript execution

## Testing Configuration

- **Framework**: Vitest with globals enabled
- **Environment**: Node.js
- **Timeouts**: 30s for tests, 10s for hooks
- **Threading**: Up to 4 threads for parallel execution
- **Property-Based Testing**: fast-check integration for correctness validation
- **Coverage**: Includes both unit tests (co-located) and integration tests (separate directory)