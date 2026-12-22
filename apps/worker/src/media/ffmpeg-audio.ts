import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '@retake/domain';

const MAX_STDOUT_BYTES = 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
const DEFAULT_MAX_WAV_BYTES = 200 * 1024 * 1024;

export interface AudioStreamInspection {
  hasAudio: boolean;
  audioStreamIndex: number | null;
  audioOffsetMs: number;
  durationMs: number;
  codecName: string | null;
}

export interface WavSilenceMetrics {
  sampleCount: number;
  rmsDb: number;
  isDigitalSilence: boolean;
}

export interface WavAudioChunk {
  filePath: string;
  chunkOffsetMs: number;
  durationMs: number;
}

interface ProbeStream {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  start_time?: string;
  duration?: string;
  channels?: number;
  disposition?: {
    default?: number;
  };
}

interface ProbeOutput {
  format?: {
    start_time?: string;
    duration?: string;
  };
  streams?: ProbeStream[];
}

export async function execMediaBinary(params: {
  binPath: string;
  args: string[];
  timeoutMs: number;
  errorLabel: string;
}): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(params.binPath, params.args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutBytes = 0;
    let stderrBytes = 0;
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;

    const finishError = (err: AppError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finishError(
        new AppError({
          code: 'MEDIA_TIMEOUT',
          statusCode: 504,
          message: `${params.errorLabel} timed out while inspecting media.`,
          retryable: true,
        })
      );
    }, params.timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > MAX_STDOUT_BYTES) {
        child.kill('SIGKILL');
        finishError(
          AppError.unprocessable(
            'MEDIA_PROCESSING_FAILED',
            `${params.errorLabel} output exceeded memory bounds.`
          )
        );
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes <= MAX_STDERR_BYTES) {
        stderrChunks.push(chunk);
      }
    });

    child.on('error', (err) => {
      finishError(
        new AppError({
          code: 'MEDIA_PROCESSING_FAILED',
          statusCode: 500,
          message: `Failed to execute ${params.binPath}: ${err.message}`,
          retryable: false,
          cause: err,
        })
      );
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);

      if (code !== 0) {
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').slice(0, 300);
        reject(
          AppError.unprocessable(
            'MEDIA_PROCESSING_FAILED',
            `${params.errorLabel} failed (${code}): ${stderrText || 'media error'}`
          )
        );
        return;
      }

      resolve(Buffer.concat(stdoutChunks).toString('utf8'));
    });
  });
}

export async function inspectAudioStreamForMp4(params: {
  filePath: string;
  ffprobePath?: string;
  timeoutMs?: number;
}): Promise<AudioStreamInspection> {
  const stdout = await execMediaBinary({
    binPath: params.ffprobePath ?? 'ffprobe',
    args: [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_format',
      '-show_streams',
      params.filePath,
    ],
    timeoutMs: params.timeoutMs ?? 15_000,
    errorLabel: 'FFprobe audio inspection',
  });

  let parsed: ProbeOutput;
  try {
    parsed = JSON.parse(stdout) as ProbeOutput;
  } catch (err) {
    throw new AppError({
      code: 'MEDIA_PROCESSING_FAILED',
      statusCode: 422,
      message: 'Could not parse FFprobe audio inspection metadata.',
      cause: err,
    });
  }

  const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
  const videoStream = streams.find((s) => s.codec_type === 'video');
  const audioStreams = streams.filter((s) => s.codec_type === 'audio');

  const rawDurationSec = Number(
    parsed.format?.duration ?? videoStream?.duration ?? audioStreams[0]?.duration ?? '0'
  );
  const durationMs =
    Number.isFinite(rawDurationSec) && rawDurationSec > 0
      ? Math.round(rawDurationSec * 1000)
      : 0;

  if (audioStreams.length === 0) {
    return {
      hasAudio: false,
      audioStreamIndex: null,
      audioOffsetMs: 0,
      durationMs,
      codecName: null,
    };
  }

  // Prefer default-disposition audio stream, else first audio stream with channels > 0.
  let chosenAudioPos = audioStreams.findIndex((s) => s.disposition?.default === 1);
  if (chosenAudioPos === -1) {
    chosenAudioPos = audioStreams.findIndex((s) => (s.channels ?? 0) > 0);
  }
  if (chosenAudioPos === -1) {
    chosenAudioPos = 0;
  }

  const chosenAudio = audioStreams[chosenAudioPos]!;
  const videoStartSec = Number(videoStream?.start_time ?? parsed.format?.start_time ?? '0');
  const audioStartSec = Number(chosenAudio.start_time ?? '0');

  const audioOffsetMs =
    Number.isFinite(audioStartSec) && Number.isFinite(videoStartSec)
      ? Math.max(0, Math.round((audioStartSec - videoStartSec) * 1000))
      : 0;

  return {
    hasAudio: true,
    audioStreamIndex: chosenAudioPos,
    audioOffsetMs,
    durationMs,
    codecName: chosenAudio.codec_name?.trim().toLowerCase() ?? null,
  };
}

