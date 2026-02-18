# Project Structure

## Directory Organization

```
src/                          # Source code
├── app.ts                   # CDK application entry point
├── config/                  # Configuration management
├── infrastructure/          # AWS CDK infrastructure definitions
│   ├── media-workflow-stack.ts
│   ├── monitoring/         # Monitoring and observability
│   │   ├── monitoring-stack.ts
│   │   └── xray-config.ts
│   └── security/          # Security configurations
│       ├── auth-config.ts
│       ├── encryption-config.ts
│       ├── iam-roles.ts
│       ├── index.ts
│       └── security-integration.ts
├── lambda/                 # Lambda function handlers
│   ├── README.md          # Lambda-specific documentation
│   ├── package.json       # Lambda dependencies
│   ├── tsconfig.json      # Lambda TypeScript config
│   └── *.ts               # Individual handlers
├── types/                  # TypeScript type definitions
│   ├── events.ts          # Event type definitions
│   ├── media.ts           # Media-related types
│   ├── storage.ts         # Storage types
│   ├── workflow.ts        # Workflow types
│   └── index.ts           # Type exports
└── utils/                  # Utility functions and services
    ├── *-service.ts       # Service implementations
    ├── *.test.ts          # Co-located unit tests
    └── monitoring/        # Monitoring utilities

lib/                         # Compiled JavaScript output (mirrors src/)
test/                        # Test files
├── helpers/                # Test utilities and shared test code
│   └── test-utils.ts
└── integration/           # Integration tests
    ├── README.md          # Integration test documentation
    └── *.test.ts          # End-to-end workflow tests

scripts/                     # Deployment and validation scripts
├── deploy.sh              # Environment-specific deployment
├── deploy-validation.sh   # Post-deployment validation
├── deployment-readiness.sh # Pre-deployment checks
├── performance-check.sh   # Performance validation
└── validate.sh           # General validation

config/environments/         # Environment-specific configurations
docs/                       # Documentation
└── aws-services.md        # AWS services documentation
```

## Code Organization Patterns

### Lambda Functions
- Located in `src/lambda/` with dedicated package.json and tsconfig.json
- Each handler in separate file with descriptive name (e.g., `media-processor.ts`)
- Co-located tests using `.test.ts` suffix
- Handlers follow consistent patterns: validation → processing → response
- Error handling with proper logging and monitoring integration

### Infrastructure
- CDK stacks in `src/infrastructure/` with modular organization
- Main stack: `media-workflow-stack.ts` orchestrates all resources
- Security configurations isolated in `security/` subdirectory
- Monitoring setup in `monitoring/` subdirectory with X-Ray tracing
- Each module exports constructs for reusability

### Utilities
- Reusable services in `src/utils/` following single responsibility principle
- Each utility has corresponding test file (`.test.ts`)
- Common patterns implemented:
  - Circuit breakers for resilience (`circuit-breaker.ts`)
  - Validation utilities (`validation.ts`, `file-validation.ts`)
  - Logging and monitoring (`logger.ts`, `tracing.ts`)
  - Data access objects (`metadata-dao.ts`)
  - Service abstractions (`*-service.ts` pattern)

### Types
- Centralized type definitions in `src/types/`
- Domain-specific types organized by concern:
  - `media.ts`: Media file and processing types
  - `events.ts`: Event-driven architecture types
  - `storage.ts`: S3 and storage-related types
  - `workflow.ts`: Step Functions and workflow types
- All types exported through `index.ts` for clean imports

### Testing Strategy
- **Unit tests**: Co-located with source files using `.test.ts` suffix
- **Integration tests**: Dedicated `test/integration/` directory
- **Property-based tests**: Using fast-check for correctness validation
- **Test helpers**: Shared utilities in `test/helpers/`
- **Critical test suite**: Focused on core functionality (types, validation, metadata, access control)

## Naming Conventions

- **Files**: kebab-case (e.g., `media-processor.ts`, `workflow-orchestrator.ts`)
- **Directories**: kebab-case (e.g., `media-workflow-stack/`, `integration/`)
- **Classes**: PascalCase (e.g., `MediaWorkflowStack`, `CircuitBreaker`)
- **Functions/Variables**: camelCase (e.g., `processMedia`, `validateFile`)
- **Constants**: UPPER_SNAKE_CASE (e.g., `MAX_FILE_SIZE`, `DEFAULT_TIMEOUT`)
- **Types/Interfaces**: PascalCase with descriptive names (e.g., `MediaFile`, `WorkflowEvent`)

## Import Patterns

- **Relative imports**: For local modules within same directory
- **Absolute imports**: From `src/` root when crossing major boundaries
- **AWS SDK imports**: Use specific client imports for optimal tree-shaking
  ```typescript
  import { S3Client } from '@aws-sdk/client-s3';
  import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
  ```
- **Type-only imports**: When importing only for type annotations
  ```typescript
  import type { MediaFile } from '../types/media';
  ```
- **Barrel exports**: Use index files for clean public APIs

## Configuration Management

- **Environment configs**: JSON files in `config/environments/` (dev, staging, prod)
- **CDK context**: Feature flags and settings in `cdk.json`
- **TypeScript config**: Strict mode enabled with ES2020 target in `tsconfig.json`
- **Test configuration**: Vitest settings in `vitest.config.ts`
- **Lambda config**: Separate package.json and tsconfig.json for Lambda-specific settings

## Architecture Principles

- **Event-driven**: EventBridge for loose coupling between services
- **Serverless-first**: Lambda functions for compute with automatic scaling
- **Infrastructure as Code**: All resources defined in CDK with TypeScript
- **Observability**: Comprehensive logging, metrics, and tracing
- **Security**: Least privilege IAM, encryption at rest and in transit
- **Resilience**: Circuit breakers, retries, and graceful error handling