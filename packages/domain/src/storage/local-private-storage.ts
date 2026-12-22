import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { AppError } from '../errors/app-error';
import { createOpaqueToken } from '../ids/id-generator';

async function writeStreamBuffer(stream: fsSync.WriteStream, buf: Buffer): Promise<void> {
  if (stream.write(buf)) {
    return;
  }

  // Always detach both one-shot listeners when settled so backpressure cycles never leak error listeners.
  await new Promise<void>((resolve, reject) => {
    const onDrain = (): void => {
      stream.off('error', onError);
      resolve();
    };
    const onError = (err: Error): void => {
      stream.off('drain', onDrain);
      reject(err);
    };
    stream.once('drain', onDrain);
    stream.once('error', onError);
  });
}

async function closeWriteStream(stream: fsSync.WriteStream): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error): void => {
      reject(err);
    };
    stream.once('error', onError);
    stream.end(() => {
      stream.off('error', onError);
      resolve();
    });
  });
}
import type {
  SignedPlaybackTarget,
  SignedUploadTarget,
  StorageAdapter,
  StorageHeadResult,
  StoragePutInput,
} from './storage-adapter';

export interface SignedLocalStoragePayload {
  kind: 'upload' | 'playback';
  workspaceId: string;
  videoId: string;
  key: string;
  contentType?: string;
  contentLength?: number;
  exp: number;
}

/**
 * Isolated local private storage adapter for development and integration tests.
 * Files are written outside any public static root, keys are validated against path traversal,
 * and upload/playback URLs require valid short-lived HMAC signatures.
 */
export class LocalPrivateStorageAdapter implements StorageAdapter {
  private readonly rootDir: string;
  private readonly signingSecret: string;

  constructor(rootDir: string, signingSecret?: string) {
    this.rootDir = path.resolve(rootDir);
    this.signingSecret =
      signingSecret && signingSecret.length >= 16 ? signingSecret : createOpaqueToken(32);
  }

  private resolveKeyPath(key: string): string {
    const cleaned = key.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) {
      throw AppError.badRequest('VALIDATION_ERROR', 'Invalid storage key.');
    }

    const resolved = path.resolve(this.rootDir, cleaned);
    const rootWithSep = this.rootDir.endsWith(path.sep)
      ? this.rootDir
      : `${this.rootDir}${path.sep}`;

    if (resolved !== this.rootDir && !resolved.startsWith(rootWithSep)) {
      throw AppError.badRequest('VALIDATION_ERROR', 'Storage key escapes private storage root.');
    }

