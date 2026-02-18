#!/bin/bash

# Deployment Script for Media Workflow Architecture
# Supports multiple environments with configuration validation

set -e

# Default values
ENVIRONMENT="development"
SKIP_VALIDATION=false
DRY_RUN=false
FORCE_DEPLOY=false

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# Function to print colored output
print_status() {
    local status=$1
    local message=$2
    case $status in
        "SUCCESS")
            echo -e "${GREEN}✅ $message${NC}"
            ;;
        "WARNING")
            echo -e "${YELLOW}⚠️  $message${NC}"
            ;;
        "ERROR")
            echo -e "${RED}❌ $message${NC}"
            ;;
        "INFO")
            echo -e "${BLUE}ℹ️  $message${NC}"
            ;;
    esac
}

# Show usage information
show_usage() {
    cat << EOF
Usage: $0 [OPTIONS]

Deploy Media Workflow Architecture to AWS

OPTIONS:
    -e, --environment ENV    Target environment (development|staging|production) [default: development]
    -s, --skip-validation    Skip pre-deployment validation
    -d, --dry-run           Show what would be deployed without actually deploying
    -f, --force             Force deployment without confirmation prompts
    -h, --help              Show this help message

EXAMPLES:
    $0                                    # Deploy to development
    $0 -e production                      # Deploy to production
    $0 -e staging --dry-run              # Show staging deployment plan
    $0 -e production --force             # Deploy to production without prompts

ENVIRONMENT CONFIGURATIONS:
    development: Basic setup with minimal resources for testing
    staging:     Production-like setup for final testing
    production:  Full production setup with high availability

EOF
}

# Parse command line arguments
parse_arguments() {
    while [[ $# -gt 0 ]]; do
        case $1 in
            -e|--environment)
                ENVIRONMENT="$2"
                shift 2
                ;;
            -s|--skip-validation)
                SKIP_VALIDATION=true
                shift
                ;;
            -d|--dry-run)
                DRY_RUN=true
                shift
                ;;
            -f|--force)
                FORCE_DEPLOY=true
                shift
                ;;
            -h|--help)
                show_usage
                exit 0
                ;;
            *)
                print_status "ERROR" "Unknown option: $1"
                show_usage
                exit 1
                ;;
        esac
    done
}

# Validate environment parameter
validate_environment() {
    local valid_environments=("development" "staging" "production")
    local is_valid=false
    
    for env in "${valid_environments[@]}"; do
        if [[ "$ENVIRONMENT" == "$env" ]]; then
            is_valid=true
            break
        fi
    done
    
    if [[ "$is_valid" == false ]]; then
        print_status "ERROR" "Invalid environment: $ENVIRONMENT"
        print_status "INFO" "Valid environments: ${valid_environments[*]}"
        exit 1
    fi
}

# Load environment configuration
load_environment_config() {
    local config_file="config/environments/${ENVIRONMENT}.json"
    
    if [[ ! -f "$config_file" ]]; then
        print_status "ERROR" "Configuration file not found: $config_file"
        exit 1
    fi
    
    print_status "INFO" "Loading configuration for environment: $ENVIRONMENT"
    
    # Export configuration as environment variables
    export DEPLOYMENT_ENVIRONMENT="$ENVIRONMENT"
    export CONFIG_FILE="$config_file"
    
    # Extract key values from config
    export STACK_NAME=$(node -p "require('./$config_file').stackName")
    export AWS_REGION=$(node -p "require('./$config_file').region")
    
    print_status "SUCCESS" "Configuration loaded - Stack: $STACK_NAME, Region: $AWS_REGION"
}

# Run pre-deployment validation
run_validation() {
    if [[ "$SKIP_VALIDATION" == true ]]; then
        print_status "WARNING" "Skipping pre-deployment validation"
        return 0
    fi
    
    print_status "INFO" "Running pre-deployment validation..."
    
    if ./scripts/deploy-validation.sh; then
        print_status "SUCCESS" "Pre-deployment validation passed"
    else
        print_status "ERROR" "Pre-deployment validation failed"
        exit 1
    fi
}

