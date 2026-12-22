import {
  ResolveSpeechConflictInputSchema,
  RunEvidenceQuerySchema,
  type ObservationDto,
  type ResolveSpeechConflictInput,
  type ResolveSpeechConflictResponse,
  type RunEvidenceQuery,
  type RunEvidenceResponse,
  type SpeechConflictDto,
  type TranscriptSegmentDto,
} from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { AppError } from '../errors/app-error';
import type { ObservationDoc } from '../models/observation.model';
import type { SpeechConflictDoc } from '../models/speech-conflict.model';
import type { TranscriptSegmentDoc } from '../models/transcript-segment.model';
import { assertSafeRequirementText } from '../policies/requirements-processing';
import {
  DEFAULT_SPEECH_ALIGNMENT_TOLERANCE_MS,
  reconcileSpeechStreams,
} from '../policies/speech-reconciliation';
import { AnalysisRunRepository } from '../repositories/analysis-run.repository';
import { AuditRepository } from '../repositories/audit.repository';
import { EvidenceRepository } from '../repositories/evidence.repository';
import { VideoRepository } from '../repositories/video.repository';
import { toAnalysisRunDto } from './analysis-run.service';

export function toObservationDto(doc: ObservationDoc): ObservationDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    runId: doc.runId,
    evidenceId: doc.evidenceId,
    source: doc.source,
    modality: doc.modality,
    startMs: doc.startMs,
    endMs: doc.endMs,
    content: doc.content,
    verbatimText: doc.verbatimText,
    uncertainty: doc.uncertainty,
    rawStartSec: doc.rawStartSec,
    rawEndSec: doc.rawEndSec,
    modelId: doc.modelId,
    promptVersion: doc.promptVersion,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function toTranscriptSegmentDto(doc: TranscriptSegmentDoc): TranscriptSegmentDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    runId: doc.runId,
    evidenceId: doc.evidenceId,
    source: doc.source,
    startMs: doc.startMs,
    endMs: doc.endMs,
    content: doc.content,
    language: doc.language,
    uncertainty: doc.uncertainty,
    noSpeechProb: doc.noSpeechProb,
    avgLogprob: doc.avgLogprob,
    words: doc.words,
    modelId: doc.modelId,
    promptVersion: doc.promptVersion,
    createdAt: doc.createdAt.toISOString(),
  };
}

export function toSpeechConflictDto(doc: SpeechConflictDoc): SpeechConflictDto {
  return {
    id: doc._id,
    workspaceId: doc.workspaceId,
    runId: doc.runId,
    startMs: doc.startMs,
    endMs: doc.endMs,
    kind: doc.kind,
    geminiObservationId: doc.geminiObservationId,
    geminiEvidenceId: doc.geminiEvidenceId,
    geminiText: doc.geminiText,
    whisperSegmentIds: doc.whisperSegmentIds,
    whisperEvidenceIds: doc.whisperEvidenceIds,
    whisperText: doc.whisperText,
    status: doc.status,
    resolutionChoice: doc.resolutionChoice,
    resolvedText: doc.resolvedText,
    resolutionNote: doc.resolutionNote,
    resolvedAt: doc.resolvedAt ? doc.resolvedAt.toISOString() : null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  };
}

function matchesSearchText(search: string | undefined, fields: Array<string | null | undefined>): boolean {
  if (!search) return true;
  const q = search.toLowerCase();
  return fields.some((f) => typeof f === 'string' && f.toLowerCase().includes(q));
}

export class EvidenceService {
  constructor(
    private readonly runRepo = new AnalysisRunRepository(),
    private readonly videoRepo = new VideoRepository(),
    private readonly evidenceRepo = new EvidenceRepository(),
    private readonly auditRepo = new AuditRepository()
  ) {}

  async reconcileSpeechConflictsForRun(
    input: {
      workspaceId: string;
      runId: string;
      toleranceMs?: number;
    },
    session?: ClientSession
  ): Promise<SpeechConflictDoc[]> {
    const [observations, segments] = await Promise.all([
      this.evidenceRepo.listObservationsByRun(input.workspaceId, input.runId),
      this.evidenceRepo.listTranscriptSegmentsByRun(input.workspaceId, input.runId),
    ]);

    const candidates = reconcileSpeechStreams({
      observations,
      transcriptSegments: segments,
      toleranceMs: input.toleranceMs ?? DEFAULT_SPEECH_ALIGNMENT_TOLERANCE_MS,
    });

    return this.evidenceRepo.replaceSpeechConflictsForRun(
      {
        workspaceId: input.workspaceId,
        runId: input.runId,
        conflicts: candidates,
      },
      session
    );
  }

