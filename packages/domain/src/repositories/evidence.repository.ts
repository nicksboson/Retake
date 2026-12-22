import type {
  SpeechConflictResolutionChoice,
  VideoMetadataDto,
} from '@retake/contracts';
import type { ClientSession } from 'mongoose';
import { createId } from '../ids/id-generator';
import { FindingModel } from '../models/finding.model';
import { ObservationModel, type ObservationDoc } from '../models/observation.model';
import {
  SpeechConflictModel,
  type SpeechConflictDoc,
} from '../models/speech-conflict.model';
import {
  TranscriptSegmentModel,
  type TranscriptSegmentDoc,
} from '../models/transcript-segment.model';
import type {
  ValidatedObservationInput,
  ValidatedTranscriptSegmentInput,
} from '../policies/evidence-validation';
import type { ReconciledSpeechConflictCandidate } from '../policies/speech-reconciliation';

export class EvidenceRepository {
  async replaceObservationsForRun(
    input: {
      workspaceId: string;
      runId: string;
      modelId: string | null;
      promptVersion: string | null;
      observations: ValidatedObservationInput[];
    },
    session?: ClientSession
  ): Promise<ObservationDoc[]> {
    await ObservationModel.deleteMany(
      {
        workspaceId: input.workspaceId,
        runId: input.runId,
        source: { $ne: 'ffprobe' },
      },
      session ? { session } : undefined
    );

    if (input.observations.length > 0) {
      const docs = input.observations.map((obs, idx) => ({
        _id: createId('obs'),
        workspaceId: input.workspaceId,
        runId: input.runId,
        evidenceId: `ev_v_${idx + 1}`,
        source: obs.source,
        modality: obs.modality,
        startMs: obs.startMs,
        endMs: obs.endMs,
        content: obs.content,
        verbatimText: obs.verbatimText,
        uncertainty: obs.uncertainty,
        rawStartSec: obs.rawStartSec,
        rawEndSec: obs.rawEndSec,
        modelId: input.modelId,
        promptVersion: input.promptVersion,
      }));

      await ObservationModel.insertMany(
        docs,
        session ? { session, ordered: true } : { ordered: true }
      );
    }

    return ObservationModel.find({ workspaceId: input.workspaceId, runId: input.runId })
      .sort({ startMs: 1, _id: 1 })
      .session(session ?? null)
      .lean();
  }

  async ensureFfprobeObservationForRun(
    input: {
      workspaceId: string;
      runId: string;
      metadata: VideoMetadataDto;
    },
    session?: ClientSession
  ): Promise<void> {
    const existing = await ObservationModel.findOne({
      workspaceId: input.workspaceId,
      runId: input.runId,
      source: 'ffprobe',
    })
      .session(session ?? null)
      .lean();

    if (existing) {
      return;
    }

    const audioDesc = input.metadata.hasAudio
      ? `${input.metadata.audioCodec?.toUpperCase() ?? 'audio'}`
      : 'no audio track';

    await ObservationModel.create(
      [
        {
          _id: createId('obs'),
          workspaceId: input.workspaceId,
          runId: input.runId,
          evidenceId: 'ev_meta_1',
          source: 'ffprobe',
          modality: 'metadata',
          startMs: null,
          endMs: null,
          content: `Duration ${input.metadata.durationMs} ms · ${input.metadata.displayWidth}×${input.metadata.displayHeight} (${input.metadata.orientation}) · ${input.metadata.videoCodec.toUpperCase()} / ${audioDesc}`,
          verbatimText: null,
          uncertainty: null,
          rawStartSec: null,
          rawEndSec: null,
          modelId: 'ffprobe',
          promptVersion: null,
        },
      ],
      session ? { session } : undefined
    );
  }

  async replaceTranscriptSegmentsForRun(
    input: {
      workspaceId: string;
      runId: string;
      modelId: string | null;
      promptVersion: string | null;
      segments: ValidatedTranscriptSegmentInput[];
    },
    session?: ClientSession
  ): Promise<TranscriptSegmentDoc[]> {
    await TranscriptSegmentModel.deleteMany(
      { workspaceId: input.workspaceId, runId: input.runId },
      session ? { session } : undefined
    );

    if (input.segments.length === 0) {
      return [];
    }

    const docs = input.segments.map((seg, idx) => ({
      _id: createId('seg'),
      workspaceId: input.workspaceId,
      runId: input.runId,
      evidenceId: `ev_a_${idx + 1}`,
      source: 'whisper' as const,
      startMs: seg.startMs,
      endMs: seg.endMs,
      content: seg.content,
      language: seg.language,
      uncertainty: seg.uncertainty,
      noSpeechProb: seg.noSpeechProb,
      avgLogprob: seg.avgLogprob,
      words: seg.words,
      modelId: input.modelId,
      promptVersion: input.promptVersion,
    }));

    await TranscriptSegmentModel.insertMany(
      docs,
      session ? { session, ordered: true } : { ordered: true }
    );
    return TranscriptSegmentModel.find({ workspaceId: input.workspaceId, runId: input.runId })
      .sort({ startMs: 1, _id: 1 })
      .session(session ?? null)
      .lean();
  }