# Show deployment plan
show_deployment_plan() {
    print_status "INFO" "Generating deployment plan..."
    
    echo ""
    echo "🎯 DEPLOYMENT PLAN"
    echo "=================="
    echo "Environment: $ENVIRONMENT"
    echo "Stack Name: $STACK_NAME"
    echo "AWS Region: $AWS_REGION"
    echo "AWS Account: $(aws sts get-caller-identity --query Account --output text 2>/dev/null || echo 'Not configured')"
    echo ""
    
    if npm run diff -- --context 10; then
        print_status "INFO" "Deployment plan generated successfully"
    else
        print_status "WARNING" "Could not generate deployment diff"
    fi
}

# Confirm deployment
confirm_deployment() {
    if [[ "$FORCE_DEPLOY" == true ]]; then
        return 0
    fi
    
    echo ""
    print_status "WARNING" "You are about to deploy to: $ENVIRONMENT"
    
    if [[ "$ENVIRONMENT" == "production" ]]; then
        print_status "WARNING" "🚨 PRODUCTION DEPLOYMENT 🚨"
        echo "This will deploy to your production environment!"
        echo "Make sure you have:"
        echo "- Reviewed all changes"
        echo "- Tested in staging"
        echo "- Notified your team"
        echo "- Prepared rollback plan"
        echo ""
    fi
    
    read -p "Do you want to continue? (yes/no): " -r
    if [[ ! $REPLY =~ ^[Yy][Ee][Ss]$ ]]; then
        print_status "INFO" "Deployment cancelled by user"
        exit 0
    fi
}

# Execute deployment
execute_deployment() {
    print_status "INFO" "Starting deployment to $ENVIRONMENT..."
    
    # Set CDK context for environment-specific configuration
    export CDK_CONTEXT_JSON=$(cat "config/environments/${ENVIRONMENT}.json")
    
    local deploy_command="npm run deploy"
    
    if [[ "$DRY_RUN" == true ]]; then
        print_status "INFO" "DRY RUN: Would execute: $deploy_command"
        return 0
    fi
    
    # Execute the deployment
    if $deploy_command; then
        print_status "SUCCESS" "Deployment completed successfully!"
        show_post_deployment_info
    else
        print_status "ERROR" "Deployment failed!"
        show_rollback_instructions
        exit 1
    fi
}

# Show post-deployment information
show_post_deployment_info() {
    echo ""
    echo "🎉 DEPLOYMENT SUCCESSFUL!"
    echo "========================"
    echo "Environment: $ENVIRONMENT"
    echo "Stack Name: $STACK_NAME"
    echo "Region: $AWS_REGION"
    echo ""
    echo "📋 NEXT STEPS:"
    echo "- Monitor CloudWatch dashboards"
    echo "- Check application logs"
    echo "- Run smoke tests"
    echo "- Update documentation"
    echo ""
    echo "🔗 USEFUL LINKS:"
    echo "- CloudWatch Console: https://console.aws.amazon.com/cloudwatch/home?region=$AWS_REGION"
    echo "- S3 Console: https://console.aws.amazon.com/s3/home?region=$AWS_REGION"
    echo "- Lambda Console: https://console.aws.amazon.com/lambda/home?region=$AWS_REGION"
    echo ""
}

# Show rollback instructions
show_rollback_instructions() {
    echo ""
    echo "🔄 ROLLBACK INSTRUCTIONS"
    echo "======================="
    echo "If you need to rollback this deployment:"
    echo ""
    echo "1. Quick rollback (destroy current stack):"
    echo "   npm run destroy"
    echo ""
    echo "2. Rollback to previous version:"
    echo "   git checkout <previous-commit>"
    echo "   ./scripts/deploy.sh -e $ENVIRONMENT -f"
    echo ""
    echo "3. Manual cleanup if needed:"
    echo "   - Check CloudFormation console"
    echo "   - Review S3 buckets for data"
    echo "   - Check DynamoDB tables"
    echo ""
}

# Main execution
main() {
    echo "🚀 Media Workflow Architecture Deployment"
    echo "========================================"
    
    parse_arguments "$@"
    validate_environment
    load_environment_config
    run_validation
    show_deployment_plan
    confirm_deployment
    execute_deployment
}

# Run main function with all arguments
main "$@"