import { describe, it, expect } from 'vitest';
import { MediaType, ProcessingStatus, ProcessingJobType } from './media';

describe('Media Types', () => {
  it('should have correct MediaType enum values', () => {
    expect(MediaType.IMAGE).toBe('image');
    expect(MediaType.VIDEO).toBe('video');
    expect(MediaType.DOCUMENT).toBe('document');
    expect(MediaType.AUDIO).toBe('audio');
    expect(MediaType.UNKNOWN).toBe('unknown');
  });

  it('should have correct ProcessingStatus enum values', () => {
    expect(ProcessingStatus.PENDING).toBe('pending');
    expect(ProcessingStatus.IN_PROGRESS).toBe('in_progress');
    expect(ProcessingStatus.COMPLETED).toBe('completed');
    expect(ProcessingStatus.FAILED).toBe('failed');
    expect(ProcessingStatus.CANCELLED).toBe('cancelled');
  });

  it('should have correct ProcessingJobType enum values', () => {
    expect(ProcessingJobType.CLASSIFICATION).toBe('classification');
    expect(ProcessingJobType.RESIZE).toBe('resize');
    expect(ProcessingJobType.CROP).toBe('crop');
    expect(ProcessingJobType.FORMAT_CONVERSION).toBe('format_conversion');
    expect(ProcessingJobType.THUMBNAIL_GENERATION).toBe('thumbnail_generation');
    expect(ProcessingJobType.VIDEO_TRANSCODE).toBe('video_transcode');
    expect(ProcessingJobType.VIDEO_TRIM).toBe('video_trim');
    expect(ProcessingJobType.TEXT_EXTRACTION).toBe('text_extraction');
  });
});