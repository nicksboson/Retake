import type { VideoMetadataDto, VideoProcessingState } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface VideoVersionDoc {
  _id: string;
  workspaceId: string;
  campaignId: string;
  version: number;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  declaredSizeBytes: number;
  actualSizeBytes: number | null;
  sha256: string | null;
  expectedSha256: string | null;
  objectEtag: string | null;
  objectVersionId: string | null;
  processingState: VideoProcessingState;
  failureCode: string | null;
  failureMessage: string | null;
  metadata: VideoMetadataDto | null;
  uploadExpiresAt: Date;
  validatedAt: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const VideoMetadataSchema = new Schema<VideoMetadataDto>(
  {
    containerFormat: { type: String, required: true },
    videoCodec: { type: String, required: true },
    audioCodec: { type: String, default: null },
    hasAudio: { type: Boolean, required: true },
    durationMs: { type: Number, required: true },
    codedWidth: { type: Number, required: true },
    codedHeight: { type: Number, required: true },
    displayWidth: { type: Number, required: true },
    displayHeight: { type: Number, required: true },
    rotation: { type: Number, required: true },
    orientation: {
      type: String,
      enum: ['portrait', 'landscape', 'square'],
      required: true,
    },
    fps: { type: Number, default: null },
    bitrateBps: { type: Number, default: null },
    audioSampleRateHz: { type: Number, default: null },
    audioChannels: { type: Number, default: null },
  },
  { _id: false }
);

const VideoVersionSchema = new Schema<VideoVersionDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    campaignId: { type: String, required: true },
    version: { type: Number, required: true },
    storageKey: { type: String, required: true },
    originalFilename: { type: String, required: true },
    mimeType: { type: String, required: true },
    declaredSizeBytes: { type: Number, required: true },
    actualSizeBytes: { type: Number, default: null },
    sha256: { type: String, default: null },
    expectedSha256: { type: String, default: null },
    objectEtag: { type: String, default: null },
    objectVersionId: { type: String, default: null },
    processingState: {
      type: String,
      enum: ['pending_upload', 'validating', 'ready', 'failed', 'expired'],
      required: true,
      default: 'pending_upload',
    },
    failureCode: { type: String, default: null },
    failureMessage: { type: String, default: null },
    metadata: { type: VideoMetadataSchema, default: null },
    uploadExpiresAt: { type: Date, required: true },
    validatedAt: { type: Date, default: null },
    createdBy: { type: String, required: true },
  },
  { timestamps: true, versionKey: false, collection: 'video_versions' }
);

VideoVersionSchema.index({ campaignId: 1, version: 1 }, { unique: true });
VideoVersionSchema.index({ workspaceId: 1, campaignId: 1, version: -1 });
VideoVersionSchema.index({ workspaceId: 1, _id: 1 });
VideoVersionSchema.index({ processingState: 1, uploadExpiresAt: 1 });

export const VideoVersionModel: Model<VideoVersionDoc> =
  (mongoose.models['VideoVersion'] as Model<VideoVersionDoc> | undefined) ??
  mongoose.model<VideoVersionDoc>('VideoVersion', VideoVersionSchema);
