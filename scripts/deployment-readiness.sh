#!/bin/bash

# Deployment Readiness Assessment Script
# Comprehensive check for deployment readiness across all environments

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
PURPLE='\033[0;35m'
NC='\033[0m' # No Color

# Counters
TOTAL_CHECKS=0
PASSED_CHECKS=0
FAILED_CHECKS=0
WARNING_CHECKS=0

print_status() {
    local status=$1
    local message=$2
    TOTAL_CHECKS=$((TOTAL_CHECKS + 1))
    
    case $status in
        "SUCCESS")
            echo -e "${GREEN}✅ $message${NC}"
            PASSED_CHECKS=$((PASSED_CHECKS + 1))
            ;;
        "WARNING")
            echo -e "${YELLOW}⚠️  $message${NC}"
            WARNING_CHECKS=$((WARNING_CHECKS + 1))
            ;;
        "ERROR")
            echo -e "${RED}❌ $message${NC}"
            FAILED_CHECKS=$((FAILED_CHECKS + 1))
            ;;
        "INFO")
            echo -e "${BLUE}ℹ️  $message${NC}"
            ;;
        "HEADER")
            echo -e "${PURPLE}🔍 $message${NC}"
            echo "----------------------------------------"
            ;;
    esac
}

# Check AWS prerequisites
check_aws_prerequisites() {
    print_status "HEADER" "AWS Prerequisites"
    
    # AWS CLI
    if command -v aws &> /dev/null; then
        local aws_version=$(aws --version 2>&1 | cut -d/ -f2 | cut -d' ' -f1)
        print_status "SUCCESS" "AWS CLI installed: v$aws_version"
    else
        print_status "ERROR" "AWS CLI not installed"
    fi
    
    # AWS Credentials
    if aws sts get-caller-identity &> /dev/null; then
        local account_id=$(aws sts get-caller-identity --query Account --output text)
        local region=$(aws configure get region || echo "us-east-1")
        print_status "SUCCESS" "AWS credentials valid - Account: $account_id, Region: $region"
    else
        print_status "ERROR" "AWS credentials not configured or invalid"
    fi
    
    # CDK CLI
    if command -v cdk &> /dev/null; then
        local cdk_version=$(cdk --version)
        print_status "SUCCESS" "AWS CDK installed: $cdk_version"
    else
        print_status "ERROR" "AWS CDK not installed"
    fi
    
    # CDK Bootstrap check
    local account_id=$(aws sts get-caller-identity --query Account --output text 2>/dev/null || echo "unknown")
    local region=$(aws configure get region || echo "us-east-1")
    
    if aws cloudformation describe-stacks --stack-name CDKToolkit --region $region &> /dev/null; then
        print_status "SUCCESS" "CDK bootstrapped in $region"
    else
        print_status "WARNING" "CDK not bootstrapped in $region - run: cdk bootstrap"
    fi
}

# Check development environment
check_development_environment() {
    print_status "HEADER" "Development Environment"
    
    # Node.js
    if command -v node &> /dev/null; then
        local node_version=$(node --version)
        local major_version=$(echo $node_version | cut -d'.' -f1 | sed 's/v//')
        if [[ $major_version -ge 18 ]]; then
            print_status "SUCCESS" "Node.js version compatible: $node_version"
        else
            print_status "WARNING" "Node.js version may be outdated: $node_version (recommend v18+)"
        fi
    else
        print_status "ERROR" "Node.js not installed"
    fi
    
    # npm
    if command -v npm &> /dev/null; then
        local npm_version=$(npm --version)
        print_status "SUCCESS" "npm installed: v$npm_version"
    else
        print_status "ERROR" "npm not installed"
    fi
    
    # TypeScript
    if command -v tsc &> /dev/null; then
        local ts_version=$(tsc --version | cut -d' ' -f2)
        print_status "SUCCESS" "TypeScript installed: v$ts_version"
    else
        print_status "WARNING" "TypeScript not globally installed (using local version)"
    fi
}

# Check project structure
check_project_structure() {
    print_status "HEADER" "Project Structure"
    
    # Essential files
    local essential_files=(
        "package.json"
        "tsconfig.json"
        "cdk.json"
        "src/app.ts"
        "src/infrastructure/media-workflow-stack.ts"
    )
    
    for file in "${essential_files[@]}"; do
        if [[ -f "$file" ]]; then
            print_status "SUCCESS" "Essential file exists: $file"
        else
            print_status "ERROR" "Missing essential file: $file"
        fi
    done
    
    # Configuration files
    local config_files=(
        "config/environments/development.json"
        "config/environments/staging.json"
        "config/environments/production.json"
    )
    
    for file in "${config_files[@]}"; do
        if [[ -f "$file" ]]; then
            print_status "SUCCESS" "Configuration file exists: $file"
        else
            print_status "WARNING" "Missing configuration file: $file"
        fi
    done
    
    # Deployment scripts
    local scripts=(
        "scripts/deploy.sh"
        "scripts/deploy-validation.sh"
        "scripts/performance-check.sh"
    )
    
    for script in "${scripts[@]}"; do
        if [[ -f "$script" && -x "$script" ]]; then
            print_status "SUCCESS" "Deployment script ready: $script"
        else
            print_status "WARNING" "Missing or non-executable script: $script"
        fi
    done
}

