import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { StorageAdapter } from '@retake/domain';

async function generatePlayableSampleMp4(ffmpegPath: string): Promise<Buffer> {
  const tempFile = path.join(os.tmpdir(), `retake_sample_${Date.now()}.mp4`);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(
        ffmpegPath,
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=#14171c:s=360x640:r=15:d=30',
          '-f',
          'lavfi',
          '-i',
          'anullsrc=r=44100:cl=mono',
          '-t',
          '30',
          '-c:v',
          'libx264',
          '-preset',
          'ultrafast',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-movflags',
          '+faststart',
          tempFile,
        ],
        { shell: false }
      );
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error('Sample MP4 generation timed out.'));
      }, 15_000);

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited with code ${code ?? -1}`));
      });
    });

    return await fs.readFile(tempFile);
  } finally {
    await fs.rm(tempFile, { force: true }).catch(() => undefined);
  }
}

export async function ensureSampleClipInStorage(
  storage: StorageAdapter,
  videoId: string,
  workspaceId: string
): Promise<void> {
  const { VideoVersionModel } = await import('@retake/domain');
  const video = await VideoVersionModel.findOne({ _id: videoId, workspaceId }).lean();
  if (!video) return;

  const existing = await storage.headObject(video.storageKey).catch(() => null);
  if (existing && existing.exists && existing.sizeBytes > 0) {
    return;
  }

  const ffmpegPath = process.env['FFMPEG_PATH'] || 'ffmpeg';
  try {
    const buf = await generatePlayableSampleMp4(ffmpegPath);
    await storage.putObject({
      key: video.storageKey,
      body: buf,
      contentType: 'video/mp4',
    });
    await VideoVersionModel.updateOne(
      { _id: video._id, workspaceId },
      { $set: { actualSizeBytes: buf.byteLength, declaredSizeBytes: buf.byteLength } }
    );
  } catch {
    // Graceful fallback if ffmpeg is unavailable in minimal test environments.
  }
}
