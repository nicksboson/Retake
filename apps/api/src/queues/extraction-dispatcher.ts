import type { JobRecordDoc } from '@retake/domain';
import { Queue } from 'bullmq';
import IORedis from 'ioredis';

export interface ExtractionDispatcher {
  enqueueExtractRequirements(job: JobRecordDoc): Promise<void>;
  enqueueValidateVideo?(job: JobRecordDoc): Promise<void>;
  enqueueAnalyzeVideo?(job: JobRecordDoc): Promise<void>;
  enqueueTranscribeAudio?(job: JobRecordDoc): Promise<void>;
  enqueueAssessRequirements?(job: JobRecordDoc): Promise<void>;
  close(): Promise<void>;
}

const DEFAULT_JOB_OPTS = {
  backoff: { type: 'custom' },
  removeOnComplete: 500,
  removeOnFail: 500,
};

export class BullMqExtractionDispatcher implements ExtractionDispatcher {
  private readonly connection: IORedis;
  private readonly extractionQueue: Queue<{
    jobId: string;
    workspaceId: string;
    briefId: string;
  }>;
  private readonly videoValidationQueue: Queue<{
    jobId: string;
    workspaceId: string;
    videoId: string;
  }>;
  private readonly analyzeVideoQueue: Queue<{
    jobId: string;
    workspaceId: string;
    runId: string;
  }>;
  private readonly transcribeAudioQueue: Queue<{
    jobId: string;
    workspaceId: string;
    runId: string;
  }>;
  private readonly assessRequirementsQueue: Queue<{
    jobId: string;
    workspaceId: string;
    runId: string;
  }>;

  constructor(redisUrl: string, prefix = 'bull') {
    this.connection = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      lazyConnect: true,
    });
    this.extractionQueue = new Queue('retake-extract-requirements', {
      connection: this.connection,
      prefix,
    });
    this.videoValidationQueue = new Queue('retake-validate-video', {
      connection: this.connection,
      prefix,
    });
    this.analyzeVideoQueue = new Queue('retake-analyze-video', {
      connection: this.connection,
      prefix,
    });
    this.transcribeAudioQueue = new Queue('retake-transcribe-audio', {
      connection: this.connection,
      prefix,
    });
    this.assessRequirementsQueue = new Queue('retake-assess-requirements', {
      connection: this.connection,
      prefix,
    });
  }

  async enqueueExtractRequirements(job: JobRecordDoc): Promise<void> {
    await this.extractionQueue.add(
      'extract-requirements',
      {
        jobId: job._id,
        workspaceId: job.workspaceId,
        briefId: job.resourceId,
      },
      {
        ...DEFAULT_JOB_OPTS,
        jobId: job._id,
        attempts: job.maxAttempts,
      }
    );
  }

  async enqueueValidateVideo(job: JobRecordDoc): Promise<void> {
    await this.videoValidationQueue.add(
      'validate-video',
      {
        jobId: job._id,
        workspaceId: job.workspaceId,
        videoId: job.resourceId,
      },
      {
        ...DEFAULT_JOB_OPTS,
        jobId: job._id,
        attempts: job.maxAttempts,
      }
    );
  }

  async enqueueAnalyzeVideo(job: JobRecordDoc): Promise<void> {
    await this.analyzeVideoQueue.add(
      'analyze-video',
      {
        jobId: job._id,
        workspaceId: job.workspaceId,
        runId: job.resourceId,
      },
      {
        ...DEFAULT_JOB_OPTS,
        jobId: job._id,
        attempts: job.maxAttempts,
      }
    );
  }

  async enqueueTranscribeAudio(job: JobRecordDoc): Promise<void> {
    await this.transcribeAudioQueue.add(
      'transcribe-audio',
      {
        jobId: job._id,
        workspaceId: job.workspaceId,
        runId: job.resourceId,
      },
      {
        ...DEFAULT_JOB_OPTS,
        jobId: job._id,
        attempts: job.maxAttempts,
      }
    );
  }

  async enqueueAssessRequirements(job: JobRecordDoc): Promise<void> {
    await this.assessRequirementsQueue.add(
      'assess-requirements',
      {
        jobId: job._id,
        workspaceId: job.workspaceId,
        runId: job.resourceId,
      },
      {
        ...DEFAULT_JOB_OPTS,
        jobId: job._id,
        attempts: job.maxAttempts,
      }
    );
  }

  async close(): Promise<void> {
    await Promise.allSettled([
      this.extractionQueue.close(),
      this.videoValidationQueue.close(),
      this.analyzeVideoQueue.close(),
      this.transcribeAudioQueue.close(),
      this.assessRequirementsQueue.close(),
    ]);
    await this.connection.quit().catch(() => undefined);
  }
}