# Check dependencies
check_dependencies() {
    print_status "HEADER" "Dependencies"
    
    # node_modules
    if [[ -d "node_modules" ]]; then
        print_status "SUCCESS" "node_modules directory exists"
        
        # Check critical dependencies
        local critical_deps=(
            "aws-cdk-lib"
            "constructs"
            "@aws-sdk/client-s3"
            "@aws-sdk/client-dynamodb"
            "typescript"
        )
        
        for dep in "${critical_deps[@]}"; do
            if [[ -d "node_modules/$dep" ]]; then
                print_status "SUCCESS" "Critical dependency installed: $dep"
            else
                print_status "ERROR" "Missing critical dependency: $dep"
            fi
        done
    else
        print_status "ERROR" "node_modules not found - run: npm install"
    fi
    
    # Package.json validation
    if [[ -f "package.json" ]]; then
        local has_build_script=$(node -p "require('./package.json').scripts.build ? 'true' : 'false'")
        local has_deploy_script=$(node -p "require('./package.json').scripts.deploy ? 'true' : 'false'")
        
        if [[ "$has_build_script" == "true" ]]; then
            print_status "SUCCESS" "Build script configured"
        else
            print_status "ERROR" "Missing build script in package.json"
        fi
        
        if [[ "$has_deploy_script" == "true" ]]; then
            print_status "SUCCESS" "Deploy script configured"
        else
            print_status "ERROR" "Missing deploy script in package.json"
        fi
    fi
}

# Check code quality
check_code_quality() {
    print_status "HEADER" "Code Quality"
    
    # TypeScript compilation
    if npm run build &> /dev/null; then
        print_status "SUCCESS" "TypeScript compilation successful"
    else
        print_status "WARNING" "TypeScript compilation has errors - review before deployment"
    fi
    
    # CDK synthesis
    if npm run synth &> /dev/null; then
        print_status "SUCCESS" "CDK synthesis successful"
    else
        print_status "ERROR" "CDK synthesis failed - fix before deployment"
    fi
    
    # Test availability
    if [[ -f "package.json" ]]; then
        local has_test_script=$(node -p "require('./package.json').scripts.test ? 'true' : 'false'")
        if [[ "$has_test_script" == "true" ]]; then
            print_status "SUCCESS" "Test script available"
        else
            print_status "WARNING" "No test script configured"
        fi
    fi
}

# Check security configuration
check_security_configuration() {
    print_status "HEADER" "Security Configuration"
    
    # Check for hardcoded secrets (basic check)
    local secret_patterns=("password" "secret" "key" "token")
    local found_secrets=false
    
    for pattern in "${secret_patterns[@]}"; do
        if grep -r -i "$pattern" src/ --include="*.ts" --include="*.js" | grep -v "test" | grep -v "example" &> /dev/null; then
            found_secrets=true
            break
        fi
    done
    
    if [[ "$found_secrets" == false ]]; then
        print_status "SUCCESS" "No obvious hardcoded secrets found"
    else
        print_status "WARNING" "Potential hardcoded secrets detected - review code"
    fi
    
    # Check IAM configurations
    if grep -r "PolicyDocument" src/ --include="*.ts" &> /dev/null; then
        print_status "SUCCESS" "IAM policies configured"
    else
        print_status "WARNING" "No IAM policies found - verify security setup"
    fi
    
    # Check encryption settings
    if grep -r -i "encryption" src/ --include="*.ts" &> /dev/null; then
        print_status "SUCCESS" "Encryption configurations found"
    else
        print_status "WARNING" "No encryption configurations found"
    fi
}

# Check monitoring setup
check_monitoring_setup() {
    print_status "HEADER" "Monitoring Setup"
    
    # CloudWatch configurations
    if grep -r "CloudWatch" src/ --include="*.ts" &> /dev/null; then
        print_status "SUCCESS" "CloudWatch configurations found"
    else
        print_status "WARNING" "No CloudWatch configurations found"
    fi
    
    # Logging configurations
    if grep -r -i "log" src/ --include="*.ts" | grep -v "test" &> /dev/null; then
        print_status "SUCCESS" "Logging configurations found"
    else
        print_status "WARNING" "No logging configurations found"
    fi
    
    # Alarm configurations
    if grep -r "Alarm" src/ --include="*.ts" &> /dev/null; then
        print_status "SUCCESS" "CloudWatch alarms configured"
    else
        print_status "WARNING" "No CloudWatch alarms found"
    fi
}