  async getRunEvidence(input: {
    workspaceId: string;
    runId: string;
    rawQuery: Record<string, unknown>;
    toleranceMs?: number;
  }): Promise<RunEvidenceResponse> {
    const parsedQuery = RunEvidenceQuerySchema.safeParse(input.rawQuery);
    if (!parsedQuery.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsedQuery.error.issues[0]?.message ?? 'Invalid evidence query parameters.'
      );
    }
    const query: RunEvidenceQuery = parsedQuery.data;

    const run = await this.runRepo.findByIdInWorkspace(input.workspaceId, input.runId);
    if (!run) {
      throw AppError.notFound('Analysis run not found.');
    }

    const video = await this.videoRepo.findByIdInWorkspace(input.workspaceId, run.videoId);
    if (!video || !video.metadata) {
      throw AppError.notFound('Associated video version was not found.');
    }

    // Lazily materialize FFprobe metadata observation for pre-Stage-5 runs if absent
    await this.evidenceRepo.ensureFfprobeObservationForRun({
      workspaceId: input.workspaceId,
      runId: run._id,
      metadata: video.metadata,
    });

    const [allObservations, allSegments, initialConflicts] = await Promise.all([
      this.evidenceRepo.listObservationsByRun(input.workspaceId, run._id),
      this.evidenceRepo.listTranscriptSegmentsByRun(input.workspaceId, run._id),
      this.evidenceRepo.listSpeechConflictsByRun(input.workspaceId, run._id),
    ]);
    let allConflicts = initialConflicts;

    // If conflicts haven't been computed yet (for completed Stage 4 runs), compute them deterministically
    const hasGeminiAudio = allObservations.some((o) => o.source === 'gemini_audio');
    if (allConflicts.length === 0 && hasGeminiAudio && allSegments.length > 0) {
      allConflicts = await this.reconcileSpeechConflictsForRun({
        workspaceId: input.workspaceId,
        runId: run._id,
        toleranceMs: input.toleranceMs ?? DEFAULT_SPEECH_ALIGNMENT_TOLERANCE_MS,
      });
    }

    // Sort timed items first by startMs, keeping untimed items at the end chronologically.
    const sortedObservations = [...allObservations].sort((a, b) => {
      const aTime = a.startMs ?? Number.MAX_SAFE_INTEGER;
      const bTime = b.startMs ?? Number.MAX_SAFE_INTEGER;
      return aTime - bTime || a.evidenceId.localeCompare(b.evidenceId);
    });

    const sortedSegments = [...allSegments].sort(
      (a, b) => a.startMs - b.startMs || a.evidenceId.localeCompare(b.evidenceId)
    );

    const search = query.q?.trim() || undefined;
    const sourceFilter = query.source ?? 'all';

    // Tab + source filtering
    let filteredObservations = sortedObservations.filter((obs) => {
      if (sourceFilter !== 'all' && obs.source !== sourceFilter) {
        return false;
      }
      if (query.tab === 'visuals') {
        if (obs.source !== 'gemini_visual' && obs.source !== 'gemini_ocr') {
          return false;
        }
      } else if (query.tab === 'speech') {
        if (obs.source !== 'gemini_audio') {
          return false;
        }
      } else if (query.tab === 'conflicts') {
        return false;
      }
      return matchesSearchText(search, [obs.content, obs.verbatimText, obs.uncertainty]);
    });

    let filteredSegments = sortedSegments.filter((seg) => {
      if (sourceFilter !== 'all' && sourceFilter !== 'whisper') {
        return false;
      }
      if (query.tab === 'visuals' || query.tab === 'conflicts') {
        return false;
      }
      return matchesSearchText(search, [seg.content, seg.language, seg.uncertainty]);
    });

    let filteredConflicts = allConflicts.filter((cnf) => {
      if (query.tab !== 'all' && query.tab !== 'overview' && query.tab !== 'conflicts') {
        return false;
      }
      return matchesSearchText(search, [
        cnf.geminiText,
        cnf.whisperText,
        cnf.resolvedText,
        cnf.resolutionNote,
      ]);
    });

