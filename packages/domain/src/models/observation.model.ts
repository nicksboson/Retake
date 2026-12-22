import type { ObservationModality, ObservationSource } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface ObservationDoc {
  _id: string;
  workspaceId: string;
  runId: string;
  evidenceId: string;
  source: ObservationSource;
  modality: ObservationModality;
  startMs: number | null;
  endMs: number | null;
  content: string;
  verbatimText: string | null;
  uncertainty: string | null;
  rawStartSec: number | null;
  rawEndSec: number | null;
  modelId: string | null;
  promptVersion: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const ObservationSchema = new Schema<ObservationDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    runId: { type: String, required: true },
    evidenceId: { type: String, required: true },
    source: {
      type: String,
      enum: ['gemini_visual', 'gemini_audio', 'gemini_ocr', 'ffprobe'],
      required: true,
    },
    modality: {
      type: String,
      enum: ['visual', 'audio', 'ocr', 'metadata'],
      required: true,
    },
    startMs: { type: Number, default: null },
    endMs: { type: Number, default: null },
    content: { type: String, required: true },
    verbatimText: { type: String, default: null },
    uncertainty: { type: String, default: null },
    rawStartSec: { type: Number, default: null },
    rawEndSec: { type: Number, default: null },
    modelId: { type: String, default: null },
    promptVersion: { type: String, default: null },
  },
  { timestamps: true, versionKey: false, collection: 'observations' }
);

ObservationSchema.index({ runId: 1, startMs: 1 });
ObservationSchema.index({ workspaceId: 1, runId: 1 });
ObservationSchema.index({ runId: 1, evidenceId: 1 }, { unique: true });

export const ObservationModel: Model<ObservationDoc> =
  (mongoose.models['Observation'] as Model<ObservationDoc> | undefined) ??
  mongoose.model<ObservationDoc>('Observation', ObservationSchema);