# Check resource configurations
check_resource_configurations() {
    print_status "HEADER" "Resource Configurations"
    
    # Lambda functions
    local lambda_count=$(find src/lambda -name "*.ts" -not -name "*.test.ts" | wc -l)
    if [[ $lambda_count -gt 0 ]]; then
        print_status "SUCCESS" "Lambda functions found: $lambda_count"
    else
        print_status "WARNING" "No Lambda functions found"
    fi
    
    # S3 configurations
    if grep -r "Bucket" src/ --include="*.ts" &> /dev/null; then
        print_status "SUCCESS" "S3 bucket configurations found"
    else
        print_status "WARNING" "No S3 bucket configurations found"
    fi
    
    # DynamoDB configurations
    if grep -r "Table" src/ --include="*.ts" &> /dev/null; then
        print_status "SUCCESS" "DynamoDB table configurations found"
    else
        print_status "WARNING" "No DynamoDB table configurations found"
    fi
    
    # API Gateway configurations
    if grep -r "RestApi\|HttpApi" src/ --include="*.ts" &> /dev/null; then
        print_status "SUCCESS" "API Gateway configurations found"
    else
        print_status "WARNING" "No API Gateway configurations found"
    fi
}

# Generate readiness report
generate_readiness_report() {
    echo ""
    print_status "HEADER" "DEPLOYMENT READINESS REPORT"
    
    local success_rate=$((PASSED_CHECKS * 100 / TOTAL_CHECKS))
    
    echo "📊 SUMMARY:"
    echo "  Total Checks: $TOTAL_CHECKS"
    echo "  ✅ Passed: $PASSED_CHECKS"
    echo "  ⚠️  Warnings: $WARNING_CHECKS"
    echo "  ❌ Failed: $FAILED_CHECKS"
    echo "  📈 Success Rate: $success_rate%"
    echo ""
    
    if [[ $FAILED_CHECKS -eq 0 && $WARNING_CHECKS -eq 0 ]]; then
        print_status "SUCCESS" "🎉 DEPLOYMENT READY! All checks passed."
        echo ""
        echo "✅ You can proceed with deployment:"
        echo "   ./scripts/deploy.sh -e development"
        echo "   ./scripts/deploy.sh -e staging"
        echo "   ./scripts/deploy.sh -e production"
    elif [[ $FAILED_CHECKS -eq 0 ]]; then
        print_status "WARNING" "⚠️  DEPLOYMENT READY WITH WARNINGS"
        echo ""
        echo "✅ You can proceed with deployment, but review warnings:"
        echo "   ./scripts/deploy.sh -e development"
        echo ""
        echo "🔍 Address warnings before production deployment"
    else
        print_status "ERROR" "❌ NOT READY FOR DEPLOYMENT"
        echo ""
        echo "🚨 Fix the following issues before deployment:"
        echo "   - Review failed checks above"
        echo "   - Run deployment validation: ./scripts/deploy-validation.sh"
        echo "   - Fix code compilation errors"
        echo "   - Ensure all dependencies are installed"
        echo ""
        echo "🔄 Re-run this script after fixes: ./scripts/deployment-readiness.sh"
    fi
    
    echo ""
    echo "📋 NEXT STEPS:"
    echo "1. Review and address any failed checks or warnings"
    echo "2. Run deployment validation: ./scripts/deploy-validation.sh"
    echo "3. Test in development environment first"
    echo "4. Follow the deployment checklist: DEPLOYMENT_CHECKLIST.md"
    echo "5. Monitor deployment progress and post-deployment health"
    echo ""
    
    # Return appropriate exit code
    if [[ $FAILED_CHECKS -gt 0 ]]; then
        exit 1
    else
        exit 0
    fi
}

# Main execution
main() {
    echo "🚀 Media Workflow Architecture - Deployment Readiness Assessment"
    echo "================================================================"
    echo ""
    
    check_aws_prerequisites
    echo ""
    check_development_environment
    echo ""
    check_project_structure
    echo ""
    check_dependencies
    echo ""
    check_code_quality
    echo ""
    check_security_configuration
    echo ""
    check_monitoring_setup
    echo ""
    check_resource_configurations
    echo ""
    generate_readiness_report
}

# Run main function
main "$@"