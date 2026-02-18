import {
  validateFileUpload,
  validateFileContent,
  getMediaTypeFromContentType,
  getFileExtension,
  validateFileExtension,
  formatFileSize,
  sanitizeFileName,
  generateS3Key,
  DEFAULT_VALIDATION_CONFIG,
} from './file-validation';

describe('File Validation Utilities', () => {
  describe('validateFileUpload', () => {
    it('should validate a correct file upload request', () => {
      const result = validateFileUpload('test.jpg', 1024, 'image/jpeg');
      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should reject empty filename', () => {
      const result = validateFileUpload('', 1024, 'image/jpeg');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('File name is required and cannot be empty');
    });

    it('should reject filename that is too long', () => {
      const longName = 'a'.repeat(256);
      const result = validateFileUpload(longName, 1024, 'image/jpeg');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('File name cannot exceed 255 characters');
    });

    it('should reject file that is too small', () => {
      const result = validateFileUpload('test.jpg', 0, 'image/jpeg');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('File size must be at least 1 byte(s)');
    });

    it('should reject file that is too large', () => {
      const result = validateFileUpload('test.jpg', DEFAULT_VALIDATION_CONFIG.maxFileSize + 1, 'image/jpeg');
      expect(result.isValid).toBe(false);
      expect(result.errors[0]).toContain('File size cannot exceed');
    });

    it('should reject unsupported content type', () => {
      const result = validateFileUpload('test.exe', 1024, 'application/x-executable');
      expect(result.isValid).toBe(false);
      expect(result.errors[0]).toContain('Unsupported file type');
    });

    it('should reject filename with invalid characters', () => {
      const result = validateFileUpload('test<>file.jpg', 1024, 'image/jpeg');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('File name contains invalid characters');
    });
  });

  describe('validateFileContent', () => {
    it('should validate matching file content', () => {
      const result = validateFileContent(1024, 1024, 'image/jpeg', 'image/jpeg', 'a'.repeat(64));
      expect(result.isValid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should detect size mismatch', () => {
      const result = validateFileContent(1024, 2048, 'image/jpeg', 'image/jpeg');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('File size mismatch: expected 2048 bytes, got 1024 bytes');
    });

    it('should detect content type mismatch', () => {
      const result = validateFileContent(1024, 1024, 'image/png', 'image/jpeg');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Content type mismatch: expected image/jpeg, got image/png');
    });

    it('should detect invalid checksum format', () => {
      const result = validateFileContent(1024, 1024, 'image/jpeg', 'image/jpeg', 'invalid-checksum');
      expect(result.isValid).toBe(false);
      expect(result.errors).toContain('Invalid file checksum format');
    });
  });

  describe('getMediaTypeFromContentType', () => {
    it('should identify image types', () => {
      expect(getMediaTypeFromContentType('image/jpeg')).toBe('image');
      expect(getMediaTypeFromContentType('image/png')).toBe('image');
    });

    it('should identify video types', () => {
      expect(getMediaTypeFromContentType('video/mp4')).toBe('video');
      expect(getMediaTypeFromContentType('video/avi')).toBe('video');
    });

    it('should identify audio types', () => {
      expect(getMediaTypeFromContentType('audio/mpeg')).toBe('audio');
      expect(getMediaTypeFromContentType('audio/wav')).toBe('audio');
    });

    it('should identify document types', () => {
      expect(getMediaTypeFromContentType('application/pdf')).toBe('document');
      expect(getMediaTypeFromContentType('text/plain')).toBe('document');
    });

    it('should return unknown for unrecognized types', () => {
      expect(getMediaTypeFromContentType('application/x-unknown')).toBe('unknown');
    });
  });

  describe('getFileExtension', () => {
    it('should extract file extension correctly', () => {
      expect(getFileExtension('test.jpg')).toBe('jpg');
      expect(getFileExtension('document.pdf')).toBe('pdf');
      expect(getFileExtension('file.name.with.dots.txt')).toBe('txt');
    });

    it('should return empty string for files without extension', () => {
      expect(getFileExtension('filename')).toBe('');
      expect(getFileExtension('.hidden')).toBe('');
    });

    it('should handle uppercase extensions', () => {
      expect(getFileExtension('TEST.JPG')).toBe('jpg');
    });
  });

  describe('validateFileExtension', () => {
    it('should validate matching extensions', () => {
      expect(validateFileExtension('test.jpg', 'image/jpeg')).toBe(true);
      expect(validateFileExtension('test.jpeg', 'image/jpeg')).toBe(true);
      expect(validateFileExtension('document.pdf', 'application/pdf')).toBe(true);
    });

    it('should reject mismatched extensions', () => {
      expect(validateFileExtension('test.png', 'image/jpeg')).toBe(false);
      expect(validateFileExtension('document.txt', 'application/pdf')).toBe(false);
    });
  });

  describe('formatFileSize', () => {
    it('should format bytes correctly', () => {
      expect(formatFileSize(0)).toBe('0B');
      expect(formatFileSize(512)).toBe('512B');
      expect(formatFileSize(1024)).toBe('1.00KB');
      expect(formatFileSize(1048576)).toBe('1.00MB');
      expect(formatFileSize(1073741824)).toBe('1.00GB');
    });

    it('should handle fractional sizes', () => {
      expect(formatFileSize(1536)).toBe('1.50KB');
      expect(formatFileSize(2621440)).toBe('2.50MB');
    });
  });

  describe('sanitizeFileName', () => {
    it('should remove invalid characters', () => {
      expect(sanitizeFileName('test<>file.jpg')).toBe('test_file.jpg');
      expect(sanitizeFileName('file:with|invalid*chars.pdf')).toBe('file_with_invalid_chars.pdf');
    });

    it('should replace spaces with underscores', () => {
      expect(sanitizeFileName('my file name.txt')).toBe('my_file_name.txt');
    });

    it('should collapse multiple underscores', () => {
      expect(sanitizeFileName('file___with___spaces.txt')).toBe('file_with_spaces.txt');
    });

    it('should leave valid filenames unchanged', () => {
      expect(sanitizeFileName('valid_filename.jpg')).toBe('valid_filename.jpg');
    });
  });

  describe('generateS3Key', () => {
    it('should generate correct S3 key format', () => {
      const fileId = 'test-file-id';
      const fileName = 'test file.jpg';
      const date = new Date('2024-01-15T10:30:00Z');
      
      const key = generateS3Key(fileId, fileName, date);
      expect(key).toBe('uploads/2024-01-15/test-file-id/test_file.jpg');
    });

    it('should sanitize filename in S3 key', () => {
      const fileId = 'test-id';
      const fileName = 'file<>with:invalid|chars.pdf';
      const date = new Date('2024-01-15T10:30:00Z');
      
      const key = generateS3Key(fileId, fileName, date);
      expect(key).toBe('uploads/2024-01-15/test-id/file_with_invalid_chars.pdf');
    });

    it('should use current date when not provided', () => {
      const fileId = 'test-id';
      const fileName = 'test.jpg';
      
      const key = generateS3Key(fileId, fileName);
      expect(key).toMatch(/^uploads\/\d{4}-\d{2}-\d{2}\/test-id\/test\.jpg$/);
    });
  });
});