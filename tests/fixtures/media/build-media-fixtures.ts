import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

async function runFfmpeg(args: string[]): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn('ffmpeg', ['-y', '-nostdin', '-v', 'error', ...args], {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const stderrChunks: Buffer[] = [];
    child.stderr.on('data', (chunk: Buffer) => stderrChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          `ffmpeg exited with code ${code}: ${Buffer.concat(stderrChunks).toString('utf8')}`
        )
      );
    });
  });
}

export async function generateMp4Buffer(options: {
  width: number;
  height: number;
  durationSec?: number;
  includeAudio?: boolean;
  videoCodec?: 'libx264' | 'libvpx-vp9' | 'mpeg4';
  audioCodec?: 'aac' | 'libopus';
}): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-mp4-fixture-'));
  const outPath = path.join(dir, 'sample.mp4');
  const dur = String(options.durationSec ?? 2);
  const codec = options.videoCodec ?? 'libx264';

  const args: string[] = [
    '-f',
    'lavfi',
    '-i',
    `color=c=#0066CC:s=${options.width}x${options.height}:d=${dur}:r=24`,
  ];

  if (options.includeAudio) {
    args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${dur}`);
  }

  args.push('-c:v', codec, '-pix_fmt', 'yuv420p');
  if (codec === 'libvpx-vp9') {
    args.push('-deadline', 'realtime', '-cpu-used', '8');
  }

  if (options.includeAudio) {
    args.push('-c:a', options.audioCodec ?? 'aac', '-b:a', '64k');
  } else {
    args.push('-an');
  }

  args.push('-movflags', '+faststart', outPath);

  try {
    await runFfmpeg(args);
    return await fs.readFile(outPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function generateDelayedAudioMp4Buffer(options: {
  width: number;
  height: number;
  videoDurationSec: number;
  audioDelaySec: number;
  audioDurationSec: number;
}): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-mp4-delay-'));
  const outPath = path.join(dir, 'delayed.mp4');

  const args: string[] = [
    '-f',
    'lavfi',
    '-i',
    `color=c=#0066CC:s=${options.width}x${options.height}:d=${options.videoDurationSec}:r=24`,
    '-itsoffset',
    String(options.audioDelaySec),
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${options.audioDurationSec}`,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-movflags',
    '+faststart',
    outPath,
  ];

  try {
    await runFfmpeg(args);
    return await fs.readFile(outPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function generateDigitalSilenceAudioMp4Buffer(options: {
  width: number;
  height: number;
  durationSec: number;
}): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-mp4-silence-'));
  const outPath = path.join(dir, 'silent-audio.mp4');

  const args: string[] = [
    '-f',
    'lavfi',
    '-i',
    `color=c=#1D1D1F:s=${options.width}x${options.height}:d=${options.durationSec}:r=24`,
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=44100:cl=mono:d=${options.durationSec}`,
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-movflags',
    '+faststart',
    outPath,
  ];

  try {
    await runFfmpeg(args);
    return await fs.readFile(outPath);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function createCorruptMp4Buffer(): Buffer {
  const header = Buffer.from([
    0x00, 0x00, 0x00, 0x18,
    0x66, 0x74, 0x79, 0x70, // ftyp
    0x6d, 0x70, 0x34, 0x32, // mp42
    0x00, 0x00, 0x00, 0x00,
  ]);
  const garbage = Buffer.from('CORRUPTED_MOOV_ATOM_PAYLOAD_DATA_1234567890', 'ascii');
  return Buffer.concat([header, garbage]);
}
