import mongoose, { Schema, type Model } from 'mongoose';

export interface TranscriptWordDoc {
  word: string;
  startMs: number;
  endMs: number;
}

export interface TranscriptSegmentDoc {
  _id: string;
  workspaceId: string;
  runId: string;
  evidenceId: string;
  source: 'whisper';
  startMs: number;
  endMs: number;
  content: string;
  language: string | null;
  uncertainty: string | null;
  noSpeechProb: number | null;
  avgLogprob: number | null;
  words: TranscriptWordDoc[];
  modelId: string | null;
  promptVersion: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const TranscriptWordSchema = new Schema<TranscriptWordDoc>(
  {
    word: { type: String, required: true },
    startMs: { type: Number, required: true },
    endMs: { type: Number, required: true },
  },
  { _id: false }
);

const TranscriptSegmentSchema = new Schema<TranscriptSegmentDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    runId: { type: String, required: true },
    evidenceId: { type: String, required: true },
    source: { type: String, enum: ['whisper'], required: true, default: 'whisper' },
    startMs: { type: Number, required: true },
    endMs: { type: Number, required: true },
    content: { type: String, required: true },
    language: { type: String, default: null },
    uncertainty: { type: String, default: null },
    noSpeechProb: { type: Number, default: null },
    avgLogprob: { type: Number, default: null },
    words: { type: [TranscriptWordSchema], required: true, default: [] },
    modelId: { type: String, default: null },
    promptVersion: { type: String, default: null },
  },
  { timestamps: true, versionKey: false, collection: 'transcript_segments' }
);

TranscriptSegmentSchema.index({ runId: 1, startMs: 1 });
TranscriptSegmentSchema.index({ workspaceId: 1, runId: 1 });
TranscriptSegmentSchema.index({ runId: 1, evidenceId: 1 }, { unique: true });

export const TranscriptSegmentModel: Model<TranscriptSegmentDoc> =
  (mongoose.models['TranscriptSegment'] as Model<TranscriptSegmentDoc> | undefined) ??
  mongoose.model<TranscriptSegmentDoc>('TranscriptSegment', TranscriptSegmentSchema);
