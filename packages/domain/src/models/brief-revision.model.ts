import type { BriefParagraph, BriefSourceType, BriefStatus } from '@retake/contracts';
import mongoose, { Schema, type Model } from 'mongoose';

export interface BriefConflictStored {
  id: string;
  summary: string;
  quotes: string[];
  locators: string[];
  question: string;
  status: 'unresolved' | 'resolved';
  resolutionNote: string | null;
}

export interface BriefRevisionDoc {
  _id: string;
  workspaceId: string;
  campaignId: string;
  revision: number;
  sourceType: BriefSourceType;
  storageKey: string | null;
  originalFilename: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  originalText: string;
  text: string;
  isEdited: boolean;
  paragraphs: BriefParagraph[];
  pageCount: number | null;
  originalCharacterCount: number;
  characterCount: number;
  sourceHash: string;
  status: BriefStatus;
  requirementsRevision: number;
  conflicts: BriefConflictStored[];
  openQuestions: string[];
  extractionModelId: string | null;
  extractionPromptVersion: string | null;
  confirmedAt: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

const BriefParagraphSchema = new Schema<BriefParagraph>(
  {
    id: { type: String, required: true },
    text: { type: String, required: true },
    pageNumber: { type: Number, default: null },
  },
  { _id: false }
);

const BriefConflictSchema = new Schema<BriefConflictStored>(
  {
    id: { type: String, required: true },
    summary: { type: String, required: true },
    quotes: { type: [String], default: [] },
    locators: { type: [String], default: [] },
    question: { type: String, required: true },
    status: { type: String, enum: ['unresolved', 'resolved'], required: true, default: 'unresolved' },
    resolutionNote: { type: String, default: null },
  },
  { _id: false }
);

const BriefRevisionSchema = new Schema<BriefRevisionDoc>(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    campaignId: { type: String, required: true },
    revision: { type: Number, required: true },
    sourceType: {
      type: String,
      enum: ['pdf', 'docx', 'txt', 'paste'],
      required: true,
    },
    storageKey: { type: String, default: null },
    originalFilename: { type: String, default: null },
    mimeType: { type: String, default: null },
    fileSizeBytes: { type: Number, default: null },
    originalText: { type: String, required: true },
    text: { type: String, required: true },
    isEdited: { type: Boolean, required: true },
    paragraphs: { type: [BriefParagraphSchema], default: [] },
    pageCount: { type: Number, default: null },
    originalCharacterCount: { type: Number, required: true },
    characterCount: { type: Number, required: true },
    sourceHash: { type: String, required: true },
    status: {
      type: String,
      enum: ['draft', 'confirmed'],
      required: true,
      default: 'draft',
    },
    requirementsRevision: { type: Number, required: true, default: 0 },
    conflicts: { type: [BriefConflictSchema], default: [] },
    openQuestions: { type: [String], default: [] },
    extractionModelId: { type: String, default: null },
    extractionPromptVersion: { type: String, default: null },
    confirmedAt: { type: Date, default: null },
    createdBy: { type: String, required: true },
  },
  { timestamps: true, versionKey: false, collection: 'brief_revisions' }
);

BriefRevisionSchema.index({ campaignId: 1, revision: 1 }, { unique: true });
BriefRevisionSchema.index({ workspaceId: 1, campaignId: 1, revision: -1 });
BriefRevisionSchema.index({ workspaceId: 1, _id: 1 });

export const BriefRevisionModel: Model<BriefRevisionDoc> =
  (mongoose.models['BriefRevision'] as Model<BriefRevisionDoc> | undefined) ??
  mongoose.model<BriefRevisionDoc>('BriefRevision', BriefRevisionSchema);
