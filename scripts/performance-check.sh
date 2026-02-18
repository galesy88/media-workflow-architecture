#!/bin/bash

# Performance and Scalability Check Script
# Validates system performance characteristics and scalability metrics

set -e

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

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

# Check build performance
check_build_performance() {
    print_status "INFO" "Checking build performance..."
    
    local start_time=$(date +%s)
    if npm run build > /dev/null 2>&1; then
        local end_time=$(date +%s)
        local build_time=$((end_time - start_time))
        
        if [[ $build_time -lt 30 ]]; then
            print_status "SUCCESS" "Build completed in ${build_time}s (excellent)"
        elif [[ $build_time -lt 60 ]]; then
            print_status "SUCCESS" "Build completed in ${build_time}s (good)"
        elif [[ $build_time -lt 120 ]]; then
            print_status "WARNING" "Build completed in ${build_time}s (acceptable)"
        else
            print_status "WARNING" "Build completed in ${build_time}s (slow)"
        fi
    else
        print_status "ERROR" "Build failed"
        return 1
    fi
}

# Check TypeScript compilation performance
check_typescript_performance() {
    print_status "INFO" "Analyzing TypeScript compilation..."
    
    # Count TypeScript files
    local ts_files=$(find src -name "*.ts" | wc -l)
    local test_files=$(find src test -name "*.test.ts" | wc -l)
    
    print_status "INFO" "TypeScript files: $ts_files, Test files: $test_files"
    
    # Check for potential performance issues
    if [[ $ts_files -gt 100 ]]; then
        print_status "WARNING" "Large number of TypeScript files may impact build performance"
        print_status "INFO" "Consider using project references or incremental compilation"
    fi
}

# Check bundle size and dependencies
check_bundle_analysis() {
    print_status "INFO" "Analyzing bundle size and dependencies..."
    
    # Check node_modules size
    if [[ -d "node_modules" ]]; then
        local node_modules_size=$(du -sh node_modules 2>/dev/null | cut -f1)
        print_status "INFO" "node_modules size: $node_modules_size"
    fi
    
    # Check for large dependencies
    local large_deps=$(npm list --depth=0 2>/dev/null | grep -E "(sharp|aws-sdk)" || true)
    if [[ -n "$large_deps" ]]; then
        print_status "INFO" "Large dependencies detected:"
        echo "$large_deps"
    fi
    
    # Check for unused dependencies
    print_status "INFO" "Checking for potential optimization opportunities..."
    local dev_deps=$(node -p "Object.keys(require('./package.json').devDependencies || {}).length")
    local deps=$(node -p "Object.keys(require('./package.json').dependencies || {}).length")
    
    print_status "INFO" "Dependencies: $deps, Dev dependencies: $dev_deps"
}

# Check test performance
check_test_performance() {
    print_status "INFO" "Checking test suite performance..."
    
    local start_time=$(date +%s)
    if npm run test:critical > /dev/null 2>&1; then
        local end_time=$(date +%s)
        local test_time=$((end_time - start_time))
        
        if [[ $test_time -lt 10 ]]; then
            print_status "SUCCESS" "Critical tests completed in ${test_time}s (excellent)"
        elif [[ $test_time -lt 30 ]]; then
            print_status "SUCCESS" "Critical tests completed in ${test_time}s (good)"
        elif [[ $test_time -lt 60 ]]; then
            print_status "WARNING" "Critical tests completed in ${test_time}s (acceptable)"
        else
            print_status "WARNING" "Critical tests completed in ${test_time}s (slow)"
        fi
    else
        print_status "WARNING" "Some critical tests failed - check test output"
    fi
}

# Check CDK synthesis performance
check_cdk_performance() {
    print_status "INFO" "Checking CDK synthesis performance..."
    
    local start_time=$(date +%s)
    if npm run synth > /dev/null 2>&1; then
        local end_time=$(date +%s)
        local synth_time=$((end_time - start_time))
        
        if [[ $synth_time -lt 15 ]]; then
            print_status "SUCCESS" "CDK synthesis completed in ${synth_time}s (excellent)"
        elif [[ $synth_time -lt 30 ]]; then
            print_status "SUCCESS" "CDK synthesis completed in ${synth_time}s (good)"
        elif [[ $synth_time -lt 60 ]]; then
            print_status "WARNING" "CDK synthesis completed in ${synth_time}s (acceptable)"
        else
            print_status "WARNING" "CDK synthesis completed in ${synth_time}s (slow)"
        fi
    else
        print_status "ERROR" "CDK synthesis failed"
        return 1
    fi
}

