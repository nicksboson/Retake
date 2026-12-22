import type { Readable } from 'node:stream';

export interface StoragePutInput {
  key: string;
  body: Buffer;
  contentType: string;
}

export interface StorageHeadResult {
  exists: boolean;
  sizeBytes: number;
  contentType: string | null;
  etag: string | null;
  versionId: string | null;
}

export interface SignedUploadTarget {
  method: 'PUT';
  url: string;
  headers: Record<string, string>;
  expiresAt: string;
}

export interface SignedPlaybackTarget {
  url: string;
  expiresAt: string;
}

export interface StorageAdapter {
  ensureBucket?(corsOrigins?: string[]): Promise<void>;
  putObject(input: StoragePutInput): Promise<void>;
  getObject(key: string): Promise<Buffer>;
  deleteObject(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
  headObject(key: string): Promise<StorageHeadResult>;
  downloadToFile(key: string, destPath: string): Promise<{ sizeBytes: number; sha256: string }>;
  createSignedUploadTarget(input: {
    key: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds: number;
    videoId: string;
    workspaceId: string;
  }): Promise<SignedUploadTarget>;
  createSignedPlaybackUrl(input: {
    key: string;
    expiresInSeconds: number;
    videoId: string;
    workspaceId: string;
  }): Promise<SignedPlaybackTarget>;
  putObjectFromStream?(
    key: string,
    stream: Readable,
    maxBytes: number
  ): Promise<{ sizeBytes: number; sha256: string }>;
  openReadStream?(key: string, range?: { start: number; end: number }): Readable;
}
