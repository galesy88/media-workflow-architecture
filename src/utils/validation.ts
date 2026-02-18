/**
 * Validation utilities for media workflow
 */

import { MediaType, ImageFormat, VideoFormat, DocumentFormat, AudioFormat } from '../types';

export class ValidationError extends Error {
  constructor(message: string, public field?: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export function validateFileSize(size: number, maxSize: number): void {
  if (size <= 0) {
    throw new ValidationError('File size must be greater than 0', 'size');
  }
  
  if (size > maxSize) {
    throw new ValidationError(`File size exceeds maximum allowed size of ${maxSize} bytes`, 'size');
  }
}

export function validateMimeType(mimeType: string): void {
  if (!mimeType || typeof mimeType !== 'string') {
    throw new ValidationError('MIME type is required', 'mimeType');
  }
  
  const validMimeTypePattern = /^[a-zA-Z0-9][a-zA-Z0-9!#$&\-\^_]*\/[a-zA-Z0-9][a-zA-Z0-9!#$&\-\^_.]*$/;
  if (!validMimeTypePattern.test(mimeType)) {
    throw new ValidationError('Invalid MIME type format', 'mimeType');
  }
}

export function getMediaTypeFromMimeType(mimeType: string): MediaType {
  const type = mimeType.split('/')[0].toLowerCase();
  
  switch (type) {
    case 'image':
      return MediaType.IMAGE;
    case 'video':
      return MediaType.VIDEO;
    case 'audio':
      return MediaType.AUDIO;
    case 'application':
    case 'text':
      return MediaType.DOCUMENT;
    default:
      return MediaType.UNKNOWN;
  }
}

export function getFormatFromMimeType(mimeType: string): string {
  const parts = mimeType.split('/');
  if (parts.length !== 2) {
    return 'unknown';
  }
  
  const subtype = parts[1].toLowerCase();
  
  // Handle common variations
  const formatMap: Record<string, string> = {
    'jpeg': 'jpeg',
    'jpg': 'jpeg',
    'png': 'png',
    'gif': 'gif',
    'webp': 'webp',
    'tiff': 'tiff',
    'bmp': 'bmp',
    'mp4': 'mp4',
    'avi': 'avi',
    'quicktime': 'mov',
    'x-msvideo': 'avi',
    'pdf': 'pdf',
    'msword': 'doc',
    'vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'plain': 'txt',
    'rtf': 'rtf',
    'mpeg': 'mp3',
    'wav': 'wav',
    'flac': 'flac',
    'aac': 'aac',
    'ogg': 'ogg'
  };
  
  return formatMap[subtype] || subtype;
}

export function validateSupportedFormat(mediaType: MediaType, format: string, supportedFormats: Record<MediaType, string[]>): void {
  const supported = supportedFormats[mediaType];
  if (!supported || !supported.includes(format.toLowerCase())) {
    throw new ValidationError(`Unsupported ${mediaType} format: ${format}`, 'format');
  }
}

export function validateFileName(fileName: string): void {
  if (!fileName || typeof fileName !== 'string') {
    throw new ValidationError('File name is required', 'fileName');
  }
  
  if (fileName.length > 255) {
    throw new ValidationError('File name is too long (max 255 characters)', 'fileName');
  }
  
  // Check for invalid characters
  const invalidChars = /[<>:"/\\|?*\x00-\x1f]/;
  if (invalidChars.test(fileName)) {
    throw new ValidationError('File name contains invalid characters', 'fileName');
  }
}

export function validateChecksum(checksum: string): void {
  if (!checksum || typeof checksum !== 'string') {
    throw new ValidationError('Checksum is required', 'checksum');
  }
  
  // Validate MD5 format (32 hex characters)
  const md5Pattern = /^[a-f0-9]{32}$/i;
  if (!md5Pattern.test(checksum)) {
    throw new ValidationError('Invalid checksum format (expected MD5)', 'checksum');
  }
}