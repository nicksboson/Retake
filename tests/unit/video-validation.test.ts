import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { VIDEO_MAX_FILE_BYTES } from '@retake/contracts';
import {
  AppError,
  LocalPrivateStorageAdapter,
  parseFfprobeJson,
  probeMp4FileWithFfprobe,
  validateVideoUploadInit,
} from '@retake/domain';
import {
  createCorruptMp4Buffer,
  generateMp4Buffer,
} from '../fixtures/media/build-media-fixtures';

describe('Stage 3 video validation & FFprobe policies', () => {
  it('validates MP4 init inputs and rejects invalid extensions, MIME types, and oversized files', () => {
    const valid = validateVideoUploadInit({
      filename: 'creator-cut.mp4',
      contentType: 'video/mp4',
      declaredSizeBytes: 1024 * 1024,
    });
    expect(valid.normalizedMime).toBe('video/mp4');

    expect(() =>
      validateVideoUploadInit({
        filename: 'creator-cut.mov',
        contentType: 'video/quicktime',
        declaredSizeBytes: 1024,
      })
    ).toThrow(AppError);

    try {
      validateVideoUploadInit({
        filename: 'huge.mp4',
        contentType: 'video/mp4',
        declaredSizeBytes: VIDEO_MAX_FILE_BYTES + 1,
      });
    } catch (err) {
      expect((err as AppError).statusCode).toBe(413);
      expect((err as AppError).code).toBe('VIDEO_FILE_TOO_LARGE');
    }
  });

  it('parses portrait Display Matrix rotation, silent video, and square dimensions from FFprobe JSON', () => {
    const rotatedPortraitJson = JSON.stringify({
      format: { format_name: 'mov,mp4,m4a,3gp,3g2,mj2', duration: '12.500', bit_rate: '1500000' },
      streams: [
        {
          codec_type: 'video',
          codec_name: 'h264',
          width: 1920,
          height: 1080,
          avg_frame_rate: '30000/1001',
          side_data_list: [{ side_data_type: 'Display Matrix', rotation: -90 }],
        },
      ],
    });

    const meta = parseFfprobeJson(rotatedPortraitJson);
    expect(meta.orientation).toBe('portrait');
    expect(meta.rotation).toBe(270);
    expect(meta.codedWidth).toBe(1920);
    expect(meta.codedHeight).toBe(1080);
    expect(meta.displayWidth).toBe(1080);
    expect(meta.displayHeight).toBe(1920);
    expect(meta.hasAudio).toBe(false);
    expect(meta.audioCodec).toBeNull();
    expect(meta.durationMs).toBe(12500);

    const squareJson = JSON.stringify({
      format: { format_name: 'mp4', duration: '30.0' },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1080, height: 1080 },
        { codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
      ],
    });
    const sq = parseFfprobeJson(squareJson);
    expect(sq.orientation).toBe('square');
    expect(sq.hasAudio).toBe(true);
    expect(sq.audioCodec).toBe('aac');
  });

  it('accepts modern MP4 codecs (vp9/av1 + opus/mp3) and rejects unsupported codecs and durations exceeding 3 minutes', () => {
    const vp9OpusJson = JSON.stringify({
      format: { format_name: 'mp4', duration: '15.0' },
      streams: [
        { codec_type: 'video', codec_name: 'vp9', width: 720, height: 1280 },
        { codec_type: 'audio', codec_name: 'opus', sample_rate: '48000', channels: 2 },
      ],
    });
    const vp9Meta = parseFfprobeJson(vp9OpusJson);
    expect(vp9Meta.videoCodec).toBe('vp9');
    expect(vp9Meta.audioCodec).toBe('opus');
    expect(vp9Meta.orientation).toBe('portrait');

    const av1Mp3Json = JSON.stringify({
      format: { format_name: 'mp4', duration: '20.0' },
      streams: [
        { codec_type: 'video', codec_name: 'av1', width: 1280, height: 720 },
        { codec_type: 'audio', codec_name: 'mp3', sample_rate: '44100', channels: 2 },
      ],
    });
    const av1Meta = parseFfprobeJson(av1Mp3Json);
    expect(av1Meta.videoCodec).toBe('av1');
    expect(av1Meta.audioCodec).toBe('mp3');

    const badVideoCodec = JSON.stringify({
      format: { format_name: 'mp4', duration: '15.0' },
      streams: [{ codec_type: 'video', codec_name: 'mpeg2video', width: 1280, height: 720 }],
    });
    expect(() => parseFfprobeJson(badVideoCodec)).toThrow(
      expect.objectContaining({ code: 'VIDEO_UNSUPPORTED_CODEC' })
    );

    const badAudioCodec = JSON.stringify({
      format: { format_name: 'mp4', duration: '15.0' },
      streams: [
        { codec_type: 'video', codec_name: 'h264', width: 1280, height: 720 },
        { codec_type: 'audio', codec_name: 'ac3' },
      ],
    });
    expect(() => parseFfprobeJson(badAudioCodec)).toThrow(
      expect.objectContaining({ code: 'VIDEO_UNSUPPORTED_CODEC' })
    );

    const tooLong = JSON.stringify({
      format: { format_name: 'mp4', duration: '185.0' },
      streams: [{ codec_type: 'video', codec_name: 'h264', width: 1280, height: 720 }],
    });
    expect(() => parseFfprobeJson(tooLong)).toThrow(
      expect.objectContaining({ code: 'VIDEO_TOO_LONG' })
    );
  });

  it('runs real ffprobe on generated portrait VP9+Opus and H.264+AAC MP4s and rejects corrupt MP4 bytes', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-probe-unit-'));
    try {
      const portraitBuf = await generateMp4Buffer({
        width: 360,
        height: 640,
        durationSec: 2,
        includeAudio: true,
      });
      const portraitPath = path.join(dir, 'portrait.mp4');
      await fs.writeFile(portraitPath, portraitBuf);

      const meta = await probeMp4FileWithFfprobe({ filePath: portraitPath });
      expect(meta.videoCodec).toBe('h264');
      expect(meta.audioCodec).toBe('aac');
      expect(meta.hasAudio).toBe(true);
      expect(meta.orientation).toBe('portrait');
      expect(meta.displayWidth).toBe(360);
      expect(meta.displayHeight).toBe(640);
      expect(meta.durationMs).toBeGreaterThanOrEqual(1800);

      const vp9Buf = await generateMp4Buffer({
        width: 360,
        height: 640,
        durationSec: 1,
        includeAudio: true,
        videoCodec: 'libvpx-vp9',
        audioCodec: 'libopus',
      });
      const vp9Path = path.join(dir, 'portrait-vp9.mp4');
      await fs.writeFile(vp9Path, vp9Buf);

      const vp9Meta = await probeMp4FileWithFfprobe({ filePath: vp9Path });
      expect(vp9Meta.videoCodec).toBe('vp9');
      expect(vp9Meta.audioCodec).toBe('opus');
      expect(vp9Meta.hasAudio).toBe(true);
      expect(vp9Meta.orientation).toBe('portrait');

      const corruptPath = path.join(dir, 'corrupt.mp4');
      await fs.writeFile(corruptPath, createCorruptMp4Buffer());
      await expect(probeMp4FileWithFfprobe({ filePath: corruptPath })).rejects.toMatchObject({
        code: 'VIDEO_CORRUPT',
      });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('signs and verifies local storage tokens and rejects expired or tampered signatures', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-local-sign-'));
    try {
      const adapter = new LocalPrivateStorageAdapter(dir, 'test_secret_at_least_16_chars');
      const target = await adapter.createSignedUploadTarget({
        key: 'workspaces/ws_1/campaigns/cmp_1/videos/vid_1/v1/source.mp4',
        contentType: 'video/mp4',
        contentLength: 100,
        expiresInSeconds: 60,
        videoId: 'vid_1',
        workspaceId: 'ws_1',
      });

      const token = decodeURIComponent(target.url.split('/').pop()!);
      const verified = adapter.verifySignedToken(token, 'upload');
      expect(verified.videoId).toBe('vid_1');

      expect(() => adapter.verifySignedToken(`${token}tampered`, 'upload')).toThrow(
        expect.objectContaining({ code: 'STORAGE_TOKEN_INVALID' })
      );

      const expiredTarget = await adapter.createSignedPlaybackUrl({
        key: 'workspaces/ws_1/campaigns/cmp_1/videos/vid_1/v1/source.mp4',
        expiresInSeconds: -5,
        videoId: 'vid_1',
        workspaceId: 'ws_1',
      });
      const expiredToken = decodeURIComponent(expiredTarget.url.split('/').pop()!);
      expect(() => adapter.verifySignedToken(expiredToken, 'playback')).toThrow(
        expect.objectContaining({ code: 'STORAGE_TOKEN_EXPIRED' })
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('streams multi-megabyte uploads across backpressure cycles without leaking WriteStream listeners', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-local-stream-'));
    const warnings: Error[] = [];
    const onWarning = (warning: Error) => {
      warnings.push(warning);
    };
    process.on('warning', onWarning);

    try {
      const adapter = new LocalPrivateStorageAdapter(dir, 'test_secret_at_least_16_chars');
      const key = 'workspaces/ws_1/campaigns/cmp_1/videos/vid_1/v1/source.mp4';
      // 40 chunks * 64 KB = 2.56 MB forces repeated WriteStream drain cycles (default highWaterMark 16 KB)
      const chunk = Buffer.alloc(64 * 1024, 0x41);
      const chunks = Array.from({ length: 40 }, () => chunk);
      const expectedHash = crypto
        .createHash('sha256')
        .update(Buffer.concat(chunks))
        .digest('hex');

      const stored = await adapter.putObjectFromStream(
        key,
        Readable.from(chunks),
        10 * 1024 * 1024
      );
      expect(stored.sizeBytes).toBe(40 * 64 * 1024);
      expect(stored.sha256).toBe(expectedHash);

      const downloadedPath = path.join(dir, 'downloaded.mp4');
      const downloaded = await adapter.downloadToFile(key, downloadedPath);
      expect(downloaded.sizeBytes).toBe(stored.sizeBytes);
      expect(downloaded.sha256).toBe(expectedHash);

      expect(
        warnings.filter((w) => w.name === 'MaxListenersExceededWarning')
      ).toHaveLength(0);
    } finally {
      process.off('warning', onWarning);
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
