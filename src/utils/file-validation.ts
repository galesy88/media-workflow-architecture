/**
 * File validation utilities for media workflow
 */

export interface FileValidationConfig {
  maxFileSize: number;
  minFileSize: number;
  supportedMimeTypes: string[];
  maxFilenameLength: number;
}

export interface ValidationResult {
  isValid: boolean;
  errors: string[];
}

export const DEFAULT_VALIDATION_CONFIG: FileValidationConfig = {
  maxFileSize: 100 * 1024 * 1024, // 100MB
  minFileSize: 1, // 1 byte
  maxFilenameLength: 255,
  supportedMimeTypes: [
    // Images
    'image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/tiff', 'image/bmp',
    // Videos
    'video/mp4', 'video/avi', 'video/mov', 'video/wmv', 'video/webm',
    // Documents
    'application/pdf', 'application/msword', 
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain', 'application/rtf',
    // Audio
    'audio/mpeg', 'audio/wav', 'audio/flac', 'audio/aac', 'audio/ogg'
  ],
};

/**
 * Validates file upload request parameters
 */
export function validateFileUpload(
  fileName: string,
  fileSize: number,
  contentType: string,
  config: FileValidationConfig = DEFAULT_VALIDATION_CONFIG
): ValidationResult {
  const errors: string[] = [];

  // Validate filename
  if (!fileName || fileName.trim().length === 0) {
    errors.push('File name is required and cannot be empty');
  } else if (fileName.length > config.maxFilenameLength) {
    errors.push(`File name cannot exceed ${config.maxFilenameLength} characters`);
  } else if (containsInvalidCharacters(fileName)) {
    errors.push('File name contains invalid characters');
  }

  // Validate file size
  if (fileSize < config.minFileSize) {
    errors.push(`File size must be at least ${config.minFileSize} byte(s)`);
  } else if (fileSize > config.maxFileSize) {
    errors.push(`File size cannot exceed ${formatFileSize(config.maxFileSize)}`);
  }

  // Validate content type
  if (!contentType || !config.supportedMimeTypes.includes(contentType)) {
    errors.push(`Unsupported file type: ${contentType}. Supported types: ${config.supportedMimeTypes.join(', ')}`);
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
}

/**
 * Validates file content after upload
 */
export function validateFileContent(
  actualSize: number,
  expectedSize: number,
  actualContentType: string,
  expectedContentType: string,
  checksum?: string
): ValidationResult {
  const errors: string[] = [];

  // Validate size matches expectation
  if (actualSize !== expectedSize) {
    errors.push(`File size mismatch: expected ${expectedSize} bytes, got ${actualSize} bytes`);
  }

  // Validate content type matches expectation
  if (actualContentType !== expectedContentType) {
    errors.push(`Content type mismatch: expected ${expectedContentType}, got ${actualContentType}`);
  }

  // Validate checksum if provided
  if (checksum && !isValidChecksum(checksum)) {
    errors.push('Invalid file checksum format');
  }

  return {
    isValid: errors.length === 0,
    errors,
  };
}

/**
 * Determines media type from content type
 */
export function getMediaTypeFromContentType(contentType: string): string {
  if (contentType.startsWith('image/')) {
    return 'image';
  } else if (contentType.startsWith('video/')) {
    return 'video';
  } else if (contentType.startsWith('audio/')) {
    return 'audio';
  } else if (contentType.startsWith('application/pdf') || 
             contentType.startsWith('application/msword') ||
             contentType.startsWith('application/vnd.') ||
             contentType.startsWith('text/')) {
    return 'document';
  }
  return 'unknown';
}

/**
 * Extracts file extension from filename
 */
export function getFileExtension(fileName: string): string {
  const lastDotIndex = fileName.lastIndexOf('.');
  return lastDotIndex > 0 ? fileName.substring(lastDotIndex + 1).toLowerCase() : '';
}

/**
 * Validates file extension matches content type
 */
export function validateFileExtension(fileName: string, contentType: string): boolean {
  const extension = getFileExtension(fileName);
  const expectedExtensions = getExpectedExtensions(contentType);
  return expectedExtensions.includes(extension);
}

/**
 * Formats file size in human-readable format
 */
export function formatFileSize(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let size = bytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex++;
  }

  return `${size.toFixed(unitIndex > 0 ? 2 : 0)}${units[unitIndex]}`;
}

/**
 * Checks if filename contains invalid characters
 */
function containsInvalidCharacters(fileName: string): boolean {
  // Check for common invalid characters in filenames
  const invalidChars = /[<>:"/\\|?*\x00-\x1f]/;
  return invalidChars.test(fileName);
}

/**
 * Validates checksum format (SHA-256 hex string)
 */
function isValidChecksum(checksum: string): boolean {
  return /^[a-f0-9]{64}$/i.test(checksum);
}

/**
 * Gets expected file extensions for a content type
 */
function getExpectedExtensions(contentType: string): string[] {
  const extensionMap: Record<string, string[]> = {
    'image/jpeg': ['jpg', 'jpeg'],
    'image/png': ['png'],
    'image/gif': ['gif'],
    'image/webp': ['webp'],
    'image/tiff': ['tiff', 'tif'],
    'image/bmp': ['bmp'],
    'video/mp4': ['mp4'],
    'video/avi': ['avi'],
    'video/mov': ['mov'],
    'video/wmv': ['wmv'],
    'video/webm': ['webm'],
    'audio/mpeg': ['mp3'],
    'audio/wav': ['wav'],
    'audio/flac': ['flac'],
    'audio/aac': ['aac'],
    'audio/ogg': ['ogg'],
    'application/pdf': ['pdf'],
    'application/msword': ['doc'],
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['docx'],
    'text/plain': ['txt'],
    'application/rtf': ['rtf'],
  };

  return extensionMap[contentType] || [];
}

/**
 * Sanitizes filename for safe storage
 */
export function sanitizeFileName(fileName: string): string {
  // Replace invalid characters with underscores
  return fileName
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .trim();
}

/**
 * Generates a safe S3 key for file storage
 */
export function generateS3Key(fileId: string, fileName: string, uploadDate: Date = new Date()): string {
  const datePath = uploadDate.toISOString().split('T')[0]; // YYYY-MM-DD
  const sanitizedFileName = sanitizeFileName(fileName);
  return `uploads/${datePath}/${fileId}/${sanitizedFileName}`;
}