import type { BriefFileType, BriefParagraph } from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { StagedUploadModel, type StagedUploadDoc } from '../models/staged-upload.model';

export class StagedUploadRepository {
  async create(input: {
    id?: string;
    workspaceId: string;
    actorId: string;
    sourceType: BriefFileType;
    storageKey: string;
    originalFilename: string;
    mimeType: string;
    fileSizeBytes: number;
    originalText: string;
    paragraphs: BriefParagraph[];
    pageCount: number | null;
    characterCount: number;
    sourceHash: string;
    expiresAt: Date;
  }): Promise<StagedUploadDoc> {
    const created = await StagedUploadModel.create({
      _id: input.id ?? createId('stg'),
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      sourceType: input.sourceType,
      storageKey: input.storageKey,
      originalFilename: input.originalFilename,
      mimeType: input.mimeType,
      fileSizeBytes: input.fileSizeBytes,
      originalText: input.originalText,
      paragraphs: input.paragraphs,
      pageCount: input.pageCount,
      characterCount: input.characterCount,
      sourceHash: input.sourceHash,
      consumedAt: null,
      expiresAt: input.expiresAt,
    });
    return created.toObject();
  }

  async findActiveInWorkspace(
    workspaceId: string,
    stagedUploadId: string,
    session?: ClientSession
  ): Promise<StagedUploadDoc | null> {
    return StagedUploadModel.findOne({
      _id: stagedUploadId,
      workspaceId,
      consumedAt: null,
      expiresAt: { $gt: new Date() },
    })
      .session(session ?? null)
      .lean();
  }

  async claimInWorkspace(
    workspaceId: string,
    stagedUploadId: string,
    session?: ClientSession
  ): Promise<StagedUploadDoc | null> {
    return StagedUploadModel.findOneAndUpdate(
      {
        _id: stagedUploadId,
        workspaceId,
        consumedAt: null,
        expiresAt: { $gt: new Date() },
      },
      { $set: { consumedAt: new Date() } },
      { new: true, session: session ?? null }
    ).lean();
  }

  async deleteInWorkspace(workspaceId: string, stagedUploadId: string): Promise<StagedUploadDoc | null> {
    return StagedUploadModel.findOneAndDelete({
      _id: stagedUploadId,
      workspaceId,
      consumedAt: null,
    }).lean();
  }
}
