#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { MediaWorkflowStack } from './infrastructure/media-workflow-stack';

const app = new cdk.App();

new MediaWorkflowStack(app, 'MediaWorkflowStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },
  description: 'Media Workflow Architecture Stack',
});