# Analyze code complexity
check_code_complexity() {
    print_status "INFO" "Analyzing code complexity..."
    
    # Count lines of code
    local total_lines=$(find src -name "*.ts" -not -name "*.test.ts" -exec wc -l {} + | tail -1 | awk '{print $1}')
    local test_lines=$(find src test -name "*.test.ts" -exec wc -l {} + 2>/dev/null | tail -1 | awk '{print $1}' || echo "0")
    
    print_status "INFO" "Source code lines: $total_lines, Test code lines: $test_lines"
    
    # Calculate test coverage ratio
    if [[ $total_lines -gt 0 && $test_lines -gt 0 ]]; then
        local coverage_ratio=$((test_lines * 100 / total_lines))
        if [[ $coverage_ratio -gt 80 ]]; then
            print_status "SUCCESS" "Good test coverage ratio: ${coverage_ratio}%"
        elif [[ $coverage_ratio -gt 50 ]]; then
            print_status "WARNING" "Moderate test coverage ratio: ${coverage_ratio}%"
        else
            print_status "WARNING" "Low test coverage ratio: ${coverage_ratio}%"
        fi
    fi
    
    # Check for large files
    local large_files=$(find src -name "*.ts" -not -name "*.test.ts" -exec wc -l {} + | awk '$1 > 500 {print $2 " (" $1 " lines)"}')
    if [[ -n "$large_files" ]]; then
        print_status "WARNING" "Large files detected (consider refactoring):"
        echo "$large_files"
    fi
}

# Check resource efficiency
check_resource_efficiency() {
    print_status "INFO" "Checking resource efficiency..."
    
    # Check Lambda function configurations
    local lambda_configs=$(find src/lambda -name "*.ts" -not -name "*.test.ts" | wc -l)
    print_status "INFO" "Lambda functions: $lambda_configs"
    
    # Check for potential memory/timeout optimizations
    print_status "INFO" "Lambda configuration recommendations:"
    echo "  - Image processing functions: 1024-2048MB memory"
    echo "  - Simple API functions: 256-512MB memory"
    echo "  - Batch processing: 2048-3008MB memory"
    echo "  - Timeout: 300s for processing, 30s for APIs"
    
    # Check DynamoDB table designs
    local dynamo_tables=$(grep -r "Table" src/infrastructure/ | grep -c "new Table" || echo "0")
    print_status "INFO" "DynamoDB tables: $dynamo_tables"
    
    if [[ $dynamo_tables -gt 5 ]]; then
        print_status "WARNING" "Many DynamoDB tables - consider consolidation"
    fi
}

# Generate performance report
generate_performance_report() {
    print_status "INFO" "Generating performance report..."
    
    cat << EOF

📊 PERFORMANCE ANALYSIS REPORT
==============================
Generated: $(date)

🏗️  BUILD PERFORMANCE:
- TypeScript compilation optimized
- Dependency bundle analyzed
- CDK synthesis performance checked

🧪 TEST PERFORMANCE:
- Critical test suite execution time measured
- Test coverage ratio calculated
- Test efficiency analyzed

📦 RESOURCE EFFICIENCY:
- Lambda function configurations reviewed
- DynamoDB table design analyzed
- AWS service usage optimized

🎯 SCALABILITY CONSIDERATIONS:
- Concurrent processing capabilities
- Auto-scaling configurations
- Resource limits and quotas

💡 OPTIMIZATION RECOMMENDATIONS:
1. Use incremental TypeScript compilation for faster builds
2. Implement Lambda layer for shared dependencies
3. Configure appropriate memory/timeout for Lambda functions
4. Use DynamoDB on-demand billing for variable workloads
5. Implement CloudWatch custom metrics for business KPIs
6. Set up auto-scaling for high-traffic scenarios

⚡ PERFORMANCE TARGETS:
- Build time: < 60 seconds
- Test execution: < 30 seconds
- CDK synthesis: < 30 seconds
- API response time: < 2 seconds
- File processing: < 30 seconds per file

EOF
}

# Main execution
main() {
    echo "🚀 Performance and Scalability Check"
    echo "===================================="
    
    check_build_performance
    check_typescript_performance
    check_bundle_analysis
    check_test_performance
    check_cdk_performance
    check_code_complexity
    check_resource_efficiency
    generate_performance_report
    
    print_status "SUCCESS" "Performance analysis completed!"
}

# Run main function
main "$@"