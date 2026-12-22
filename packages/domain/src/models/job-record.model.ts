import type { JobKind, JobResourceType, JobState } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface JobRecordDoc {
  _id: string;
  workspaceId: string;
  actorId: string;
  kind: JobKind;
  resourceType: JobResourceType;
  resourceId: string;
  state: JobState;
  stepLabel: string;
  attempts: number;
  maxAttempts: number;
  modelId: string | null;
  promptVersion: string | null;
  failureCode: string | null;
  failureMessage: string | null;
  retryable: boolean;
  startedAt: Date | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const JobRecordSchema = new Schema<JobRecordDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    actorId: { type: String, required: true },
    kind: {
      type: String,
      enum: [
        'extract_requirements',
        'validate_video',
        'analyze_video',
        'transcribe_audio',
        'assess_requirements',
      ],
      required: true,
    },
    resourceType: {
      type: String,
      enum: ['brief_revision', 'video_version', 'analysis_run'],
      required: true,
    },
    resourceId: { type: String, required: true },
    state: {
      type: String,
      enum: ['queued', 'running', 'succeeded', 'failed', 'cancelled'],
      required: true,
      default: 'queued',
    },
    stepLabel: { type: String, required: true },
    attempts: { type: Number, required: true, default: 0 },
    maxAttempts: { type: Number, required: true, default: 3 },
    modelId: { type: String, default: null },
    promptVersion: { type: String, default: null },
    failureCode: { type: String, default: null },
    failureMessage: { type: String, default: null },
    retryable: { type: Boolean, required: true, default: false },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, collection: 'jobs' }
);

JobRecordSchema.index({ state: 1, updatedAt: -1 });
JobRecordSchema.index({ workspaceId: 1, resourceId: 1, createdAt: -1 });
JobRecordSchema.index({ workspaceId: 1, _id: 1 });

export const JobRecordModel: Model<JobRecordDoc> =
  (mongoose.models['JobRecord'] as Model<JobRecordDoc> | undefined) ??
  mongoose.model<JobRecordDoc>('JobRecord', JobRecordSchema);
