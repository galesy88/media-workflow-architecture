// Security module exports for Media Workflow Architecture
export { IAMRolesAndPolicies, SecurityResourcesProps } from './iam-roles';
export { EncryptionConfig, EncryptionConfigProps } from './encryption-config';
export { AuthConfig, AuthConfigProps } from './auth-config';
export { SecurityIntegration, SecurityIntegrationProps } from './security-integration';

// Re-export commonly used types
export * from 'aws-cdk-lib/aws-iam';
export * from 'aws-cdk-lib/aws-kms';