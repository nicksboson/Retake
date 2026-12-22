import {
  BriefRepository,
  CampaignRepository,
  JobRepository,
  RequirementService,
} from '@retake/domain';
import { UnrecoverableError } from 'bullmq';
import { ProviderCallError } from '../providers/groq-requirements-extractor';
import type { RequirementsExtractorProvider } from '../providers/requirements-extractor';

export interface ExtractRequirementsJobPayload {
  jobId: string;
  workspaceId: string;
  briefId: string;
}

export async function processExtractRequirementsJob(params: {
  payload: ExtractRequirementsJobPayload;
  attempt: number;
  extractor: RequirementsExtractorProvider;
  chunkSizeChars?: number;
  briefRepo?: BriefRepository;
  campaignRepo?: CampaignRepository;
  jobRepo?: JobRepository;
  requirementService?: RequirementService;
}): Promise<{ applied: boolean; requirementCount: number; conflictCount: number }> {
  const briefRepo = params.briefRepo ?? new BriefRepository();
  const campaignRepo = params.campaignRepo ?? new CampaignRepository();
  const jobRepo = params.jobRepo ?? new JobRepository();
  const requirementService = params.requirementService ?? new RequirementService();

  const { jobId, workspaceId, briefId } = params.payload;
  const existingJob = await jobRepo.findByIdInWorkspace(workspaceId, jobId);
  if (!existingJob || existingJob.state === 'cancelled' || existingJob.state === 'succeeded') {
    return { applied: false, requirementCount: 0, conflictCount: 0 };
  }

  await jobRepo.markRunning(
    jobId,
    params.attempt,
    'Extracting ad requirements from campaign brief'
  );

  try {
    const brief = await briefRepo.findByIdInWorkspace(workspaceId, briefId);
    if (!brief) {
      await jobRepo.markCancelled(jobId, 'Brief not found');
      return { applied: false, requirementCount: 0, conflictCount: 0 };
    }

    if (brief.status === 'confirmed') {
      await jobRepo.markCancelled(jobId, 'Brief is already confirmed');
      return { applied: false, requirementCount: 0, conflictCount: 0 };
    }

    const campaign = await campaignRepo.findByIdInWorkspace(workspaceId, brief.campaignId);
    const extracted = await params.extractor.extractRequirements({
      campaignTitle: campaign?.title ?? 'Campaign',
      brandName: campaign?.brandName ?? null,
      briefText: brief.text,
      paragraphs: brief.paragraphs,
      ...(params.chunkSizeChars ? { chunkSizeChars: params.chunkSizeChars } : {}),
    });

    await jobRepo.markRunning(jobId, params.attempt, 'Formatting requirements');
    return await requirementService.applyExtractionResult({
      jobId,
      workspaceId,
      briefId,
      modelId: extracted.modelId,
      promptVersion: extracted.promptVersion,
      extraction: extracted.extraction,
    });
  } catch (err) {
    const providerErr = err instanceof ProviderCallError ? err : null;
    const isRetryable = providerErr ? providerErr.retryable : false;
    const failureCode = providerErr ? providerErr.code : 'INTERNAL_ERROR';
    const failureMessage =
      err instanceof Error
        ? err.message
        : 'Requirements extraction failed. You can retry or continue manually.';

    const canRetryMore = isRetryable && params.attempt < existingJob.maxAttempts;

    if (canRetryMore) {
      await jobRepo.markRunning(
        jobId,
        params.attempt,
        `Temporary provider issue (${failureCode}); retrying extraction`
      );
      throw err;
    }

    await jobRepo.markFailed(jobId, {
      failureCode,
      failureMessage,
      retryable: isRetryable,
      attempts: params.attempt,
      stepLabel: 'Extraction failed',
    });

    if (!isRetryable) {
      throw new UnrecoverableError(failureMessage);
    }

    throw err;
  }
}
