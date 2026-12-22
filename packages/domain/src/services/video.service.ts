import type {
  CompleteVideoUploadInput,
  CompleteVideoUploadResponse,
  InitVideoUploadInput,
  InitVideoUploadResponse,
  VideoPlaybackResponse,
  VideoVersionDto,
} from '@retake/contracts';
import {
  CompleteVideoUploadInputSchema,
  InitVideoUploadInputSchema,
  VIDEO_MAX_FILE_BYTES,
} from '@retake/contracts';
import { runWithOptionalTransaction } from '../db/connection';
import { AppError } from '../errors/app-error';
import { createId } from '../ids/id-generator';
import type { JobRecordDoc } from '../models/job-record.model';
import type { VideoVersionDoc } from '../models/video-version.model';
import { validateVideoUploadInit } from '../policies/video-validation';
import { AuditRepository } from '../repositories/audit.repository';
import { CampaignRepository } from '../repositories/campaign.repository';
import { JobRepository } from '../repositories/job.repository';
import { VideoRepository } from '../repositories/video.repository';
import type { StorageAdapter } from '../storage/storage-adapter';
import { toJobDto } from './job.service';

export function toVideoVersionDto(doc: VideoVersionDoc): VideoVersionDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    campaignId: doc.campaignId,
    version: doc.version,
    originalFilename: doc.originalFilename,
    mimeType: doc.mimeType,
    declaredSizeBytes: doc.declaredSizeBytes,
    actualSizeBytes: doc.actualSizeBytes,
    sha256: doc.sha256,
    processingState: doc.processingState,
    failureCode: doc.failureCode,
    failureMessage: doc.failureMessage,
    metadata: doc.metadata,
    uploadExpiresAt: doc.uploadExpiresAt.toISOString(),
    validatedAt: doc.validatedAt ? doc.validatedAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

export type DispatchVideoValidationJob = (job: JobRecordDoc) => Promise<void>;