export async function extractMonoWavFromMp4(params: {
  inputPath: string;
  outputPath: string;
  audioStreamIndex: number;
  ffmpegPath?: string;
  timeoutMs?: number;
  maxOutputBytes?: number;
}): Promise<{ wavPath: string; sizeBytes: number }> {
  await execMediaBinary({
    binPath: params.ffmpegPath ?? 'ffmpeg',
    args: [
      '-nostdin',
      '-y',
      '-v',
      'error',
      '-i',
      params.inputPath,
      '-map',
      `0:a:${params.audioStreamIndex}`,
      '-vn',
      '-ac',
      '1',
      '-ar',
      '16000',
      '-c:a',
      'pcm_s16le',
      params.outputPath,
    ],
    timeoutMs: params.timeoutMs ?? 60_000,
    errorLabel: 'FFmpeg audio extraction',
  });

  const stat = await fs.stat(params.outputPath);
  const maxBytes = params.maxOutputBytes ?? DEFAULT_MAX_WAV_BYTES;
  if (stat.size <= 44 || stat.size > maxBytes) {
    throw AppError.unprocessable(
      'MEDIA_PROCESSING_FAILED',
      stat.size <= 44
        ? 'Extracted audio track is empty.'
        : 'Extracted audio file exceeded worker disk limit.'
    );
  }

  return { wavPath: params.outputPath, sizeBytes: stat.size };
}

function locateWavDataChunk(buf: Buffer): { dataOffset: number; dataLength: number } {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF') {
    return { dataOffset: Math.min(44, buf.length), dataLength: Math.max(0, buf.length - 44) };
  }

  let offset = 12;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    if (chunkId === 'data') {
      const dataOffset = offset + 8;
      const dataLength = Math.min(chunkSize, buf.length - dataOffset);
      return { dataOffset, dataLength };
    }
    offset += 8 + chunkSize + (chunkSize % 2);
  }

  return { dataOffset: Math.min(44, buf.length), dataLength: Math.max(0, buf.length - 44) };
}

export async function computeWavSilenceMetrics(wavPath: string): Promise<WavSilenceMetrics> {
  const buf = await fs.readFile(wavPath);
  const { dataOffset, dataLength } = locateWavDataChunk(buf);
  const sampleCount = Math.floor(dataLength / 2);

  if (sampleCount <= 0) {
    return { sampleCount: 0, rmsDb: -Infinity, isDigitalSilence: true };
  }

  let sumSquares = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = buf.readInt16LE(dataOffset + i * 2) / 32768;
    sumSquares += sample * sample;
  }

  const rms = Math.sqrt(sumSquares / sampleCount);
  const rmsDb = rms > 0 ? 20 * Math.log10(rms) : -Infinity;

  return {
    sampleCount,
    rmsDb,
    isDigitalSilence: !Number.isFinite(rmsDb) || rmsDb <= -68,
  };
}

export async function splitWavIntoOverlappingChunks(params: {
  wavPath: string;
  outputDir: string;
  maxChunkBytes: number;
  chunkDurationSec: number;
  overlapSec: number;
  ffmpegPath?: string;
  timeoutMs?: number;
}): Promise<WavAudioChunk[]> {
  const bufStat = await fs.stat(params.wavPath);
  const fullBytes = bufStat.size;

  // 16 kHz * 1 channel * 2 bytes/sample = 32,000 bytes/sec
  const pcmDataBytes = Math.max(0, fullBytes - 44);
  const totalDurationSec = pcmDataBytes / 32_000;

  if (fullBytes <= params.maxChunkBytes || totalDurationSec <= params.chunkDurationSec) {
    return [
      {
        filePath: params.wavPath,
        chunkOffsetMs: 0,
        durationMs: Math.max(0, Math.round(totalDurationSec * 1000)),
      },
    ];
  }

  const safeChunkSec = Math.max(1, params.chunkDurationSec);
  const safeOverlapSec = Math.min(Math.max(0, params.overlapSec), Math.max(0, safeChunkSec - 0.25));
  const stepSec = Math.max(0.5, safeChunkSec - safeOverlapSec);

  const chunks: WavAudioChunk[] = [];
  let startSec = 0;
  let chunkIndex = 0;

  while (startSec < totalDurationSec - 0.05) {
    const remaining = totalDurationSec - startSec;
    const lenSec = Math.min(safeChunkSec, remaining);
    const outPath = path.join(params.outputDir, `chunk-${chunkIndex}.wav`);

    await execMediaBinary({
      binPath: params.ffmpegPath ?? 'ffmpeg',
      args: [
        '-nostdin',
        '-y',
        '-v',
        'error',
        '-ss',
        startSec.toFixed(3),
        '-t',
        lenSec.toFixed(3),
        '-i',
        params.wavPath,
        '-acodec',
        'copy',
        outPath,
      ],
      timeoutMs: params.timeoutMs ?? 60_000,
      errorLabel: 'FFmpeg WAV chunk split',
    });

    chunks.push({
      filePath: outPath,
      chunkOffsetMs: Math.round(startSec * 1000),
      durationMs: Math.round(lenSec * 1000),
    });

    if (startSec + lenSec >= totalDurationSec - 0.05) {
      break;
    }

    startSec += stepSec;
    chunkIndex += 1;
  }

  return chunks;
}
