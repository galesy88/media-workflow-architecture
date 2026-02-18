/**
 * Core types and interfaces for media workflow architecture
 */

// Media file types
export enum MediaType {
  IMAGE = 'image',
  VIDEO = 'video',
  DOCUMENT = 'document',
  AUDIO = 'audio',
  UNKNOWN = 'unknown'
}

// File formats
export enum ImageFormat {
  JPEG = 'jpeg',
  PNG = 'png',
  GIF = 'gif',
  WEBP = 'webp',
  TIFF = 'tiff',
  BMP = 'bmp'
}

export enum VideoFormat {
  MP4 = 'mp4',
  AVI = 'avi',
  MOV = 'mov',
  WMV = 'wmv',
  FLV = 'flv',
  WEBM = 'webm'
}

export enum DocumentFormat {
  PDF = 'pdf',
  DOC = 'doc',
  DOCX = 'docx',
  TXT = 'txt',
  RTF = 'rtf'
}

export enum AudioFormat {
  MP3 = 'mp3',
  WAV = 'wav',
  FLAC = 'flac',
  AAC = 'aac',
  OGG = 'ogg'
}

// File metadata interface
export interface FileMetadata {
  id: string;
  originalName: string;
  size: number;
  mimeType: string;
  mediaType: MediaType;
  format: string;
  uploadedAt: Date;
  uploadedBy: string;
  checksum: string;
  s3Key: string;
  s3Bucket: string;
  
  // Media-specific metadata
  imageMetadata?: ImageMetadata;
  videoMetadata?: VideoMetadata;
  documentMetadata?: DocumentMetadata;
  audioMetadata?: AudioMetadata;
}

export interface ImageMetadata {
  width: number;
  height: number;
  colorSpace?: string;
  hasAlpha?: boolean;
  exifData?: Record<string, any>;
}

export interface VideoMetadata {
  duration: number;
  width: number;
  height: number;
  frameRate: number;
  bitrate: number;
  codec: string;
}

export interface DocumentMetadata {
  pageCount?: number;
  author?: string;
  title?: string;
  createdAt?: Date;
  modifiedAt?: Date;
  textContent?: string;
}

export interface AudioMetadata {
  duration: number;
  bitrate: number;
  sampleRate: number;
  channels: number;
  codec: string;
  artist?: string;
  album?: string;
  title?: string;
}

// Processing status
export enum ProcessingStatus {
  PENDING = 'pending',
  IN_PROGRESS = 'in_progress',
  COMPLETED = 'completed',
  FAILED = 'failed',
  CANCELLED = 'cancelled'
}

// Processing job interface
export interface ProcessingJob {
  id: string;
  fileId: string;
  jobType: ProcessingJobType;
  status: ProcessingStatus;
  createdAt: Date;
  startedAt?: Date;
  completedAt?: Date;
  parameters: ProcessingParameters;
  result?: ProcessingResult;
  error?: string;
}

export enum ProcessingJobType {
  CLASSIFICATION = 'classification',
  RESIZE = 'resize',
  CROP = 'crop',
  FORMAT_CONVERSION = 'format_conversion',
  THUMBNAIL_GENERATION = 'thumbnail_generation',
  VIDEO_TRANSCODE = 'video_transcode',
  VIDEO_TRIM = 'video_trim',
  TEXT_EXTRACTION = 'text_extraction'
}

export interface ProcessingParameters {
  [key: string]: any;
}

export interface ProcessingResult {
  outputFiles: OutputFile[];
  metadata?: Record<string, any>;
}

export interface OutputFile {
  s3Key: string;
  s3Bucket: string;
  size: number;
  format: string;
  metadata?: Record<string, any>;
}