import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { VideoMetadataDto, VideoOrientation } from '@retake/contracts';
import {
  VIDEO_MAX_DURATION_MS,
  VIDEO_MAX_FILE_BYTES,
} from '@retake/contracts';
import { AppError } from '../errors/app-error';
import { normalizeMimeType } from './brief-validation';

export const SUPPORTED_MP4_VIDEO_CODECS = new Set(['h264', 'vp9', 'av1']);
export const SUPPORTED_MP4_AUDIO_CODECS = new Set(['aac', 'opus', 'mp3']);

export function validateVideoUploadInit(
  input: {
    filename: string;
    contentType: string;
    declaredSizeBytes: number;
  },
  maxFileBytes = VIDEO_MAX_FILE_BYTES
): { safeFilename: string; normalizedMime: string } {
  const ext = path.extname(input.filename).toLowerCase();
  const normalizedMime = normalizeMimeType(input.contentType);

  if (ext !== '.mp4' || normalizedMime !== 'video/mp4') {
    throw AppError.unsupportedMedia(
      'VIDEO_UNSUPPORTED_FORMAT',
      'Only MP4 videos (video/mp4 with H.264, VP9, or AV1 video and optional AAC/Opus/MP3 audio) are supported.'
    );
  }

  if (input.declaredSizeBytes <= 0) {
    throw AppError.unprocessable('VIDEO_CORRUPT', 'Video file cannot be empty.');
  }

  if (input.declaredSizeBytes > maxFileBytes) {
    const maxMb = Math.round((maxFileBytes / (1024 * 1024)) * 10) / 10;
    throw AppError.payloadTooLarge(
      'VIDEO_FILE_TOO_LARGE',
      `Video file exceeds the ${maxMb} MB upload limit. Export an MP4 under ${maxMb} MB.`
    );
  }

  const basename = path.basename(input.filename).replace(/[^\w.\-() ]+/g, '_').trim();
  const safeFilename = basename.length > 0 ? basename.slice(0, 180) : 'creator-cut.mp4';
  return { safeFilename, normalizedMime };
}

export async function assertMp4ContainerSignature(filePath: string): Promise<void> {
  const handle = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(16);
    const { bytesRead } = await handle.read(header, 0, 16, 0);
    if (bytesRead < 12 || header.subarray(4, 8).toString('ascii') !== 'ftyp') {
      throw AppError.unprocessable(
        'VIDEO_CORRUPT',
        'Uploaded file does not have a valid MP4 container header.'
      );
    }
  } finally {
    await handle.close();
  }
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  bit_rate?: string;
  sample_rate?: string;
  channels?: number;
  tags?: Record<string, string>;
  side_data_list?: Array<{ side_data_type?: string; rotation?: number }>;
}

interface FfprobeOutput {
  format?: {
    format_name?: string;
    duration?: string;
    bit_rate?: string;
  };
  streams?: FfprobeStream[];
}

function parseFrameRate(raw?: string): number | null {
  if (!raw) return null;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
      return Math.round((num / den) * 1000) / 1000;
    }
    return null;
  }
  const single = Number(raw);
  return Number.isFinite(single) && single > 0 ? single : null;
}

