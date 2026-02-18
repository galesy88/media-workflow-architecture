import { describe, it, expect } from 'vitest';
import { 
  ValidationError, 
  validateFileSize, 
  validateMimeType, 
  getMediaTypeFromMimeType, 
  getFormatFromMimeType,
  validateFileName,
  validateChecksum
} from './validation';
import { MediaType } from '../types';

describe('Validation Utils', () => {
  describe('validateFileSize', () => {
    it('should pass for valid file sizes', () => {
      expect(() => validateFileSize(1000, 5000)).not.toThrow();
      expect(() => validateFileSize(5000, 5000)).not.toThrow();
    });

    it('should throw for zero or negative sizes', () => {
      expect(() => validateFileSize(0, 5000)).toThrow(ValidationError);
      expect(() => validateFileSize(-1, 5000)).toThrow(ValidationError);
    });

    it('should throw for sizes exceeding maximum', () => {
      expect(() => validateFileSize(6000, 5000)).toThrow(ValidationError);
    });
  });

  describe('validateMimeType', () => {
    it('should pass for valid MIME types', () => {
      expect(() => validateMimeType('image/jpeg')).not.toThrow();
      expect(() => validateMimeType('video/mp4')).not.toThrow();
      expect(() => validateMimeType('application/pdf')).not.toThrow();
    });

    it('should throw for invalid MIME types', () => {
      expect(() => validateMimeType('')).toThrow(ValidationError);
      expect(() => validateMimeType('invalid')).toThrow(ValidationError);
      expect(() => validateMimeType('image/')).toThrow(ValidationError);
    });
  });

  describe('getMediaTypeFromMimeType', () => {
    it('should return correct media types', () => {
      expect(getMediaTypeFromMimeType('image/jpeg')).toBe(MediaType.IMAGE);
      expect(getMediaTypeFromMimeType('video/mp4')).toBe(MediaType.VIDEO);
      expect(getMediaTypeFromMimeType('audio/mp3')).toBe(MediaType.AUDIO);
      expect(getMediaTypeFromMimeType('application/pdf')).toBe(MediaType.DOCUMENT);
      expect(getMediaTypeFromMimeType('text/plain')).toBe(MediaType.DOCUMENT);
      expect(getMediaTypeFromMimeType('unknown/type')).toBe(MediaType.UNKNOWN);
    });
  });

  describe('getFormatFromMimeType', () => {
    it('should return correct formats', () => {
      expect(getFormatFromMimeType('image/jpeg')).toBe('jpeg');
      expect(getFormatFromMimeType('image/png')).toBe('png');
      expect(getFormatFromMimeType('video/mp4')).toBe('mp4');
      expect(getFormatFromMimeType('application/pdf')).toBe('pdf');
    });

    it('should handle unknown formats', () => {
      expect(getFormatFromMimeType('unknown/format')).toBe('format');
      expect(getFormatFromMimeType('invalid')).toBe('unknown');
    });
  });

  describe('validateFileName', () => {
    it('should pass for valid file names', () => {
      expect(() => validateFileName('test.jpg')).not.toThrow();
      expect(() => validateFileName('document.pdf')).not.toThrow();
      expect(() => validateFileName('my-file_123.txt')).not.toThrow();
    });

    it('should throw for invalid file names', () => {
      expect(() => validateFileName('')).toThrow(ValidationError);
      expect(() => validateFileName('file<name>.txt')).toThrow(ValidationError);
      expect(() => validateFileName('file|name.txt')).toThrow(ValidationError);
    });

    it('should throw for file names that are too long', () => {
      const longName = 'a'.repeat(256) + '.txt';
      expect(() => validateFileName(longName)).toThrow(ValidationError);
    });
  });

  describe('validateChecksum', () => {
    it('should pass for valid MD5 checksums', () => {
      expect(() => validateChecksum('d41d8cd98f00b204e9800998ecf8427e')).not.toThrow();
      expect(() => validateChecksum('5d41402abc4b2a76b9719d911017c592')).not.toThrow();
    });

    it('should throw for invalid checksums', () => {
      expect(() => validateChecksum('')).toThrow(ValidationError);
      expect(() => validateChecksum('invalid')).toThrow(ValidationError);
      expect(() => validateChecksum('d41d8cd98f00b204e9800998ecf8427')).toThrow(ValidationError); // too short
      expect(() => validateChecksum('d41d8cd98f00b204e9800998ecf8427eg')).toThrow(ValidationError); // invalid char
    });
  });
});