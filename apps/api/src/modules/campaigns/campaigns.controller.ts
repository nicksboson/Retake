import type { CampaignService } from '@retake/domain';
import type { Request, Response } from 'express';

export class CampaignsController {
  constructor(private readonly campaignService: CampaignService) {}

  create = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const campaign = await this.campaignService.createCampaign({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      body: req.body,
    });
    res.status(201).json({ campaign });
  };

  list = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const rawLimit = typeof req.query['limit'] === 'string' ? Number(req.query['limit']) : undefined;
    const limit = rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : 20;
    const cursor = typeof req.query['cursor'] === 'string' ? req.query['cursor'] : null;

    const result = await this.campaignService.listCampaigns({
      workspaceId: auth.workspaceId,
      limit,
      cursor,
    });
    res.status(200).json(result);
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const campaignId = req.params['id'] ?? '';
    const campaign = await this.campaignService.getCampaign({
      workspaceId: auth.workspaceId,
      campaignId,
    });
    res.status(200).json({ campaign });
  };
}
