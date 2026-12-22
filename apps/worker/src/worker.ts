import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {
  AnalysisRunRepository,
  connectMongo,
  createStorageAdapter,
  disconnectMongo,
  JobService,
  runAllMigrations,
  type JobRecordDoc,
} from '@retake/domain';
import { Queue, Worker } from 'bullmq';
import dotenv from 'dotenv';
import IORedis from 'ioredis';
import { loadWorkerConfig } from './config/env';
import { createWorkerLogger } from './config/logger';
import {
  processAnalyzeVideoJob,
  type AnalyzeVideoJobPayload,
} from './jobs/analyze-video.processor';
import {
  processAssessRequirementsJob,
  type AssessRequirementsJobPayload,
} from './jobs/assess-requirements.processor';
import {
  processExtractRequirementsJob,
  type ExtractRequirementsJobPayload,
} from './jobs/extract-requirements.processor';
import {
  processTranscribeAudioJob,
  type TranscribeAudioJobPayload,
} from './jobs/transcribe-audio.processor';
import {
  processValidateVideoJob,
  type ValidateVideoJobPayload,
} from './jobs/validate-video.processor';
import { GeminiVideoAnalyzer } from './providers/gemini-video-analyzer';
import { GroqRequirementsAssessor } from './providers/groq-requirements-assessor';
import { GroqRequirementsExtractor } from './providers/groq-requirements-extractor';
import { GroqWhisperTranscriber } from './providers/groq-whisper-transcriber';
import { ProviderCallError } from './providers/provider-errors';

dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });
dotenv.config();

export const EXTRACTION_QUEUE_NAME = 'retake-extract-requirements';
export const VIDEO_VALIDATION_QUEUE_NAME = 'retake-validate-video';
export const VIDEO_ANALYSIS_QUEUE_NAME = 'retake-analyze-video';
export const AUDIO_TRANSCRIPTION_QUEUE_NAME = 'retake-transcribe-audio';
export const ASSESSMENT_QUEUE_NAME = 'retake-assess-requirements';

export function computeBackoffWithJitterMs(
  attemptsMade: number,
  err?: Error
): number {
  if (err instanceof ProviderCallError && err.retryAfterMs !== undefined) {
    const jitter = Math.floor(Math.random() * 500);
    return err.retryAfterMs + jitter;
  }
  const base = Math.min(2000 * Math.pow(2, Math.max(0, attemptsMade - 1)), 30_000);
  const jitter = Math.floor(Math.random() * 750);
  return base + jitter;
}

async function cleanupOrphanedStage4Resources(params: {
  runRepo: AnalysisRunRepository;
  analyzer: GeminiVideoAnalyzer;
  logger: ReturnType<typeof createWorkerLogger>;
}): Promise<void> {
  // 1. Clean orphaned temp directories left behind by a prior hard crash.
  try {
    const tmpRoot = os.tmpdir();
    const entries = await fs.readdir(tmpRoot, { withFileTypes: true });
    const cutoff = Date.now() - 30 * 60_000;
    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        (entry.name.startsWith('retake-stage4-vid-') ||
          entry.name.startsWith('retake-stage4-aud-'))
      ) {
        const fullPath = path.join(tmpRoot, entry.name);
        const stat = await fs.stat(fullPath).catch(() => null);
        if (stat && stat.mtimeMs < cutoff) {
          await fs.rm(fullPath, { recursive: true, force: true }).catch(() => undefined);
        }
      }
    }
  } catch {
    // Ignore tmp sweep errors.
  }

  // 2. Clean orphaned Gemini remote Files API uploads from crashed runs.
  try {
    const runs = await params.runRepo.listRunsWithOrphanedRemoteUploads(120_000);
    for (const run of runs) {
      for (const upload of run.activeRemoteUploads) {
        if (upload.provider === 'gemini') {
          await params.analyzer.deleteRemoteResource(upload.resourceName).catch(() => undefined);
          await params.runRepo
            .removeActiveRemoteUpload(run.workspaceId, run._id, upload.resourceName)
            .catch(() => undefined);
        }
      }
    }
  } catch (err) {
    params.logger.warn(
      { errMessage: err instanceof Error ? err.message : String(err) },
      'Remote upload cleanup warning'
    );
  }
}

