import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutBucketCorsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { AppError } from '../errors/app-error';
import type {
  SignedPlaybackTarget,
  SignedUploadTarget,
  StorageAdapter,
  StorageHeadResult,
  StoragePutInput,
} from './storage-adapter';

export interface S3StorageConfig {
  endpoint?: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

export class S3PrivateStorageAdapter implements StorageAdapter {
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(config: S3StorageConfig) {
    this.bucket = config.bucket;
    this.client = new S3Client({
      region: config.region,
      ...(config.endpoint ? { endpoint: config.endpoint } : {}),
      forcePathStyle: config.forcePathStyle ?? true,
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
    });
  }

  private normalizeKey(key: string): string {
    const cleaned = key.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) {
      throw AppError.badRequest('VALIDATION_ERROR', 'Invalid S3 storage key.');
    }
    return cleaned;
  }

  async ensureBucket(corsOrigins?: string[]): Promise<void> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
    } catch {
      await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    }

    if (corsOrigins && corsOrigins.length > 0) {
      await this.client
        .send(
          new PutBucketCorsCommand({
            Bucket: this.bucket,
            CORSConfiguration: {
              CORSRules: [
                {
                  AllowedOrigins: corsOrigins,
                  AllowedMethods: ['GET', 'PUT', 'HEAD'],
                  AllowedHeaders: ['Content-Type', 'Content-Length', 'Range'],
                  ExposeHeaders: ['ETag', 'Accept-Ranges', 'Content-Range', 'Content-Length'],
                  MaxAgeSeconds: 3000,
                },
              ],
            },
          })
        )
        .catch(() => undefined);
    }
  }

  async putObject(input: StoragePutInput): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: this.normalizeKey(input.key),
        Body: input.body,
        ContentType: input.contentType,
      })
    );
  }

  async getObject(key: string): Promise<Buffer> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.normalizeKey(key),
      })
    );
    if (!res.Body) {
      throw AppError.notFound('Stored object has no readable body.');
    }
    const bytes = await res.Body.transformToByteArray();
    return Buffer.from(bytes);
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: this.normalizeKey(key),
      })
    );
  }

  async exists(key: string): Promise<boolean> {
    const head = await this.headObject(key);
    return head.exists;
  }

  async headObject(key: string): Promise<StorageHeadResult> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: this.normalizeKey(key),
        })
      );
      return {
        exists: true,
        sizeBytes: res.ContentLength ?? 0,
        contentType: res.ContentType ?? null,
        etag: res.ETag ? res.ETag.replace(/"/g, '') : null,
        versionId: res.VersionId ?? null,
      };
    } catch (err) {
      const record = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (record?.name === 'NotFound' || record?.$metadata?.httpStatusCode === 404) {
        return {
          exists: false,
          sizeBytes: 0,
          contentType: null,
          etag: null,
          versionId: null,
        };
      }
      throw err;
    }
  }

  async downloadToFile(
    key: string,
    destPath: string
  ): Promise<{ sizeBytes: number; sha256: string }> {
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: this.normalizeKey(key),
      })
    );

    if (!res.Body) {
      throw AppError.unprocessable('VIDEO_OBJECT_MISSING', 'Uploaded video object is empty.');
    }

    await fs.mkdir(path.dirname(destPath), { recursive: true });
    const hash = crypto.createHash('sha256');
    const writeStream = fsSync.createWriteStream(destPath);
    let sizeBytes = 0;

    try {
      const readable = res.Body as Readable;
      for await (const chunk of readable) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        sizeBytes += buf.length;
        hash.update(buf);
        if (!writeStream.write(buf)) {
          await new Promise<void>((resolve, reject) => {
            writeStream.once('drain', resolve);
            writeStream.once('error', reject);
          });
        }
      }
      await new Promise<void>((resolve, reject) => {
        writeStream.end(() => resolve());
        writeStream.once('error', reject);
      });
      return { sizeBytes, sha256: hash.digest('hex') };
    } catch (err) {
      writeStream.destroy();
      await fs.unlink(destPath).catch(() => undefined);
      throw err;
    }
  }

  async createSignedUploadTarget(input: {
    key: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds: number;
  }): Promise<SignedUploadTarget> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: this.normalizeKey(input.key),
      ContentType: input.contentType,
      ContentLength: input.contentLength,
    });
    const url = await getSignedUrl(this.client, command, {
      expiresIn: input.expiresInSeconds,
    });

    return {
      method: 'PUT',
      url,
      headers: {
        'Content-Type': input.contentType,
      },
      expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000).toISOString(),
    };
  }

  async createSignedPlaybackUrl(input: {
    key: string;
    expiresInSeconds: number;
  }): Promise<SignedPlaybackTarget> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: this.normalizeKey(input.key),
      ResponseContentType: 'video/mp4',
    });
    const url = await getSignedUrl(this.client, command, {
      expiresIn: input.expiresInSeconds,
    });

    return {
      url,
      expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000).toISOString(),
    };
  }
}
