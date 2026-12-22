import type { BriefFileType, BriefParagraph } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface StagedUploadDoc {
  _id: string;
  workspaceId: string;
  actorId: string;
  sourceType: BriefFileType;
  storageKey: string;
  originalFilename: string;
  mimeType: string;
  fileSizeBytes: number;
  originalText: string;
  paragraphs: BriefParagraph[];
  pageCount: number | null;
  characterCount: number;
  sourceHash: string;
  consumedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

const StagedParagraphSchema = new Schema<BriefParagraph>(
  {
    id: { type: String, required: true },
    text: { type: String, required: true },
    pageNumber: { type: Number, default: null },
  },
  { _id: false }
);

const StagedUploadSchema = new Schema<StagedUploadDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    actorId: { type: String, required: true },
    sourceType: { type: String, enum: ['pdf', 'docx', 'txt'], required: true },
    storageKey: { type: String, required: true },
    originalFilename: { type: String, required: true },
    mimeType: { type: String, required: true },
    fileSizeBytes: { type: Number, required: true },
    originalText: { type: String, required: true },
    paragraphs: { type: [StagedParagraphSchema], default: [] },
    pageCount: { type: Number, default: null },
    characterCount: { type: Number, required: true },
    sourceHash: { type: String, required: true },
    consumedAt: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false, collection: 'staged_uploads' }
);

StagedUploadSchema.index({ workspaceId: 1, _id: 1 });
StagedUploadSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const StagedUploadModel: Model<StagedUploadDoc> =
  (mongoose.models['StagedUpload'] as Model<StagedUploadDoc> | undefined) ??
  mongoose.model<StagedUploadDoc>('StagedUpload', StagedUploadSchema);