async function main(): Promise<void> {
  const config = loadWorkerConfig(process.env);
  const logger = createWorkerLogger(config.nodeEnv);

  await connectMongo(config.mongodbUri);
  await runAllMigrations();

  const storage = createStorageAdapter({
    driver: config.storageDriver,
    localStorageDir: config.localStorageDir,
    ...(config.storageSigningSecret ? { signingSecret: config.storageSigningSecret } : {}),
    ...(config.s3Endpoint ? { s3Endpoint: config.s3Endpoint } : {}),
    s3Region: config.s3Region,
    ...(config.s3Bucket ? { s3Bucket: config.s3Bucket } : {}),
    ...(config.s3AccessKey ? { s3AccessKey: config.s3AccessKey } : {}),
    ...(config.s3SecretKey ? { s3SecretKey: config.s3SecretKey } : {}),
    s3ForcePathStyle: config.s3ForcePathStyle,
  });

  if (storage.ensureBucket) {
    await storage.ensureBucket().catch((err) => {
      logger.warn(
        { errMessage: err instanceof Error ? err.message : String(err) },
        'Bucket ensure warning'
      );
    });
  }

  const connection = new IORedis(config.redisUrl, {
    maxRetriesPerRequest: null,
  });

  const extractionQueue = new Queue<ExtractRequirementsJobPayload>(EXTRACTION_QUEUE_NAME, {
    connection,
    prefix: config.bullmqPrefix,
  });
  const videoQueue = new Queue<ValidateVideoJobPayload>(VIDEO_VALIDATION_QUEUE_NAME, {
    connection,
    prefix: config.bullmqPrefix,
  });
  const analyzeVideoQueue = new Queue<AnalyzeVideoJobPayload>(VIDEO_ANALYSIS_QUEUE_NAME, {
    connection,
    prefix: config.bullmqPrefix,
  });
  const transcribeAudioQueue = new Queue<TranscribeAudioJobPayload>(
    AUDIO_TRANSCRIPTION_QUEUE_NAME,
    {
      connection,
      prefix: config.bullmqPrefix,
    }
  );
  const assessQueue = new Queue<AssessRequirementsJobPayload>(ASSESSMENT_QUEUE_NAME, {
    connection,
    prefix: config.bullmqPrefix,
  });

  const enqueueAssessRequirements = async (jobRecord: JobRecordDoc): Promise<void> => {
    await assessQueue.add(
      'assess-requirements',
      {
        jobId: jobRecord._id,
        workspaceId: jobRecord.workspaceId,
        runId: jobRecord.resourceId,
      },
      {
        jobId: jobRecord._id,
        attempts: jobRecord.maxAttempts,
        backoff: { type: 'custom' },
        removeOnComplete: 500,
        removeOnFail: 500,
      }
    );
  };

  const extractor = new GroqRequirementsExtractor({
    apiKey: config.groqApiKey,
    modelId: config.groqModelId,
    timeoutMs: config.groqTimeoutMs,
    maxRequirements: config.extractionMaxRequirements,
  });

  const requirementsAssessor = new GroqRequirementsAssessor({
    apiKey: config.groqApiKey,
    modelId: config.groqModelId,
    timeoutMs: config.groqTimeoutMs,
  });

  const videoAnalyzer = new GeminiVideoAnalyzer({
    apiKey: config.geminiApiKey,
    modelId: config.geminiModelId,
    timeoutMs: config.geminiTimeoutMs,
    filePollIntervalMs: config.geminiFilePollIntervalMs,
    fileReadyTimeoutMs: config.geminiFileReadyTimeoutMs,
  });

  const audioTranscriber = new GroqWhisperTranscriber({
    apiKey: config.groqApiKey,
    modelId: config.whisperModelId,
    timeoutMs: config.whisperTimeoutMs,
  });

  const runRepo = new AnalysisRunRepository();
  await cleanupOrphanedStage4Resources({ runRepo, analyzer: videoAnalyzer, logger });

  const workerSettings = {
    backoffStrategy: (attemptsMade: number, _type?: string, err?: Error) =>
      computeBackoffWithJitterMs(attemptsMade, err),
  };

  const extractionWorker = new Worker<ExtractRequirementsJobPayload>(
    EXTRACTION_QUEUE_NAME,
    async (job) => {
      await processExtractRequirementsJob({
        payload: job.data,
        attempt: job.attemptsMade + 1,
        extractor,
        chunkSizeChars: config.extractionChunkChars,
      });
    },
    {
      connection,
      prefix: config.bullmqPrefix,
      concurrency: config.workerConcurrency,
      settings: workerSettings,
    }
  );

  const videoWorker = new Worker<ValidateVideoJobPayload>(
    VIDEO_VALIDATION_QUEUE_NAME,
    async (job) => {
      await processValidateVideoJob({
        payload: job.data,
        attempt: job.attemptsMade + 1,
        storage,
        ffprobePath: config.ffprobePath,
        ffprobeTimeoutMs: config.ffprobeTimeoutMs,
        maxFileBytes: config.videoMaxFileBytes,
        maxDurationMs: config.videoMaxDurationMs,
      });
    },
    {
      connection,
      prefix: config.bullmqPrefix,
      concurrency: config.workerConcurrency,
      settings: workerSettings,
    }
  );

  const analyzeVideoWorker = new Worker<AnalyzeVideoJobPayload>(
    VIDEO_ANALYSIS_QUEUE_NAME,
    async (job) => {
      await processAnalyzeVideoJob({
        payload: job.data,
        attempt: job.attemptsMade + 1,
        storage,
        analyzer: videoAnalyzer,
        speechToleranceMs: config.speechAlignmentToleranceMs,
        enqueueAssessRequirements,
        assessmentModelId: config.groqModelId,
      });
    },
    {
      connection,
      prefix: config.bullmqPrefix,
      concurrency: config.workerConcurrency,
      lockDuration: Math.max(150_000, config.geminiTimeoutMs + 30_000),
      settings: workerSettings,
    }
  );

  const transcribeAudioWorker = new Worker<TranscribeAudioJobPayload>(
    AUDIO_TRANSCRIPTION_QUEUE_NAME,
    async (job) => {
      await processTranscribeAudioJob({
        payload: job.data,
        attempt: job.attemptsMade + 1,
        storage,
        transcriber: audioTranscriber,
        ffprobePath: config.ffprobePath,
        ffprobeTimeoutMs: config.ffprobeTimeoutMs,
        ffmpegPath: config.ffmpegPath,
        ffmpegTimeoutMs: config.ffmpegTimeoutMs,
        maxAudioBytes: config.groqMaxAudioBytes,
        chunkDurationSec: config.mediaAudioChunkSeconds,
        chunkOverlapSec: config.mediaAudioChunkOverlapSeconds,
        speechToleranceMs: config.speechAlignmentToleranceMs,
        enqueueAssessRequirements,
        assessmentModelId: config.groqModelId,
      });
    },
    {
      connection,
      prefix: config.bullmqPrefix,
      concurrency: config.workerConcurrency,
      lockDuration: Math.max(120_000, config.whisperTimeoutMs + 30_000),
      settings: workerSettings,
    }
  );

  const assessWorker = new Worker<AssessRequirementsJobPayload>(
    ASSESSMENT_QUEUE_NAME,
    async (job) => {
      await processAssessRequirementsJob({
        payload: job.data,
        attempt: job.attemptsMade + 1,
        assessor: requirementsAssessor,
        speechToleranceMs: config.speechAlignmentToleranceMs,
      });
    },
    {
      connection,
      prefix: config.bullmqPrefix,
      concurrency: config.workerConcurrency,
      lockDuration: Math.max(120_000, config.groqTimeoutMs + 30_000),
      settings: workerSettings,
    }
  );

  extractionWorker.on('completed', (job) => {
    logger.info({ jobId: job.data.jobId, briefId: job.data.briefId }, 'Extraction job succeeded');
  });
  extractionWorker.on('failed', (job, err) => {
    logger.warn(
      {
        jobId: job?.data.jobId,
        briefId: job?.data.briefId,
        attemptsMade: job?.attemptsMade,
        errMessage: err.message,
      },
      'Extraction job failed'
    );
  });

  videoWorker.on('completed', (job) => {
    logger.info({ jobId: job.data.jobId, videoId: job.data.videoId }, 'Video validation succeeded');
  });
  videoWorker.on('failed', (job, err) => {
    logger.warn(
      {
        jobId: job?.data.jobId,
        videoId: job?.data.videoId,
        attemptsMade: job?.attemptsMade,
        errMessage: err.message,
      },
      'Video validation failed'
    );
  });

  analyzeVideoWorker.on('completed', (job) => {
    logger.info({ jobId: job.data.jobId, runId: job.data.runId }, 'Video analysis succeeded');
  });
  analyzeVideoWorker.on('failed', (job, err) => {
    logger.warn(
      {
        jobId: job?.data.jobId,
        runId: job?.data.runId,
        attemptsMade: job?.attemptsMade,
        errMessage: err.message,
      },
      'Video analysis failed'
    );
  });

  transcribeAudioWorker.on('completed', (job) => {
    logger.info({ jobId: job.data.jobId, runId: job.data.runId }, 'Audio transcription succeeded');
  });
  transcribeAudioWorker.on('failed', (job, err) => {
    logger.warn(
      {
        jobId: job?.data.jobId,
        runId: job?.data.runId,
        attemptsMade: job?.attemptsMade,
        errMessage: err.message,
      },
      'Audio transcription failed'
    );
  });

  assessWorker.on('completed', (job) => {
    logger.info({ jobId: job.data.jobId, runId: job.data.runId }, 'Requirement assessment succeeded');
  });
  assessWorker.on('failed', (job, err) => {
    logger.warn(
      {
        jobId: job?.data.jobId,
        runId: job?.data.runId,
        attemptsMade: job?.attemptsMade,
        errMessage: err.message,
      },
      'Requirement assessment failed'
    );
  });

  const jobService = new JobService();
  const reconciled = await jobService.reconcileStalledJobs(
    async (jobRecord) => {
      const jobOpts = {
        jobId: jobRecord._id,
        attempts: jobRecord.maxAttempts,
        backoff: { type: 'custom' },
        removeOnComplete: 500,
        removeOnFail: 500,
      };

      if (jobRecord.kind === 'validate_video') {
        await videoQueue.add(
          'validate-video',
          {
            jobId: jobRecord._id,
            workspaceId: jobRecord.workspaceId,
            videoId: jobRecord.resourceId,
          },
          jobOpts
        );
        return;
      }

      if (jobRecord.kind === 'analyze_video') {
        await analyzeVideoQueue.add(
          'analyze-video',
          {
            jobId: jobRecord._id,
            workspaceId: jobRecord.workspaceId,
            runId: jobRecord.resourceId,
          },
          jobOpts
        );
        return;
      }

      if (jobRecord.kind === 'transcribe_audio') {
        await transcribeAudioQueue.add(
          'transcribe-audio',
          {
            jobId: jobRecord._id,
            workspaceId: jobRecord.workspaceId,
            runId: jobRecord.resourceId,
          },
          jobOpts
        );
        return;
      }

      if (jobRecord.kind === 'assess_requirements') {
        await assessQueue.add(
          'assess-requirements',
          {
            jobId: jobRecord._id,
            workspaceId: jobRecord.workspaceId,
            runId: jobRecord.resourceId,
          },
          jobOpts
        );
        return;
      }

      await extractionQueue.add(
        'extract-requirements',
        {
          jobId: jobRecord._id,
          workspaceId: jobRecord.workspaceId,
          briefId: jobRecord.resourceId,
        },
        jobOpts
      );
    },
    async (exhaustedJob) => {
      if (exhaustedJob.kind === 'analyze_video' || exhaustedJob.kind === 'transcribe_audio') {
        await runRepo.markBranchFailed({
          workspaceId: exhaustedJob.workspaceId,
          runId: exhaustedJob.resourceId,
          branch:
            exhaustedJob.kind === 'analyze_video'
              ? 'videoUnderstanding'
              : 'audioTranscription',
          failureCode: exhaustedJob.failureCode ?? 'PROVIDER_TIMEOUT',
          failureMessage:
            exhaustedJob.failureMessage ?? 'Interrupted Stage 4 job failed reconciliation.',
        });
      } else if (exhaustedJob.kind === 'assess_requirements') {
        await runRepo.markAssessmentFailed({
          workspaceId: exhaustedJob.workspaceId,
          runId: exhaustedJob.resourceId,
          failureCode: exhaustedJob.failureCode ?? 'PROVIDER_TIMEOUT',
          failureMessage:
            exhaustedJob.failureMessage ?? 'Interrupted Stage 6 job failed reconciliation.',
        });
      }
    }
  );

  logger.info(
    {
      concurrency: config.workerConcurrency,
      storageDriver: config.storageDriver,
      groqModelId: config.groqModelId,
      geminiModelId: config.geminiModelId,
      whisperModelId: config.whisperModelId,
      hasGroqKey: Boolean(config.groqApiKey && config.groqApiKey !== 'your_groq_api_key_here'),
      hasGeminiKey: Boolean(
        config.geminiApiKey && config.geminiApiKey !== 'your_gemini_api_key_here'
      ),
      reconciled,
    },
    'Retake Worker listening'
  );

  // Lightweight HTTP health endpoint so Render Web Service detects an open port.
  const healthPort = Number(process.env.PORT) || 0;
  let healthServer: http.Server | null = null;
  if (healthPort > 0) {
    healthServer = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', service: 'retake-worker' }));
    });
    healthServer.listen(healthPort, '0.0.0.0', () => {
      logger.info({ port: healthPort }, 'Worker health endpoint listening');
    });
  }

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down Retake Worker');
    healthServer?.close();
    await Promise.allSettled([
      extractionWorker.close(),
      videoWorker.close(),
      analyzeVideoWorker.close(),
      transcribeAudioWorker.close(),
      assessWorker.close(),
      extractionQueue.close(),
      videoQueue.close(),
      analyzeVideoQueue.close(),
      transcribeAudioQueue.close(),
      assessQueue.close(),
    ]);
    await connection.quit().catch(() => undefined);
    await disconnectMongo().catch(() => undefined);
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Failed to start Retake Worker:', err);
    process.exit(1);
  });
}
