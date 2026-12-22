import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { CampaignModel, type CampaignDoc } from '../models/campaign.model';

export interface CampaignCursor {
  updatedAt: string;
  id: string;
}

export function encodeCampaignCursor(cursor: CampaignCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

export function decodeCampaignCursor(raw: string): CampaignCursor | null {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<CampaignCursor>;
    if (
      typeof parsed.updatedAt === 'string' &&
      typeof parsed.id === 'string' &&
      !Number.isNaN(Date.parse(parsed.updatedAt)) &&
      parsed.id.length > 0
    ) {
      return { updatedAt: parsed.updatedAt, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

export class CampaignRepository {
  async create(
    input: {
      workspaceId: string;
      ownerId: string;
      title: string;
      brandName: string | null;
      creatorName: string | null;
      creatorEmail: string | null;
    },
    session?: ClientSession
  ): Promise<CampaignDoc> {
    const docs = await CampaignModel.create(
      [
        {
          _id: createId('cmp'),
          workspaceId: input.workspaceId,
          ownerId: input.ownerId,
          title: input.title,
          brandName: input.brandName,
          creatorName: input.creatorName,
          creatorEmail: input.creatorEmail,
          currentBriefId: null,
        },
      ],
      session ? { session } : undefined
    );
    const created = docs[0];
    if (!created) {
      throw new Error('Failed to create campaign document.');
    }
    return created.toObject();
  }

  async findByIdInWorkspace(
    workspaceId: string,
    campaignId: string,
    session?: ClientSession
  ): Promise<CampaignDoc | null> {
    return CampaignModel.findOne({ _id: campaignId, workspaceId })
      .session(session ?? null)
      .lean();
  }

  async listByWorkspace(
    workspaceId: string,
    options: { limit: number; cursor?: CampaignCursor | null }
  ): Promise<{ items: CampaignDoc[]; nextCursor: string | null }> {
    const filter: Record<string, unknown> = { workspaceId };

    if (options.cursor) {
      const cursorDate = new Date(options.cursor.updatedAt);
      filter['$or'] = [
        { updatedAt: { $lt: cursorDate } },
        { updatedAt: cursorDate, _id: { $lt: options.cursor.id } },
      ];
    }

    const docs = await CampaignModel.find(filter)
      .sort({ updatedAt: -1, _id: -1 })
      .limit(options.limit + 1)
      .lean();

    const hasMore = docs.length > options.limit;
    const items = hasMore ? docs.slice(0, options.limit) : docs;
    const last = items[items.length - 1];

    const nextCursor =
      hasMore && last
        ? encodeCampaignCursor({
            updatedAt: last.updatedAt.toISOString(),
            id: last._id,
          })
        : null;

    return { items, nextCursor };
  }

  async setCurrentBriefId(
    workspaceId: string,
    campaignId: string,
    briefId: string,
    session?: ClientSession
  ): Promise<CampaignDoc | null> {
    return CampaignModel.findOneAndUpdate(
      { _id: campaignId, workspaceId },
      { $set: { currentBriefId: briefId } },
      { new: true, session: session ?? null }
    ).lean();
  }
}