  async replaceSpeechConflictsForRun(
    input: {
      workspaceId: string;
      runId: string;
      conflicts: ReconciledSpeechConflictCandidate[];
    },
    session?: ClientSession
  ): Promise<SpeechConflictDoc[]> {
    await SpeechConflictModel.deleteMany(
      { workspaceId: input.workspaceId, runId: input.runId },
      session ? { session } : undefined
    );

    if (input.conflicts.length === 0) {
      return [];
    }

    const docs = input.conflicts.map((conflict) => ({
      _id: createId('cnf'),
      workspaceId: input.workspaceId,
      runId: input.runId,
      startMs: conflict.startMs,
      endMs: conflict.endMs,
      kind: conflict.kind,
      geminiObservationId: conflict.geminiObservationId,
      geminiEvidenceId: conflict.geminiEvidenceId,
      geminiText: conflict.geminiText,
      whisperSegmentIds: conflict.whisperSegmentIds,
      whisperEvidenceIds: conflict.whisperEvidenceIds,
      whisperText: conflict.whisperText,
      status: 'unresolved' as const,
      resolutionChoice: null,
      resolvedText: null,
      resolutionNote: null,
      resolvedBy: null,
      resolvedAt: null,
    }));

    await SpeechConflictModel.insertMany(
      docs,
      session ? { session, ordered: true } : { ordered: true }
    );

    return this.listSpeechConflictsByRun(input.workspaceId, input.runId, session);
  }

  async listSpeechConflictsByRun(
    workspaceId: string,
    runId: string,
    session?: ClientSession
  ): Promise<SpeechConflictDoc[]> {
    return SpeechConflictModel.find({ workspaceId, runId })
      .sort({ startMs: 1, _id: 1 })
      .session(session ?? null)
      .lean();
  }

  async findSpeechConflictInWorkspace(
    workspaceId: string,
    runId: string,
    conflictId: string
  ): Promise<SpeechConflictDoc | null> {
    return SpeechConflictModel.findOne({ _id: conflictId, workspaceId, runId }).lean();
  }

  async resolveSpeechConflict(input: {
    workspaceId: string;
    runId: string;
    conflictId: string;
    choice: SpeechConflictResolutionChoice;
    resolvedText: string | null;
    resolutionNote: string | null;
    resolvedBy: string;
  }): Promise<SpeechConflictDoc | null> {
    return SpeechConflictModel.findOneAndUpdate(
      { _id: input.conflictId, workspaceId: input.workspaceId, runId: input.runId },
      {
        $set: {
          status: 'resolved',
          resolutionChoice: input.choice,
          resolvedText: input.resolvedText,
          resolutionNote: input.resolutionNote,
          resolvedBy: input.resolvedBy,
          resolvedAt: new Date(),
        },
      },
      { new: true }
    ).lean();
  }

  async countByRunInWorkspace(
    workspaceId: string,
    runId: string
  ): Promise<{
    observations: number;
    transcriptSegments: number;
    conflicts: number;
    unresolvedConflicts: number;
    findings: number;
  }> {
    const [observations, transcriptSegments, conflicts, unresolvedConflicts, findings] =
      await Promise.all([
        ObservationModel.countDocuments({ workspaceId, runId }),
        TranscriptSegmentModel.countDocuments({ workspaceId, runId }),
        SpeechConflictModel.countDocuments({ workspaceId, runId }),
        SpeechConflictModel.countDocuments({ workspaceId, runId, status: 'unresolved' }),
        FindingModel.countDocuments({ workspaceId, runId }),
      ]);
    return { observations, transcriptSegments, conflicts, unresolvedConflicts, findings };
  }

  async listObservationsByRun(
    workspaceId: string,
    runId: string
  ): Promise<ObservationDoc[]> {
    return ObservationModel.find({ workspaceId, runId })
      .sort({ startMs: 1, _id: 1 })
      .lean();
  }

  async listTranscriptSegmentsByRun(
    workspaceId: string,
    runId: string
  ): Promise<TranscriptSegmentDoc[]> {
    return TranscriptSegmentModel.find({ workspaceId, runId })
      .sort({ startMs: 1, _id: 1 })
      .lean();
  }
}