function extractRotation(stream: FfprobeStream): number {
  const tagRotate = stream.tags?.['rotate'];
  let rawRotation = 0;

  if (tagRotate !== undefined && !Number.isNaN(Number(tagRotate))) {
    rawRotation = Number(tagRotate);
  } else if (Array.isArray(stream.side_data_list)) {
    const displayMatrix = stream.side_data_list.find(
      (sd) => typeof sd.rotation === 'number' && Number.isFinite(sd.rotation)
    );
    if (displayMatrix && typeof displayMatrix.rotation === 'number') {
      rawRotation = displayMatrix.rotation;
    }
  }

  const normalized = ((Math.round(rawRotation) % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

export function parseFfprobeJson(
  rawJson: string,
  maxDurationMs = VIDEO_MAX_DURATION_MS
): VideoMetadataDto {
  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(rawJson) as FfprobeOutput;
  } catch (err) {
    throw new AppError({
      code: 'VIDEO_CORRUPT',
      statusCode: 422,
      message: 'Could not inspect video metadata because the MP4 file appears corrupted.',
      cause: err,
    });
  }

  const formatName = parsed.format?.format_name ?? '';
  if (!formatName.includes('mp4') && !formatName.includes('mov')) {
    throw AppError.unprocessable(
      'VIDEO_UNSUPPORTED_FORMAT',
      `Unsupported container format (${formatName || 'unknown'}). Upload a standard MP4 file.`
    );
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  if (!videoStream) {
    throw AppError.unprocessable(
      'VIDEO_NO_VIDEO_STREAM',
      'No video track was found in this MP4 file.'
    );
  }

  const normalizedVideoCodec = videoStream.codec_name?.trim().toLowerCase() ?? '';
  if (!SUPPORTED_MP4_VIDEO_CODECS.has(normalizedVideoCodec)) {
    throw AppError.unprocessable(
      'VIDEO_UNSUPPORTED_CODEC',
      `Unsupported video codec "${videoStream.codec_name ?? 'unknown'}". Supported MP4 video codecs are H.264, VP9, and AV1.`
    );
  }

  const audioStream = streams.find((s) => s.codec_type === 'audio');
  const normalizedAudioCodec = audioStream?.codec_name?.trim().toLowerCase() ?? null;
  if (audioStream && (!normalizedAudioCodec || !SUPPORTED_MP4_AUDIO_CODECS.has(normalizedAudioCodec))) {
    throw AppError.unprocessable(
      'VIDEO_UNSUPPORTED_CODEC',
      `Unsupported audio codec "${audioStream.codec_name ?? 'unknown'}". Supported MP4 audio codecs are AAC, Opus, MP3, or no audio track.`
    );
  }

  const rawDurationSec = Number(parsed.format?.duration ?? videoStream.duration ?? '0');
  if (!Number.isFinite(rawDurationSec) || rawDurationSec <= 0) {
    throw AppError.unprocessable(
      'VIDEO_CORRUPT',
      'Could not determine a valid positive duration for this MP4 video.'
    );
  }

  const durationMs = Math.round(rawDurationSec * 1000);
  if (durationMs > maxDurationMs) {
    const maxSec = Math.round(maxDurationMs / 1000);
    throw AppError.unprocessable(
      'VIDEO_TOO_LONG',
      `This video is ${Math.round(durationMs / 1000)}s long, exceeding the ${maxSec}s limit.`
    );
  }

  const codedWidth = videoStream.width ?? 0;
  const codedHeight = videoStream.height ?? 0;
  if (codedWidth <= 0 || codedHeight <= 0) {
    throw AppError.unprocessable(
      'VIDEO_CORRUPT',
      'Could not read valid pixel dimensions from the MP4 video stream.'
    );
  }

  const rotation = extractRotation(videoStream);
  const isQuarterTurn = rotation === 90 || rotation === 270;
  const displayWidth = isQuarterTurn ? codedHeight : codedWidth;
  const displayHeight = isQuarterTurn ? codedWidth : codedHeight;

  const orientation: VideoOrientation =
    displayHeight > displayWidth
      ? 'portrait'
      : displayWidth > displayHeight
        ? 'landscape'
        : 'square';

  const fps =
    parseFrameRate(videoStream.avg_frame_rate) ?? parseFrameRate(videoStream.r_frame_rate);
  const rawBitrate = Number(parsed.format?.bit_rate ?? videoStream.bit_rate ?? '0');
  const bitrateBps = Number.isFinite(rawBitrate) && rawBitrate > 0 ? Math.round(rawBitrate) : null;

  const rawSampleRate = audioStream?.sample_rate ? Number(audioStream.sample_rate) : NaN;
  const audioSampleRateHz =
    Number.isFinite(rawSampleRate) && rawSampleRate > 0 ? Math.round(rawSampleRate) : null;

  return {
    containerFormat: formatName,
    videoCodec: normalizedVideoCodec,
    audioCodec: normalizedAudioCodec,
    hasAudio: Boolean(audioStream),
    durationMs,
    codedWidth,
    codedHeight,
    displayWidth,
    displayHeight,
    rotation,
    orientation,
    fps,
    bitrateBps,
    audioSampleRateHz,
    audioChannels: audioStream?.channels ?? null,
  };
}

export async function probeMp4FileWithFfprobe(params: {
  filePath: string;
  ffprobePath?: string;
  timeoutMs?: number;
  maxDurationMs?: number;
}): Promise<VideoMetadataDto> {
  await assertMp4ContainerSignature(params.filePath);

  const ffprobeBin = params.ffprobePath ?? 'ffprobe';
  const timeoutMs = params.timeoutMs ?? 15_000;
  const maxStdoutBytes = 1024 * 1024;

  const stdout = await new Promise<string>((resolve, reject) => {
    const child = spawn(
      ffprobeBin,
      [
        '-v',
        'error',
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        params.filePath,
      ],
      {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let outLen = 0;
    let settled = false;

    const finishErr = (err: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      reject(err);
    };

    const timer = setTimeout(() => {
      finishErr(
        new AppError({
          code: 'VIDEO_CORRUPT',
          statusCode: 422,
          message: 'Inspecting this MP4 video timed out.',
          retryable: true,
        })
      );
    }, timeoutMs);
    timer.unref();

    child.stdout.on('data', (chunk: Buffer) => {
      outLen += chunk.length;
      if (outLen > maxStdoutBytes) {
        finishErr(
          AppError.unprocessable(
            'VIDEO_CORRUPT',
            'Video metadata output exceeded safe size limits.'
          )
        );
        return;
      }
      outChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      if (errChunks.reduce((s, b) => s + b.length, 0) < 16_384) {
        errChunks.push(chunk);
      }
    });

    child.on('error', (err) => {
      finishErr(
        new AppError({
          code: 'INTERNAL_ERROR',
          statusCode: 500,
          message: 'FFprobe binary failed to execute.',
          retryable: true,
          cause: err,
        })
      );
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(
          AppError.unprocessable(
            'VIDEO_CORRUPT',
            'Could not read MP4 streams because the file appears corrupted or unsupported.'
          )
        );
        return;
      }
      resolve(Buffer.concat(outChunks).toString('utf8'));
    });
  });

  return parseFfprobeJson(stdout, params.maxDurationMs);
}
