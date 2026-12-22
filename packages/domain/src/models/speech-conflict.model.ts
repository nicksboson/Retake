import type {
  SpeechConflictKind,
  SpeechConflictResolutionChoice,
  SpeechConflictStatus,
} from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface SpeechConflictDoc {
  _id: string;
  workspaceId: string;
  runId: string;
  startMs: number;
  endMs: number;
  kind: SpeechConflictKind;
  geminiObservationId: string;
  geminiEvidenceId: string;
  geminiText: string;
  whisperSegmentIds: string[];
  whisperEvidenceIds: string[];
  whisperText: string;
  status: SpeechConflictStatus;
  resolutionChoice: SpeechConflictResolutionChoice | null;
  resolvedText: string | null;
  resolutionNote: string | null;
  resolvedBy: string | null;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const SpeechConflictSchema = new Schema<SpeechConflictDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    runId: { type: String, required: true },
    startMs: { type: Number, required: true },
    endMs: { type: Number, required: true },
    kind: {
      type: String,
      enum: ['code_or_number_mismatch', 'transcript_mismatch'],
      required: true,
    },
    geminiObservationId: { type: String, required: true },
    geminiEvidenceId: { type: String, required: true },
    geminiText: { type: String, required: true },
    whisperSegmentIds: { type: [String], required: true, default: [] },
    whisperEvidenceIds: { type: [String], required: true, default: [] },
    whisperText: { type: String, required: true },
    status: {
      type: String,
      enum: ['unresolved', 'resolved'],
      required: true,
      default: 'unresolved',
    },
    resolutionChoice: {
      type: String,
      enum: ['keep_gemini', 'keep_whisper', 'custom', 'both_uncertain'],
      default: null,
    },
    resolvedText: { type: String, default: null },
    resolutionNote: { type: String, default: null },
    resolvedBy: { type: String, default: null },
    resolvedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, collection: 'speech_conflicts' }
);

SpeechConflictSchema.index({ runId: 1, startMs: 1 });
SpeechConflictSchema.index({ workspaceId: 1, runId: 1 });

export const SpeechConflictModel: Model<SpeechConflictDoc> =
  (mongoose.models['SpeechConflict'] as Model<SpeechConflictDoc> | undefined) ??
  mongoose.model<SpeechConflictDoc>('SpeechConflict', SpeechConflictSchema);
