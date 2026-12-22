import type {
  CampaignBriefSummary,
  CampaignDto,
  CampaignListResponse,
  CreateCampaignInput,
} from '@retake/contracts';
import { CreateCampaignInputSchema } from '@retake/contracts';
import { runWithOptionalTransaction } from '../db/connection';
import { AppError } from '../errors/app-error';
import type { BriefRevisionDoc } from '../models/brief-revision.model';
import type { CampaignDoc } from '../models/campaign.model';
import { AuditRepository } from '../repositories/audit.repository';
import { BriefRepository } from '../repositories/brief.repository';
import { CampaignRepository, decodeCampaignCursor } from '../repositories/campaign.repository';

function toBriefSummary(brief: BriefRevisionDoc): CampaignBriefSummary {
  return {
    id: brief._id,
    revision: brief.revision,
    sourceType: brief.sourceType,
    originalFilename: brief.originalFilename,
    characterCount: brief.characterCount,
    pageCount: brief.pageCount,
    isEdited: brief.isEdited,
    status: brief.status,
    requirementsRevision: brief.requirementsRevision ?? 0,
    createdAt: brief.createdAt.toISOString(),
    updatedAt: brief.updatedAt.toISOString(),
  };
}

export function toCampaignDto(
  campaign: CampaignDoc,
  currentBrief: BriefRevisionDoc | null
): CampaignDto {
  return {
    id: campaign._id,
    workspaceId: campaign.workspaceId,
    ownerId: campaign.ownerId,
    title: campaign.title,
    brandName: campaign.brandName,
    creatorName: campaign.creatorName,
    creatorEmail: campaign.creatorEmail,
    currentBriefId: campaign.currentBriefId,
    currentBrief: currentBrief ? toBriefSummary(currentBrief) : null,
    createdAt: campaign.createdAt.toISOString(),
    updatedAt: campaign.updatedAt.toISOString(),
  };
}

export class CampaignService {
  constructor(
    private readonly campaignRepo = new CampaignRepository(),
    private readonly briefRepo = new BriefRepository(),
    private readonly auditRepo = new AuditRepository()
  ) {}

  async createCampaign(input: {
    workspaceId: string;
    actorId: string;
    body: CreateCampaignInput;
  }): Promise<CampaignDto> {
    const parsed = CreateCampaignInputSchema.safeParse(input.body);
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid campaign details.',
        { issues: parsed.error.issues }
      );
    }

    const campaign = await runWithOptionalTransaction(async (session) => {
      const created = await this.campaignRepo.create(
        {
          workspaceId: input.workspaceId,
          ownerId: input.actorId,
          title: parsed.data.title,
          brandName: parsed.data.brandName,
          creatorName: parsed.data.creatorName,
          creatorEmail: parsed.data.creatorEmail,
        },
        session
      );

      await this.auditRepo.record(
        {
          workspaceId: input.workspaceId,
          actorId: input.actorId,
          action: 'campaign.created',
          resourceType: 'campaign',
          resourceId: created._id,
          metadata: { hasBrandName: Boolean(created.brandName) },
        },
        session
      );

      return created;
    });

    return toCampaignDto(campaign, null);
  }

  async getCampaign(input: { workspaceId: string; campaignId: string }): Promise<CampaignDto> {
    const campaign = await this.campaignRepo.findByIdInWorkspace(
      input.workspaceId,
      input.campaignId
    );
    if (!campaign) {
      throw AppError.notFound('Campaign not found.');
    }

    const currentBrief = campaign.currentBriefId
      ? await this.briefRepo.findByIdInWorkspace(input.workspaceId, campaign.currentBriefId)
      : null;

    return toCampaignDto(campaign, currentBrief);
  }

  async listCampaigns(input: {
    workspaceId: string;
    limit?: number;
    cursor?: string | null;
  }): Promise<CampaignListResponse> {
    const limit = Math.min(Math.max(input.limit ?? 20, 1), 50);
    const decodedCursor = input.cursor ? decodeCampaignCursor(input.cursor) : null;
    if (input.cursor && !decodedCursor) {
      throw AppError.badRequest('VALIDATION_ERROR', 'Invalid pagination cursor.');
    }

    const { items, nextCursor } = await this.campaignRepo.listByWorkspace(input.workspaceId, {
      limit,
      cursor: decodedCursor,
    });

    const briefIds = items
      .map((c) => c.currentBriefId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const briefs = await this.briefRepo.findManyByIdsInWorkspace(input.workspaceId, briefIds);
    const briefById = new Map(briefs.map((b) => [b._id, b]));

    return {
      items: items.map((c) =>
        toCampaignDto(c, c.currentBriefId ? briefById.get(c.currentBriefId) ?? null : null)
      ),
      nextCursor,
    };
  }
}
