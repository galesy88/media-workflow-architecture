/**
 * Storage lifecycle management types and interfaces
 */

// Storage tiers
export enum StorageTier {
  STANDARD = 'STANDARD',
  STANDARD_IA = 'STANDARD_IA',
  ONEZONE_IA = 'ONEZONE_IA',
  GLACIER = 'GLACIER',
  GLACIER_IR = 'GLACIER_IR',
  DEEP_ARCHIVE = 'DEEP_ARCHIVE'
}

// Storage lifecycle policy
export interface StorageLifecyclePolicy {
  id: string;
  name: string;
  description: string;
  rules: StorageLifecycleRule[];
  isActive: boolean;
}

export interface StorageLifecycleRule {
  id: string;
  prefix?: string;
  tags?: Record<string, string>;
  transitions: StorageTransition[];
  expiration?: StorageExpiration;
}

export interface StorageTransition {
  days: number;
  storageClass: StorageTier;
}

export interface StorageExpiration {
  days?: number;
  expiredObjectDeleteMarker?: boolean;
}

// Archive management
export interface ArchiveRequest {
  id: string;
  fileId: string;
  requestedBy: string;
  requestedAt: Date;
  targetTier: StorageTier;
  reason: string;
  status: ArchiveStatus;
}

export enum ArchiveStatus {
  PENDING = 'pending',
  IN_PROGRESS = 'in_progress',
  COMPLETED = 'completed',
  FAILED = 'failed'
}

export interface RetrievalRequest {
  id: string;
  fileId: string;
  requestedBy: string;
  requestedAt: Date;
  retrievalTier: RetrievalTier;
  status: RetrievalStatus;
  availableUntil?: Date;
}

export enum RetrievalTier {
  EXPEDITED = 'Expedited',
  STANDARD = 'Standard',
  BULK = 'Bulk'
}

export enum RetrievalStatus {
  PENDING = 'pending',
  IN_PROGRESS = 'in_progress',
  AVAILABLE = 'available',
  EXPIRED = 'expired',
  FAILED = 'failed'
}

// Deletion management
export interface DeletionRequest {
  id: string;
  fileId: string;
  requestedBy: string;
  requestedAt: Date;
  reason: string;
  status: DeletionStatus;
  quarantineUntil?: Date;
  legalHold?: boolean;
}

export enum DeletionStatus {
  PENDING = 'pending',
  QUARANTINED = 'quarantined',
  DELETED = 'deleted',
  CANCELLED = 'cancelled'
}