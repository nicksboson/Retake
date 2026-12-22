import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { VIDEO_MAX_DURATION_MS, VIDEO_MAX_FILE_BYTES } from '@retake/contracts';
import {
  AppError,
  AuditRepository,
  JobRepository,
  probeMp4FileWithFfprobe,
  runWithOptionalTransaction,
  VideoRepository,
  type StorageAdapter,
} from '@retake/domain';
import { UnrecoverableError } from 'bullmq';

export interface ValidateVideoJobPayload {
  jobId: string;
  workspaceId: string;
  videoId: string;
}

export async function processValidateVideoJob(params: {
  payload: ValidateVideoJobPayload;
  attempt: number;
  storage: StorageAdapter;
  ffprobePath?: string;
  ffprobeTimeoutMs?: number;
  maxFileBytes?: number;
  maxDurationMs?: number;
  videoRepo?: VideoRepository;
  jobRepo?: JobRepository;
  auditRepo?: AuditRepository;
}): Promise<{ ready: boolean }> {
  const videoRepo = params.videoRepo ?? new VideoRepository();
  const jobRepo = params.jobRepo ?? new JobRepository();
  const auditRepo = params.auditRepo ?? new AuditRepository();
  const maxFileBytes = params.maxFileBytes ?? VIDEO_MAX_FILE_BYTES;
  const maxDurationMs = params.maxDurationMs ?? VIDEO_MAX_DURATION_MS;

  const { jobId, workspaceId, videoId } = params.payload;
  const existingJob = await jobRepo.findByIdInWorkspace(workspaceId, jobId);
  if (!existingJob || existingJob.state === 'cancelled' || existingJob.state === 'succeeded') {
    return { ready: false };
  }

  const video = await videoRepo.findByIdInWorkspace(workspaceId, videoId);
  if (!video) {
    await jobRepo.markCancelled(jobId, 'Video version not found');
    return { ready: false };
  }

  if (video.processingState === 'ready') {
    await jobRepo.markSucceeded(jobId, { stepLabel: 'Video already verified' });
    return { ready: true };
  }

  if (video.processingState === 'failed' || video.processingState === 'expired') {
    await jobRepo.markCancelled(jobId, 'Video version is no longer pending validation');
    return { ready: false };
  }

  await jobRepo.markRunning(jobId, params.attempt, 'Verifying video format and metadata');

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-probe-'));
  const localPath = path.join(tempDir, 'source.mp4');

  try {
    const head = await params.storage.headObject(video.storageKey);
    if (!head.exists) {
      throw AppError.unprocessable(
        'VIDEO_OBJECT_MISSING',
        'The uploaded video file was not found in private storage. Please upload again.'
      );
    }

    if (head.sizeBytes <= 0) {
      throw AppError.unprocessable('VIDEO_CORRUPT', 'Uploaded video object is empty.');
    }

    if (head.sizeBytes > maxFileBytes) {
      throw AppError.payloadTooLarge(
        'VIDEO_FILE_TOO_LARGE',
        'Uploaded video exceeds the maximum allowed byte size.'
      );
    }

    if (head.sizeBytes !== video.declaredSizeBytes) {
      throw AppError.unprocessable(
        'VIDEO_SIZE_MISMATCH',
        `Uploaded file size (${head.sizeBytes} bytes) does not match the declared upload size (${video.declaredSizeBytes} bytes).`
      );
    }

    const downloaded = await params.storage.downloadToFile(video.storageKey, localPath);

    if (downloaded.sizeBytes !== video.declaredSizeBytes) {
      throw AppError.unprocessable(
        'VIDEO_SIZE_MISMATCH',
        'Downloaded object size did not match the declared upload size.'
      );
    }

    if (video.expectedSha256 && downloaded.sha256 !== video.expectedSha256.toLowerCase()) {
      throw AppError.unprocessable(
        'VIDEO_CHECKSUM_MISMATCH',
        'Uploaded video checksum does not match expected digest.'
      );
    }

    const metadata = await probeMp4FileWithFfprobe({
      filePath: localPath,
      ...(params.ffprobePath ? { ffprobePath: params.ffprobePath } : {}),
      ...(params.ffprobeTimeoutMs ? { timeoutMs: params.ffprobeTimeoutMs } : {}),
      maxDurationMs,
    });

    await runWithOptionalTransaction(async (session) => {
      const updated = await videoRepo.markReadyImmutable(
        {
          workspaceId,
          videoId: video._id,
          actualSizeBytes: downloaded.sizeBytes,
          sha256: downloaded.sha256,
          objectEtag: head.etag,
          objectVersionId: head.versionId,
          metadata,
        },
        session
      );

      if (!updated) {
        throw AppError.conflict(
          'VIDEO_ALREADY_VALIDATED',
          'Video state changed concurrently and could not be finalized.'
        );
      }

      await jobRepo.markSucceeded(
        jobId,
        { stepLabel: 'Video verified and ready' },
        session
      );

      await auditRepo.record(
        {
          workspaceId,
          actorId: video.createdBy,
          action: 'video.validated',
          resourceType: 'video_version',
          resourceId: video._id,
          metadata: {
            version: video.version,
            durationMs: metadata.durationMs,
            orientation: metadata.orientation,
            hasAudio: metadata.hasAudio,
          },
        },
        session
      );
    });

    return { ready: true };
  } catch (err) {
    const appErr = err instanceof AppError ? err : null;
    const isRetryable = appErr ? appErr.retryable : true;
    const failureCode = appErr ? appErr.code : 'INTERNAL_ERROR';
    const failureMessage =
      err instanceof Error ? err.message : 'Failed to validate uploaded video.';

    const canRetryMore = isRetryable && params.attempt < existingJob.maxAttempts;
    if (canRetryMore) {
      await jobRepo.markRunning(
        jobId,
        params.attempt,
        `Temporary verification issue (${failureCode}); retrying`
      );
      throw err;
    }

    await videoRepo.markFailed({
      workspaceId,
      videoId: video._id,
      failureCode,
      failureMessage,
    });

    await jobRepo.markFailed(jobId, {
      failureCode,
      failureMessage,
      retryable: isRetryable,
      attempts: params.attempt,
      stepLabel: 'Video verification failed',
    });

    if (!isRetryable) {
      await params.storage.deleteObject(video.storageKey).catch(() => undefined);
      throw new UnrecoverableError(failureMessage);
    }

    throw err;
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
