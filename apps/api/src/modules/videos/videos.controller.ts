import {
  CompleteVideoUploadInputSchema,
  CreateAnalysisRunInputSchema,
  InitVideoUploadInputSchema,
} from '@retake/contracts';
import type { AnalysisRunService, VideoService } from '@retake/domain';
import type { Request, Response } from 'express';
import type { AppConfig } from '../../config/env';
import type { ExtractionDispatcher } from '../../queues/extraction-dispatcher';

export class VideosController {
  constructor(
    private readonly videoService: VideoService,
    private readonly analysisRunService: AnalysisRunService,
    private readonly dispatcher: ExtractionDispatcher,
    private readonly config: AppConfig
  ) {}

  initUpload = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const campaignId = req.params['id'] ?? '';
    const body = InitVideoUploadInputSchema.parse(req.body);

    const result = await this.videoService.initUpload({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      campaignId,
      body,
      maxFileBytes: this.config.videoMaxFileBytes,
      uploadTtlSeconds: this.config.videoUploadUrlTtlSeconds,
    });

    res.status(201).json(result);
  };

  listForCampaign = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const campaignId = req.params['id'] ?? '';
    const items = await this.videoService.listVideosForCampaign({
      workspaceId: auth.workspaceId,
      campaignId,
    });
    res.status(200).json({ items });
  };

  getById = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const videoId = req.params['id'] ?? '';
    const video = await this.videoService.getVideo({
      workspaceId: auth.workspaceId,
      videoId,
    });
    res.status(200).json({ video });
  };

  completeUpload = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const videoId = req.params['id'] ?? '';
    const body = CompleteVideoUploadInputSchema.parse(req.body ?? {});

    const { statusCode, response } = await this.videoService.completeUpload({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      videoId,
      body,
      dispatch: async (job) => {
        if (this.dispatcher.enqueueValidateVideo) {
          await this.dispatcher.enqueueValidateVideo(job);
        }
      },
    });

    res.status(statusCode).json(response);
  };

  getPlaybackUrl = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const videoId = req.params['id'] ?? '';
    const playback = await this.videoService.getPlaybackUrl({
      workspaceId: auth.workspaceId,
      videoId,
      ttlSeconds: this.config.videoPlaybackUrlTtlSeconds,
    });
    res.status(200).json(playback);
  };

  createRun = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const videoId = req.params['id'] ?? '';
    const body = CreateAnalysisRunInputSchema.parse(req.body);

    const hasStage4Dispatch =
      Boolean(this.dispatcher.enqueueAnalyzeVideo) &&
      Boolean(this.dispatcher.enqueueTranscribeAudio);

    const response = await this.analysisRunService.createRun({
      workspaceId: auth.workspaceId,
      actorId: auth.userId,
      videoId,
      body,
      ...(hasStage4Dispatch
        ? {
            stage4Dispatch: {
              enqueueAnalyzeVideo: async (job) => this.dispatcher.enqueueAnalyzeVideo!(job),
              enqueueTranscribeAudio: async (job) => this.dispatcher.enqueueTranscribeAudio!(job),
              geminiModelId: this.config.geminiModelId,
              whisperModelId: this.config.whisperModelId,
            },
          }
        : {}),
    });

    res.status(201).json(response);
  };

  listRunsForCampaign = async (req: Request, res: Response): Promise<void> => {
    const auth = req.auth!;
    const campaignId = req.params['id'] ?? '';
    const items = await this.analysisRunService.listRunsForCampaign({
      workspaceId: auth.workspaceId,
      campaignId,
    });
    res.status(200).json({ items });
  };
}