    const offset = query.cursor ? Math.max(0, Number.parseInt(query.cursor, 10) || 0) : 0;
    const limit = query.limit ?? 50;
    let nextCursor: string | null = null;

    if (query.tab === 'speech' && sourceFilter === 'whisper') {
      const sliced = filteredSegments.slice(offset, offset + limit);
      if (offset + limit < filteredSegments.length) {
        nextCursor = String(offset + limit);
      }
      filteredSegments = sliced;
    } else if (query.tab === 'conflicts') {
      const sliced = filteredConflicts.slice(offset, offset + limit);
      if (offset + limit < filteredConflicts.length) {
        nextCursor = String(offset + limit);
      }
      filteredConflicts = sliced;
    } else {
      const sliced = filteredObservations.slice(offset, offset + limit);
      if (offset + limit < filteredObservations.length) {
        nextCursor = String(offset + limit);
      }
      filteredObservations = sliced;
    }

    const unresolvedConflictCount = allConflicts.filter((c) => c.status === 'unresolved').length;

    return {
      run: toAnalysisRunDto(run),
      summary: {
        videoId: video._id,
        videoVersion: video.version,
        originalFilename: video.originalFilename,
        durationMs: video.metadata.durationMs,
        orientation: video.metadata.orientation,
        audioOutcome: run.audioOutcome,
        audioLanguage: run.audioLanguage,
        videoSummary: run.videoSummary,
        coverageLimitations: run.coverageLimitations ?? [],
        undetectedCues: run.undetectedCues ?? [],
        incompleteEvidenceWarnings: run.incompleteEvidenceWarnings ?? [],
        observationCount: allObservations.length,
        transcriptCount: allSegments.length,
        conflictCount: allConflicts.length,
        unresolvedConflictCount,
      },
      observations: filteredObservations.map(toObservationDto),
      transcriptSegments: filteredSegments.map(toTranscriptSegmentDto),
      conflicts: filteredConflicts.map(toSpeechConflictDto),
      nextCursor,
    };
  }

  async resolveSpeechConflict(input: {
    workspaceId: string;
    actorId: string;
    runId: string;
    conflictId: string;
    body: ResolveSpeechConflictInput;
  }): Promise<ResolveSpeechConflictResponse> {
    const parsed = ResolveSpeechConflictInputSchema.safeParse(input.body);
    if (!parsed.success) {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        parsed.error.issues[0]?.message ?? 'Invalid speech conflict resolution payload.'
      );
    }

    const existing = await this.evidenceRepo.findSpeechConflictInWorkspace(
      input.workspaceId,
      input.runId,
      input.conflictId
    );
    if (!existing) {
      throw AppError.notFound('Speech conflict was not found.');
    }

    let resolvedText: string | null = null;
    if (parsed.data.choice === 'keep_gemini') {
      resolvedText = existing.geminiText;
    } else if (parsed.data.choice === 'keep_whisper') {
      resolvedText = existing.whisperText;
    } else if (parsed.data.choice === 'custom') {
      const custom = parsed.data.resolvedText?.trim();
      if (!custom) {
        throw AppError.unprocessable(
          'VALIDATION_ERROR',
          'Provide the resolved wording when choosing custom resolution.'
        );
      }
      assertSafeRequirementText(custom, 'conflict.resolvedText');
      resolvedText = custom;
    } else {
      resolvedText = parsed.data.resolvedText?.trim() || null;
    }

    const note = parsed.data.note?.trim() || null;
    if (note) {
      assertSafeRequirementText(note, 'conflict.resolutionNote');
    }

    const updated = await this.evidenceRepo.resolveSpeechConflict({
      workspaceId: input.workspaceId,
      runId: input.runId,
      conflictId: existing._id,
      choice: parsed.data.choice,
      resolvedText,
      resolutionNote: note,
      resolvedBy: input.actorId,
    });

    if (!updated) {
      throw AppError.notFound('Speech conflict was not found.');
    }

    await this.auditRepo.record({
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      action: 'speech_conflict.resolved',
      resourceType: 'analysis_run',
      resourceId: input.runId,
      metadata: {
        conflictId: updated._id,
        choice: parsed.data.choice,
      },
    });

    const counts = await this.evidenceRepo.countByRunInWorkspace(
      input.workspaceId,
      input.runId
    );

    return {
      conflict: toSpeechConflictDto(updated),
      unresolvedConflictCount: counts.unresolvedConflicts,
    };
  }
}
