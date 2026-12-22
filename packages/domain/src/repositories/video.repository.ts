import type { VideoMetadataDto } from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { VideoVersionModel, type VideoVersionDoc } from '../models/video-version.model';

export class VideoRepository {
  async findByIdInWorkspace(
    workspaceId: string,
    videoId: string,
    session?: ClientSession
  ): Promise<VideoVersionDoc | null> {
    return VideoVersionModel.findOne({ _id: videoId, workspaceId })
      .session(session ?? null)
      .lean();
  }

  async findLatestByCampaignInWorkspace(
    workspaceId: string,
    campaignId: string,
    session?: ClientSession
  ): Promise<VideoVersionDoc | null> {
    return VideoVersionModel.findOne({ workspaceId, campaignId })
      .sort({ version: -1 })
      .session(session ?? null)
      .lean();
  }

  async listByCampaignInWorkspace(
    workspaceId: string,
    campaignId: string
  ): Promise<VideoVersionDoc[]> {
    return VideoVersionModel.find({ workspaceId, campaignId })
      .sort({ version: -1 })
      .lean();
  }

  async createPendingUpload(
    input: {
      id: string;
      workspaceId: string;
      campaignId: string;
      version: number;
      storageKey: string;
      originalFilename: string;
      mimeType: string;
      declaredSizeBytes: number;
      expectedSha256: string | null;
      uploadExpiresAt: Date;
      createdBy: string;
    },
    session?: ClientSession
  ): Promise<VideoVersionDoc> {
    const docs = await VideoVersionModel.create(
      [
        {
          _id: input.id,
          workspaceId: input.workspaceId,
          campaignId: input.campaignId,
          version: input.version,
          storageKey: input.storageKey,
          originalFilename: input.originalFilename,
          mimeType: input.mimeType,
          declaredSizeBytes: input.declaredSizeBytes,
          actualSizeBytes: null,
          sha256: null,
          expectedSha256: input.expectedSha256,
          objectEtag: null,
          objectVersionId: null,
          processingState: 'pending_upload',
          failureCode: null,
          failureMessage: null,
          metadata: null,
          uploadExpiresAt: input.uploadExpiresAt,
          validatedAt: null,
          createdBy: input.createdBy,
        },
      ],
      session ? { session } : undefined
    );

    const created = docs[0];
    if (!created) {
      throw new Error('Failed to create video version record.');
    }
    return created.toObject();
  }

  async claimPendingForValidation(
    workspaceId: string,
    videoId: string,
    expectedSha256?: string | null,
    session?: ClientSession
  ): Promise<VideoVersionDoc | null> {
    return VideoVersionModel.findOneAndUpdate(
      {
        _id: videoId,
        workspaceId,
        processingState: 'pending_upload',
        uploadExpiresAt: { $gt: new Date() },
      },
      {
        $set: {
          processingState: 'validating',
          ...(expectedSha256 !== undefined ? { expectedSha256 } : {}),
        },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async markReadyImmutable(
    input: {
      workspaceId: string;
      videoId: string;
      actualSizeBytes: number;
      sha256: string;
      objectEtag: string | null;
      objectVersionId: string | null;
      metadata: VideoMetadataDto;
    },
    session?: ClientSession
  ): Promise<VideoVersionDoc | null> {
    return VideoVersionModel.findOneAndUpdate(
      {
        _id: input.videoId,
        workspaceId: input.workspaceId,
        processingState: 'validating',
      },
      {
        $set: {
          processingState: 'ready',
          actualSizeBytes: input.actualSizeBytes,
          sha256: input.sha256,
          objectEtag: input.objectEtag,
          objectVersionId: input.objectVersionId,
          metadata: input.metadata,
          failureCode: null,
          failureMessage: null,
          validatedAt: new Date(),
        },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async markFailed(input: {
    workspaceId: string;
    videoId: string;
    failureCode: string;
    failureMessage: string;
  }): Promise<VideoVersionDoc | null> {
    return VideoVersionModel.findOneAndUpdate(
      {
        _id: input.videoId,
        workspaceId: input.workspaceId,
        processingState: { $in: ['pending_upload', 'validating'] },
      },
      {
        $set: {
          processingState: 'failed',
          failureCode: input.failureCode,
          failureMessage: input.failureMessage,
        },
      },
      { new: true }
    ).lean();
  }

  async markExpired(workspaceId: string, videoId: string): Promise<VideoVersionDoc | null> {
    return VideoVersionModel.findOneAndUpdate(
      {
        _id: videoId,
        workspaceId,
        processingState: 'pending_upload',
      },
      {
        $set: {
          processingState: 'expired',
          failureCode: 'VIDEO_UPLOAD_EXPIRED',
          failureMessage: 'Upload target expired before completion.',
        },
      },
      { new: true }
    ).lean();
  }

  async findExpiredPendingUploads(limit = 50): Promise<VideoVersionDoc[]> {
    return VideoVersionModel.find({
      processingState: 'pending_upload',
      uploadExpiresAt: { $lte: new Date() },
    })
      .limit(limit)
      .lean();
  }
}
