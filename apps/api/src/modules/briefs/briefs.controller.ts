import {
  ConfirmRequirementsInputSchema,
  PatchRequirementsInputSchema,
  SaveBriefJsonInputSchema,
} from '@retake/contracts';
import {
  AppError,
  REQUIREMENTS_PROMPT_VERSION,
  type BriefService,
  type RequirementService,
  type SaveBriefSourcePayload,
} from '@retake/domain';
import type { Request, Response } from 'express';
import type { AppConfig } from '../../config/env';
import type { ExtractionDispatcher } from '../../queues/extraction-dispatcher';

export class BriefsController {
  constructor(
    private readonly briefService: BriefService,
    private readonly requirementService: RequirementService,
    private readonly extractionDispatcher: ExtractionDispatcher,
    private readonly config: AppConfig
  ) {}

  private get limits() {
    return {
      maxFileBytes: this.config.briefMaxFileBytes,
      maxPages: this.config.briefMaxPages,
      maxChars: this.config.briefMaxChars,
      parseTimeoutMs: this.config.briefParseTimeoutMs,
    };
  }

  extractPreview = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    if (!req.file) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        'Attach a PDF, DOCX, or TXT file in the "file" field.'
      );
    }

    const preview = await this.briefService.extractAndStageUpload({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      file: {
        originalFilename: req.file.originalname,
        mimeType: req.file.mimetype,
        buffer: req.file.buffer,
      },
      limits: this.limits,
      stagedTtlMinutes: this.config.stagedUploadTtlMinutes,
    });

    res.status(200).json(preview);
  };

  discardStaged = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const stagedUploadId = req.params['stagedUploadId'] ?? '';
    await this.briefService.discardStagedUpload({
      workspaceId: auth.workspaceId,
      stagedUploadId,
    });
    res.status(204).send();
  };

  saveForCampaign = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const campaignId = req.params['id'] ?? '';

    let payload: SaveBriefSourcePayload;

    if (req.is('multipart/form-data')) {
      if (!req.file) {
        throw AppError.badRequest(
          'VALIDATION_ERROR',
          'Attach a brief file in the "file" field.'
        );
      }
      const rawEdited =
        req.body && typeof (req.body as Record<string, unknown>)['text'] === 'string'
          ? ((req.body as Record<string, unknown>)['text'] as string)
          : undefined;

      payload = {
        kind: 'direct_upload',
        file: {
          originalFilename: req.file.originalname,
          mimeType: req.file.mimetype,
          buffer: req.file.buffer,
        },
        editedText: rawEdited,
      };
    } else {
      const parsed = SaveBriefJsonInputSchema.parse(req.body);
      if (parsed.sourceType === 'paste') {
        payload = {
          kind: 'paste',
          text: parsed.text,
          originalText: parsed.originalText,
        };
      } else {
        payload = {
          kind: 'staged_upload',
          stagedUploadId: parsed.stagedUploadId,
          editedText: parsed.text,
        };
      }
    }

    const brief = await this.briefService.saveBriefRevision({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      campaignId,
      payload,
      limits: this.limits,
    });

    res.status(201).json({ brief });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const briefId = req.params['id'] ?? '';
    const brief = await this.briefService.getBrief({
      workspaceId: auth.workspaceId,
      briefId,
    });
    res.status(200).json({ brief });
  };

  enqueueExtraction = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const briefId = req.params['id'] ?? '';

    const result = await this.requirementService.enqueueExtraction({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      briefId,
      modelId: this.config.groqModelId,
      promptVersion: REQUIREMENTS_PROMPT_VERSION,
      maxAttempts: this.config.groqMaxRetries + 1,
      dispatch: (job) => this.extractionDispatcher.enqueueExtractRequirements(job),
    });

    res.status(202).json(result);
  };

  getRequirements = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const briefId = req.params['id'] ?? '';
    const result = await this.requirementService.getBriefRequirements({
      workspaceId: auth.workspaceId,
      briefId,
    });
    res.status(200).json(result);
  };

  patchRequirements = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const briefId = req.params['id'] ?? '';
    const body = PatchRequirementsInputSchema.parse(req.body);
    const result = await this.requirementService.patchRequirements({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      briefId,
      body,
    });
    res.status(200).json(result);
  };

  confirmRequirements = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const briefId = req.params['id'] ?? '';
    const body = ConfirmRequirementsInputSchema.parse(req.body ?? {});
    const result = await this.requirementService.confirmRequirements({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      briefId,
      body,
    });
    res.status(200).json(result);
  };
}