    return resolved;
  }

  private signPayload(payload: SignedLocalStoragePayload): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifySignedToken(
    token: string,
    expectedKind: 'upload' | 'playback'
  ): SignedLocalStoragePayload {
    const parts = token.split('.');
    if (parts.length !== 2) {
      throw AppError.forbidden('Invalid storage signature.', 'STORAGE_TOKEN_INVALID');
    }
    const [encoded, providedSig] = parts as [string, string];
    const expectedSig = crypto
      .createHmac('sha256', this.signingSecret)
      .update(encoded)
      .digest('base64url');

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length === 0 || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw AppError.forbidden('Invalid storage signature.', 'STORAGE_TOKEN_INVALID');
    }

    let parsed: SignedLocalStoragePayload;
    try {
      parsed = JSON.parse(
        Buffer.from(encoded, 'base64url').toString('utf8')
      ) as SignedLocalStoragePayload;
    } catch {
      throw AppError.forbidden('Malformed storage token.', 'STORAGE_TOKEN_INVALID');
    }

    if (parsed.kind !== expectedKind || !parsed.key || !parsed.workspaceId || !parsed.videoId) {
      throw AppError.forbidden('Storage token scope mismatch.', 'STORAGE_TOKEN_INVALID');
    }

    if (Date.now() > parsed.exp) {
      throw new AppError({
        code: 'STORAGE_TOKEN_EXPIRED',
        statusCode: 403,
        message: 'This storage URL has expired. Request a fresh upload or playback link.',
        retryable: true,
      });
    }

    return parsed;
  }

  async putObject(input: StoragePutInput): Promise<void> {
    const filePath = this.resolveKeyPath(input.key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tempPath, input.body);
    await fs.rename(tempPath, filePath);
  }

  async putObjectFromStream(
    key: string,
    stream: Readable,
    maxBytes: number
  ): Promise<{ sizeBytes: number; sha256: string }> {
    const filePath = this.resolveKeyPath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    const hash = crypto.createHash('sha256');
    const writeStream = fsSync.createWriteStream(tempPath);
    let sizeBytes = 0;

    try {
      for await (const chunk of stream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        sizeBytes += buf.length;
        if (sizeBytes > maxBytes) {
          throw AppError.payloadTooLarge(
            'VIDEO_FILE_TOO_LARGE',
            'Uploaded video exceeds the maximum allowed byte size.'
          );
        }
        hash.update(buf);
        await writeStreamBuffer(writeStream, buf);
      }

      await closeWriteStream(writeStream);

      await fs.rename(tempPath, filePath);
      return { sizeBytes, sha256: hash.digest('hex') };
    } catch (err) {
      writeStream.destroy();
      await fs.unlink(tempPath).catch(() => undefined);
      throw err;
    }
  }

  async getObject(key: string): Promise<Buffer> {
    const filePath = this.resolveKeyPath(key);
    return fs.readFile(filePath);
  }

  async deleteObject(key: string): Promise<void> {
    const filePath = this.resolveKeyPath(key);
    try {
      await fs.unlink(filePath);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        throw err;
      }
    }
  }

  async exists(key: string): Promise<boolean> {
    const filePath = this.resolveKeyPath(key);
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async headObject(key: string): Promise<StorageHeadResult> {
    const filePath = this.resolveKeyPath(key);
    try {
      const stat = await fs.stat(filePath);
      return {
        exists: stat.isFile(),
        sizeBytes: stat.size,
        contentType: key.endsWith('.mp4') ? 'video/mp4' : null,
        etag: `${stat.size}-${Math.floor(stat.mtimeMs)}`,
        versionId: null,
      };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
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
    const filePath = this.resolveKeyPath(key);
    await fs.mkdir(path.dirname(destPath), { recursive: true });
    const hash = crypto.createHash('sha256');
    let sizeBytes = 0;

    const readStream = fsSync.createReadStream(filePath);
    const writeStream = fsSync.createWriteStream(destPath);

    try {
      for await (const chunk of readStream) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        sizeBytes += buf.length;
        hash.update(buf);
        await writeStreamBuffer(writeStream, buf);
      }
      await closeWriteStream(writeStream);
      return { sizeBytes, sha256: hash.digest('hex') };
    } catch (err) {
      readStream.destroy();
      writeStream.destroy();
      await fs.unlink(destPath).catch(() => undefined);
      throw err;
    }
  }

  openReadStream(key: string, range?: { start: number; end: number }): Readable {
    const filePath = this.resolveKeyPath(key);
    return fsSync.createReadStream(
      filePath,
      range ? { start: range.start, end: range.end } : undefined
    );
  }

  async createSignedUploadTarget(input: {
    key: string;
    contentType: string;
    contentLength: number;
    expiresInSeconds: number;
    videoId: string;
    workspaceId: string;
  }): Promise<SignedUploadTarget> {
    const exp = Date.now() + input.expiresInSeconds * 1000;
    const token = this.signPayload({
      kind: 'upload',
      workspaceId: input.workspaceId,
      videoId: input.videoId,
      key: input.key,
      contentType: input.contentType,
      contentLength: input.contentLength,
      exp,
    });

    return {
      method: 'PUT',
      url: `/api/v1/storage/upload/${encodeURIComponent(token)}`,
      headers: {
        'Content-Type': input.contentType,
      },
      expiresAt: new Date(exp).toISOString(),
    };
  }

  async createSignedPlaybackUrl(input: {
    key: string;
    expiresInSeconds: number;
    videoId: string;
    workspaceId: string;
  }): Promise<SignedPlaybackTarget> {
    const exp = Date.now() + input.expiresInSeconds * 1000;
    const token = this.signPayload({
      kind: 'playback',
      workspaceId: input.workspaceId,
      videoId: input.videoId,
      key: input.key,
      exp,
    });

    return {
      url: `/api/v1/storage/playback/${encodeURIComponent(token)}`,
      expiresAt: new Date(exp).toISOString(),
    };
  }
}
