import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AnalysisRunRepository,
  AppError,
  AssessmentService,
  AuditRepository,
  EvidenceRepository,
  EvidenceService,
  JobRepository,
  rebaseAndDeduplicateWhisperChunks,
  runWithOptionalTransaction,
  VideoRepository,
  type JobRecordDoc,
  type StorageAdapter,
  type WhisperChunkTranscript,
} from '@retake/domain';
import { UnrecoverableError } from 'bullmq';
import {
  computeWavSilenceMetrics,
  extractMonoWavFromMp4,
  inspectAudioStreamForMp4,
  splitWavIntoOverlappingChunks,
} from '../media/ffmpeg-audio';
import type { AudioTranscriberProvider } from '../providers/groq-whisper-transcriber';
import { ProviderCallError } from '../providers/provider-errors';

export interface TranscribeAudioJobPayload {
  jobId: string;
  workspaceId: string;
  runId: string;
}

export async function processTranscribeAudioJob(params: {
  payload: TranscribeAudioJobPayload;
  attempt: number;
  storage: StorageAdapter;
  transcriber: AudioTranscriberProvider;
  ffprobePath?: string;
  ffprobeTimeoutMs?: number;
  ffmpegPath?: string;
  ffmpegTimeoutMs?: number;
  maxAudioBytes?: number;
  chunkDurationSec?: number;
  chunkOverlapSec?: number;
  videoRepo?: VideoRepository;
  runRepo?: AnalysisRunRepository;
  evidenceRepo?: EvidenceRepository;
  jobRepo?: JobRepository;
  auditRepo?: AuditRepository;
  evidenceService?: EvidenceService;
  assessmentService?: AssessmentService;
  enqueueAssessRequirements?: (job: JobRecordDoc) => Promise<void>;
  assessmentModelId?: string;
  speechToleranceMs?: number;
}): Promise<{ completed: boolean; segmentCount: number }> {
  const videoRepo = params.videoRepo ?? new VideoRepository();
  const runRepo = params.runRepo ?? new AnalysisRunRepository();
  const evidenceRepo = params.evidenceRepo ?? new EvidenceRepository();
  const jobRepo = params.jobRepo ?? new JobRepository();
  const auditRepo = params.auditRepo ?? new AuditRepository();
  const evidenceService = params.evidenceService ?? new EvidenceService();
  const assessmentService = params.assessmentService ?? new AssessmentService();

  const { jobId, workspaceId, runId } = params.payload;
  const existingJob = await jobRepo.findByIdInWorkspace(workspaceId, jobId);
  if (
    !existingJob ||
    existingJob.state === 'cancelled' ||
    existingJob.state === 'succeeded'
  ) {
    return { completed: false, segmentCount: 0 };
  }

  const run = await runRepo.findByIdInWorkspace(workspaceId, runId);
  if (
    !run ||
    run.state === 'cancelled' ||
    run.stepStates.audioTranscription === 'cancelled' ||
    run.stepStates.audioTranscription === 'succeeded' ||
    run.stepStates.audioTranscription === 'skipped'
  ) {
    if (existingJob.state === 'queued' || existingJob.state === 'running') {
      await jobRepo.markCancelled(
        jobId,
        'Audio transcription cancelled or already completed'
      );
    }
    return { completed: false, segmentCount: 0 };
  }

  const abortController = new AbortController();
  const cancelPollTimer = setInterval(() => {
    void jobRepo
      .findByIdInWorkspace(workspaceId, jobId)
      .then((j) => {
        if (!j || j.state === 'cancelled') {
          abortController.abort();
        }
      })
      .catch(() => undefined);
  }, 1500);

  await jobRepo.markRunning(
    jobId,
    params.attempt,
    'Extracting audio and transcribing speech with Whisper'
  );
  await runRepo.markBranchRunning({
    workspaceId,
    runId,
    branch: 'audioTranscription',
    modelId: params.transcriber.modelId,
    promptVersion: params.transcriber.promptVersion,
  });

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage4-aud-'));
  const localVideoPath = path.join(tempDir, 'source.mp4');
  const fullWavPath = path.join(tempDir, 'speech.wav');

  try {
    const video = await videoRepo.findByIdInWorkspace(workspaceId, run.videoId);
    if (!video || video.processingState !== 'ready' || !video.metadata) {
      throw new ProviderCallError({
        code: 'VIDEO_NOT_READY',
        statusCode: 409,
        message: 'Validated video metadata was not found for this run.',
        retryable: false,
      });
    }

    const head = await params.storage.headObject(video.storageKey);
    if (!head.exists) {
      throw new ProviderCallError({
        code: 'VIDEO_OBJECT_MISSING',
        statusCode: 422,
        message: 'Source MP4 file was missing from private storage.',
        retryable: false,
      });
    }

    await params.storage.downloadToFile(video.storageKey, localVideoPath);

    const inspection = await inspectAudioStreamForMp4({
      filePath: localVideoPath,
      ...(params.ffprobePath ? { ffprobePath: params.ffprobePath } : {}),
      ...(params.ffprobeTimeoutMs ? { timeoutMs: params.ffprobeTimeoutMs } : {}),
    });

    if (!inspection.hasAudio || inspection.audioStreamIndex === null) {
      const noAudioSaved = await runWithOptionalTransaction(async (session) => {
        await evidenceRepo.replaceTranscriptSegmentsForRun(
          {
            workspaceId,
            runId,
            modelId: null,
            promptVersion: null,
            segments: [],
          },
          session
        );

        await runRepo.markAudioBranchOutcome(
          {
            workspaceId,
            runId,
            stepState: 'skipped',
            audioOutcome: 'no_audio',
            audioLanguage: null,
            modelId: null,
            promptVersion: null,
          },
          session
        );

        await jobRepo.markSucceeded(
          jobId,
          {
            modelId: null,
            promptVersion: null,
            stepLabel: 'No audio track in video',
          },
          session
        );

        await auditRepo.record(
          {
            workspaceId,
            actorId: run.createdBy,
            action: 'analysis_run.audio_no_stream',
            resourceType: 'analysis_run',
            resourceId: runId,
          },
          session
        );

        return 0;
      });
      return { completed: true, segmentCount: noAudioSaved };
    }

    await extractMonoWavFromMp4({
      inputPath: localVideoPath,
      outputPath: fullWavPath,
      audioStreamIndex: inspection.audioStreamIndex,
      ...(params.ffmpegPath ? { ffmpegPath: params.ffmpegPath } : {}),
      ...(params.ffmpegTimeoutMs ? { timeoutMs: params.ffmpegTimeoutMs } : {}),
    });

    const silenceMetrics = await computeWavSilenceMetrics(fullWavPath);
    if (silenceMetrics.isDigitalSilence) {
      await runWithOptionalTransaction(async (session) => {
        await evidenceRepo.replaceTranscriptSegmentsForRun(
          {
            workspaceId,
            runId,
            modelId: params.transcriber.modelId,
            promptVersion: params.transcriber.promptVersion,
            segments: [],
          },
          session
        );

        await runRepo.markAudioBranchOutcome(
          {
            workspaceId,
            runId,
            stepState: 'succeeded',
            audioOutcome: 'silent_audio',
            audioLanguage: null,
            modelId: params.transcriber.modelId,
            promptVersion: params.transcriber.promptVersion,
          },
          session
        );

        await jobRepo.markSucceeded(
          jobId,
          {
            modelId: params.transcriber.modelId,
            promptVersion: params.transcriber.promptVersion,
            stepLabel: 'Silent audio track (no speech detected)',
          },
          session
        );
      });
      await evidenceService
        .reconcileSpeechConflictsForRun({
          workspaceId,
          runId,
          ...(params.speechToleranceMs !== undefined
            ? { toleranceMs: params.speechToleranceMs }
            : {}),
        })
        .catch(() => undefined);
      if (params.enqueueAssessRequirements) {
        const postCommitRun = await runRepo.findByIdInWorkspace(workspaceId, runId).catch(() => null);
        if (postCommitRun?.state === 'ready' && postCommitRun.stepStates.assessment === 'pending') {
          await assessmentService
            .dispatchAssessmentIfReady({
              workspaceId,
              actorId: postCommitRun.createdBy,
              runId,
              enqueueAssessRequirements: params.enqueueAssessRequirements,
              ...(params.assessmentModelId ? { groqModelId: params.assessmentModelId } : {}),
            })
            .catch(() => undefined);
        }
      }
      return { completed: true, segmentCount: 0 };
    }

    const chunks = await splitWavIntoOverlappingChunks({
      wavPath: fullWavPath,
      outputDir: tempDir,
      maxChunkBytes: params.maxAudioBytes ?? 24 * 1024 * 1024,
      chunkDurationSec: params.chunkDurationSec ?? 300,
      overlapSec: params.chunkOverlapSec ?? 3,
      ...(params.ffmpegPath ? { ffmpegPath: params.ffmpegPath } : {}),
      ...(params.ffmpegTimeoutMs ? { timeoutMs: params.ffmpegTimeoutMs } : {}),
    });

    const chunkTranscripts: WhisperChunkTranscript[] = [];
    for (const chunk of chunks) {
      const latestJobCheck = await jobRepo.findByIdInWorkspace(workspaceId, jobId);
      const latestRunCheck = await runRepo.findByIdInWorkspace(workspaceId, runId);
      if (
        abortController.signal.aborted ||
        !latestJobCheck ||
        latestJobCheck.state === 'cancelled' ||
        !latestRunCheck ||
        latestRunCheck.state === 'cancelled'
      ) {
        return { completed: false, segmentCount: 0 };
      }

      const chunkRes = await params.transcriber.transcribeChunk({
        wavPath: chunk.filePath,
        signal: abortController.signal,
      });

      chunkTranscripts.push({
        chunkOffsetMs: chunk.chunkOffsetMs,
        streamOffsetMs: inspection.audioOffsetMs,
        durationMs: video.metadata.durationMs,
        language: chunkRes.language,
        segments: chunkRes.segments,
        words: chunkRes.words,
      });
    }

    const validatedSpeech = rebaseAndDeduplicateWhisperChunks(chunkTranscripts);

    // Final cancellation check prior to persistence.
    const [finalJob, finalRun] = await Promise.all([
      jobRepo.findByIdInWorkspace(workspaceId, jobId),
      runRepo.findByIdInWorkspace(workspaceId, runId),
    ]);
    if (
      !finalJob ||
      finalJob.state === 'cancelled' ||
      !finalRun ||
      finalRun.state === 'cancelled' ||
      finalRun.stepStates.audioTranscription === 'cancelled'
    ) {
      return { completed: false, segmentCount: 0 };
    }

    const savedCount = await runWithOptionalTransaction(async (session) => {
      const savedSegments = await evidenceRepo.replaceTranscriptSegmentsForRun(
        {
          workspaceId,
          runId,
          modelId: params.transcriber.modelId,
          promptVersion: params.transcriber.promptVersion,
          segments: validatedSpeech.segments,
        },
        session
      );

      await runRepo.markAudioBranchOutcome(
        {
          workspaceId,
          runId,
          stepState: 'succeeded',
          audioOutcome: validatedSpeech.audioOutcome,
          audioLanguage: validatedSpeech.language,
          modelId: params.transcriber.modelId,
          promptVersion: params.transcriber.promptVersion,
        },
        session
      );

      const label =
        validatedSpeech.audioOutcome === 'silent_audio'
          ? 'Silent audio track (no speech detected)'
          : `Transcribed ${savedSegments.length} speech segment${savedSegments.length === 1 ? '' : 's'}`;

      await jobRepo.markSucceeded(
        jobId,
        {
          modelId: params.transcriber.modelId,
          promptVersion: params.transcriber.promptVersion,
          stepLabel: label,
        },
        session
      );

      await auditRepo.record(
        {
          workspaceId,
          actorId: finalRun.createdBy,
          action: 'analysis_run.audio_succeeded',
          resourceType: 'analysis_run',
          resourceId: runId,
          metadata: {
            jobId,
            audioOutcome: validatedSpeech.audioOutcome,
            language: validatedSpeech.language,
            segmentCount: savedSegments.length,
            audioOffsetMs: inspection.audioOffsetMs,
          },
        },
        session
      );

      return savedSegments.length;
    });

    await evidenceService
      .reconcileSpeechConflictsForRun({
        workspaceId,
        runId,
        ...(params.speechToleranceMs !== undefined
          ? { toleranceMs: params.speechToleranceMs }
          : {}),
      })
      .catch(() => undefined);

    if (params.enqueueAssessRequirements) {
      const postCommitRun = await runRepo.findByIdInWorkspace(workspaceId, runId).catch(() => null);
      if (postCommitRun?.state === 'ready' && postCommitRun.stepStates.assessment === 'pending') {
        await assessmentService
          .dispatchAssessmentIfReady({
            workspaceId,
            actorId: postCommitRun.createdBy,
            runId,
            enqueueAssessRequirements: params.enqueueAssessRequirements,
            ...(params.assessmentModelId ? { groqModelId: params.assessmentModelId } : {}),
          })
          .catch(() => undefined);
      }
    }

    return { completed: true, segmentCount: savedCount };
  } catch (err) {
    if (err instanceof ProviderCallError && err.code === 'RUN_CANCELLED') {
      await jobRepo.markCancelled(jobId, 'Speech transcription cancelled').catch(() => undefined);
      return { completed: false, segmentCount: 0 };
    }

    const latestRun = await runRepo.findByIdInWorkspace(workspaceId, runId).catch(() => null);
    if (latestRun?.state === 'cancelled') {
      await jobRepo.markCancelled(jobId, 'Speech transcription cancelled').catch(() => undefined);
      return { completed: false, segmentCount: 0 };
    }

    const providerErr = err instanceof ProviderCallError ? err : null;
    const appErr = err instanceof AppError ? err : null;
    const failureCode = providerErr?.code ?? appErr?.code ?? 'MEDIA_PROCESSING_FAILED';
    const failureMessage =
      err instanceof Error
        ? err.message
        : 'Speech transcription failed. Retry the transcription step.';
    const isRetryable = providerErr?.retryable ?? appErr?.retryable ?? false;

    const canRetryMore = isRetryable && params.attempt < existingJob.maxAttempts;
    if (canRetryMore) {
      await jobRepo.markRunning(
        jobId,
        params.attempt,
        `Temporary issue (${failureCode}); retrying speech transcription`
      );
      throw err;
    }

    await runWithOptionalTransaction(async (session) => {
      await jobRepo.markFailed(jobId, {
        failureCode,
        failureMessage,
        retryable: isRetryable,
        attempts: params.attempt,
        stepLabel: 'Speech transcription failed',
      });

      await runRepo.markBranchFailed(
        {
          workspaceId,
          runId,
          branch: 'audioTranscription',
          failureCode,
          failureMessage,
        },
        session
      );
    });

    if (!isRetryable) {
      throw new UnrecoverableError(failureMessage);
    }

    throw err;
  } finally {
    clearInterval(cancelPollTimer);
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