export class VideoService {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly campaignRepo = new CampaignRepository(),
    private readonly videoRepo = new VideoRepository(),
    private readonly jobRepo = new JobRepository(),
    private readonly auditRepo = new AuditRepository()
  ) {}

  async initUpload(input: {
    workspaceId: string;
    actorId: string;
    campaignId: string;
    body: InitVideoUploadInput;
    maxFileBytes?: number;
    uploadTtlSeconds?: number;
  }): Promise<InitVideoUploadResponse> {
    const parsed = InitVideoUploadInputSchema.safeParse(input.body);
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid video upload initialization payload.',
        { issues: parsed.error.issues }
      );
    }

    const maxFileBytes = input.maxFileBytes ?? VIDEO_MAX_FILE_BYTES;
    const uploadTtlSeconds = input.uploadTtlSeconds ?? 900;

    const { safeFilename, normalizedMime } = validateVideoUploadInit(
      parsed.data,
      maxFileBytes
    );

    const videoId = createId('vid');
    const uploadExpiresAt = new Date(Date.now() + uploadTtlSeconds * 1000);

    const video = await runWithOptionalTransaction(async (session) => {
      const campaign = await this.campaignRepo.findByIdInWorkspace(
        input.workspaceId,
        input.campaignId,
        session
      );
      if (!campaign) {
        throw AppError.notFound('Campaign not found.');
      }

      const latest = await this.videoRepo.findLatestByCampaignInWorkspace(
        input.workspaceId,
        input.campaignId,
        session
      );
      const nextVersion = (latest?.version ?? 0) + 1;
      const storageKey = `workspaces/${input.workspaceId}/campaigns/${input.campaignId}/videos/${videoId}/v${nextVersion}/source.mp4`;

      const created = await this.videoRepo.createPendingUpload(
        {
          id: videoId,
          workspaceId: input.workspaceId,
          campaignId: input.campaignId,
          version: nextVersion,
          storageKey,
          originalFilename: safeFilename,
          mimeType: normalizedMime,
          declaredSizeBytes: parsed.data.declaredSizeBytes,
          expectedSha256: parsed.data.expectedSha256?.toLowerCase() ?? null,
          uploadExpiresAt,
          createdBy: input.actorId,
        },
        session
      );

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'video.upload_initialized',
          resourceType: 'video_version',
          resourceId: created._id,
          metadata: {
            campaignId: input.campaignId,
            version: created.version,
            declaredSizeBytes: created.declaredSizeBytes,
          },
        },
        session
      );

      return created;
    });

    const upload = await this.storage.createSignedUploadTarget({
      key: video.storageKey,
      contentType: video.mimeType,
      contentLength: video.declaredSizeBytes,
      expiresInSeconds: uploadTtlSeconds,
      videoId: video._id,
      workspaceId: video.workspaceId,
    });

    return {
      video: toVideoVersionDto(video),
      upload,
    };
  }

  async completeUpload(input: {
    workspaceId: string;
    actorId: string;
    videoId: string;
    body: CompleteVideoUploadInput;
    dispatch: DispatchVideoValidationJob;
  }): Promise<{ response: CompleteVideoUploadResponse; statusCode: 200 | 202 }> {
    const parsed = CompleteVideoUploadInputSchema.safeParse(input.body ?? {});
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid completion payload.'
      );
    }

    const existing = await this.videoRepo.findByIdInWorkspace(input.workspaceId, input.videoId);
    if (!existing) {
      throw AppError.notFound('Video version not found.');
    }

    // Double completion on a validated video returns the existing single immutable version
    if (existing.processingState === 'ready') {
      return {
        statusCode: 200,
        response: {
          video: toVideoVersionDto(existing),
          job: null,
          statusUrl: null,
        },
      };
    }

    if (existing.processingState === 'validating') {
      const activeJob = await this.jobRepo.findActiveForResource(
        input.workspaceId,
        'validate_video',
        existing._id
      );
      return {
        statusCode: 202,
        response: {
          video: toVideoVersionDto(existing),
          job: activeJob ? toJobDto(activeJob) : null,
          statusUrl: activeJob ? `/api/v1/jobs/${activeJob._id}` : null,
        },
      };
    }

    if (existing.processingState === 'failed') {
      throw AppError.conflict(
        'VIDEO_ALREADY_VALIDATED',
        'This video upload already failed validation and cannot be reused. Initialize a new upload.'
      );
    }

    if (existing.processingState === 'expired' || existing.uploadExpiresAt.getTime() <= Date.now()) {
      await this.videoRepo.markExpired(input.workspaceId, existing._id);
      await this.storage.deleteObject(existing.storageKey).catch(() => undefined);
      throw AppError.unprocessable(
        'VIDEO_UPLOAD_EXPIRED',
        'This upload link expired before completion. Please upload the video again.'
      );
    }

    const { claimed, job } = await runWithOptionalTransaction(async (session) => {
      const updated = await this.videoRepo.claimPendingForValidation(
        input.workspaceId,
        existing._id,
        parsed.data.expectedSha256?.toLowerCase(),
        session
      );

      if (!updated) {
        throw AppError.conflict(
          'CONFLICT',
          'Video upload could not be claimed for validation because its state changed.'
        );
      }

      const queuedJob = await this.jobRepo.createQueued({
        workspaceId: input.workspaceId,
        actorId: input.actorId,
        kind: 'validate_video',
        resourceType: 'video_version',
        resourceId: updated._id,
        stepLabel: 'Verifying video format and metadata',
        maxAttempts: 2,
        modelId: null,
        promptVersion: null,
      });

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'video.validation_queued',
          resourceType: 'video_version',
          resourceId: updated._id,
          metadata: { jobId: queuedJob._id },
        },
        session
      );

      return { claimed: updated, job: queuedJob };
    });

    try {
      await input.dispatch(job);
    } catch (err) {
      await this.jobRepo.markFailed(job._id, {
        failureCode: 'INTERNAL_ERROR',
        failureMessage: 'Could not queue video validation job.',
        retryable: true,
      });
      await this.videoRepo.markFailed({
        workspaceId: input.workspaceId,
        videoId: claimed._id,
        failureCode: 'INTERNAL_ERROR',
        failureMessage: 'Could not start background media verification.',
      });
      throw err;
    }

    return {
      statusCode: 202,
      response: {
        video: toVideoVersionDto(claimed),
        job: toJobDto(job),
        statusUrl: `/api/v1/jobs/${job._id}`,
      },
    };
  }

  async getVideo(input: { workspaceId: string; videoId: string }): Promise<VideoVersionDto> {
    const video = await this.videoRepo.findByIdInWorkspace(input.workspaceId, input.videoId);
    if (!video) {
      throw AppError.notFound('Video version not found.');
    }
    return toVideoVersionDto(video);
  }

  async listVideosForCampaign(input: {
    workspaceId: string;
    campaignId: string;
  }): Promise<VideoVersionDto[]> {
    const campaign = await this.campaignRepo.findByIdInWorkspace(
      input.workspaceId,
      input.campaignId
    );
    if (!campaign) {
      throw AppError.notFound('Campaign not found.');
    }

    const docs = await this.videoRepo.listByCampaignInWorkspace(
      input.workspaceId,
      input.campaignId
    );
    return docs.map(toVideoVersionDto);
  }

  async getPlaybackUrl(input: {
    workspaceId: string;
    videoId: string;
    ttlSeconds?: number;
  }): Promise<VideoPlaybackResponse> {
    const video = await this.videoRepo.findByIdInWorkspace(input.workspaceId, input.videoId);
    if (!video) {
      throw AppError.notFound('Video version not found.');
    }

    if (video.processingState !== 'ready' || !video.metadata) {
      throw AppError.conflict(
        'VIDEO_NOT_READY',
        'Playback is available once media verification finishes.'
      );
    }

    const signed = await this.storage.createSignedPlaybackUrl({
      key: video.storageKey,
      expiresInSeconds: input.ttlSeconds ?? 300,
      videoId: video._id,
      workspaceId: video.workspaceId,
    });

    return {
      videoId: video._id,
      playbackUrl: signed.url,
      expiresAt: signed.expiresAt,
      durationMs: video.metadata.durationMs,
    };
  }

  async expireOrphanedUploads(): Promise<number> {
    const expired = await this.videoRepo.findExpiredPendingUploads(50);
    let cleaned = 0;
    for (const item of expired) {
      await this.videoRepo.markExpired(item.workspaceId, item._id);
      await this.storage.deleteObject(item.storageKey).catch(() => undefined);
      cleaned += 1;
    }
    return cleaned;
  }
}
