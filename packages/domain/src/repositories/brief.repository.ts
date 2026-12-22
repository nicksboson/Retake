import type { BriefParagraph, BriefSourceType } from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import {
  BriefRevisionModel,
  type BriefConflictStored,
  type BriefRevisionDoc,
} from '../models/brief-revision.model';

export class BriefRepository {
  async findByIdInWorkspace(
    workspaceId: string,
    briefId: string,
    session?: ClientSession
  ): Promise<BriefRevisionDoc | null> {
    return BriefRevisionModel.findOne({ _id: briefId, workspaceId })
      .session(session ?? null)
      .lean();
  }

  async findManyByIdsInWorkspace(
    workspaceId: string,
    briefIds: string[]
  ): Promise<BriefRevisionDoc[]> {
    if (briefIds.length === 0) return [];
    return BriefRevisionModel.find({
      workspaceId,
      _id: { $in: briefIds },
    }).lean();
  }

  async findLatestByCampaignInWorkspace(
    workspaceId: string,
    campaignId: string,
    session?: ClientSession
  ): Promise<BriefRevisionDoc | null> {
    return BriefRevisionModel.findOne({ workspaceId, campaignId })
      .sort({ revision: -1 })
      .session(session ?? null)
      .lean();
  }

  async createRevision(
    input: {
      id: string;
      workspaceId: string;
      campaignId: string;
      revision: number;
      sourceType: BriefSourceType;
      storageKey: string | null;
      originalFilename: string | null;
      mimeType: string | null;
      fileSizeBytes: number | null;
      originalText: string;
      text: string;
      paragraphs: BriefParagraph[];
      pageCount: number | null;
      sourceHash: string;
      createdBy: string;
    },
    session?: ClientSession
  ): Promise<BriefRevisionDoc> {
    const docs = await BriefRevisionModel.create(
      [
        {
          _id: input.id,
          workspaceId: input.workspaceId,
          campaignId: input.campaignId,
          revision: input.revision,
          sourceType: input.sourceType,
          storageKey: input.storageKey,
          originalFilename: input.originalFilename,
          mimeType: input.mimeType,
          fileSizeBytes: input.fileSizeBytes,
          originalText: input.originalText,
          text: input.text,
          isEdited: input.text !== input.originalText,
          paragraphs: input.paragraphs,
          pageCount: input.pageCount,
          originalCharacterCount: input.originalText.length,
          characterCount: input.text.length,
          sourceHash: input.sourceHash,
          status: 'draft',
          requirementsRevision: 0,
          conflicts: [],
          openQuestions: [],
          extractionModelId: null,
          extractionPromptVersion: null,
          confirmedAt: null,
          createdBy: input.createdBy,
        },
      ],
      session ? { session } : undefined
    );

    const created = docs[0];
    if (!created) {
      throw new Error('Failed to create brief revision document.');
    }
    return created.toObject();
  }

  async updateExtractionSnapshot(
    input: {
      workspaceId: string;
      briefId: string;
      conflicts: BriefConflictStored[];
      openQuestions: string[];
      modelId: string;
      promptVersion: string;
    },
    session?: ClientSession
  ): Promise<BriefRevisionDoc | null> {
    return BriefRevisionModel.findOneAndUpdate(
      { _id: input.briefId, workspaceId: input.workspaceId, status: 'draft' },
      {
        $set: {
          conflicts: input.conflicts,
          openQuestions: input.openQuestions,
          extractionModelId: input.modelId,
          extractionPromptVersion: input.promptVersion,
        },
        $inc: { requirementsRevision: 1 },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async updateDraftRequirementsMetadata(
    input: {
      workspaceId: string;
      briefId: string;
      expectedRevision: number;
      conflicts: BriefConflictStored[];
    },
    session?: ClientSession
  ): Promise<BriefRevisionDoc | null> {
    return BriefRevisionModel.findOneAndUpdate(
      {
        _id: input.briefId,
        workspaceId: input.workspaceId,
        status: 'draft',
        requirementsRevision: input.expectedRevision,
      },
      {
        $set: { conflicts: input.conflicts },
        $inc: { requirementsRevision: 1 },
      },
      { new: true, session: session ?? null }
    ).lean();
  }

  async confirmDraftSnapshot(
    input: {
      workspaceId: string;
      briefId: string;
      expectedRevision?: number;
    },
    session?: ClientSession
  ): Promise<BriefRevisionDoc | null> {
    const filter: Record<string, unknown> = {
      _id: input.briefId,
      workspaceId: input.workspaceId,
      status: 'draft',
    };
    if (input.expectedRevision !== undefined) {
      filter['requirementsRevision'] = input.expectedRevision;
    }

    return BriefRevisionModel.findOneAndUpdate(
      filter,
      {
        $set: {
          status: 'confirmed',
          confirmedAt: new Date(),
        },
        $inc: { requirementsRevision: 1 },
      },
      { new: true, session: session ?? null }
    ).lean();
  }
}
