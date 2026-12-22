import { LocalPrivateStorageAdapter } from './local-private-storage';
import { S3PrivateStorageAdapter } from './s3-private-storage';
import type { StorageAdapter } from './storage-adapter';

export interface CreateStorageOptions {
  driver: 'local' | 's3';
  localStorageDir: string;
  signingSecret?: string;
  s3Endpoint?: string;
  s3Region?: string;
  s3Bucket?: string;
  s3AccessKey?: string;
  s3SecretKey?: string;
  s3ForcePathStyle?: boolean;
}

export function createStorageAdapter(options: CreateStorageOptions): StorageAdapter {
  if (options.driver === 's3') {
    if (!options.s3Bucket || !options.s3AccessKey || !options.s3SecretKey) {
      throw new Error(
        'STORAGE_DRIVER=s3 requires S3_BUCKET, S3_ACCESS_KEY, and S3_SECRET_KEY.'
      );
    }
    return new S3PrivateStorageAdapter({
      ...(options.s3Endpoint ? { endpoint: options.s3Endpoint } : {}),
      region: options.s3Region ?? 'us-east-1',
      bucket: options.s3Bucket,
      accessKeyId: options.s3AccessKey,
      secretAccessKey: options.s3SecretKey,
      forcePathStyle: options.s3ForcePathStyle ?? true,
    });
  }

  return new LocalPrivateStorageAdapter(options.localStorageDir, options.signingSecret);
}
