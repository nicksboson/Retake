import { Schema, model } from 'mongoose';
const owner = {
  workspaceId: { type: String, required: true },
  userId: { type: String, required: true },
};
const draft = new Schema(
  {
    _id: String,
    ...owner,
    runId: String,
    videoId: String,
    campaignId: String,
    revision: { type: Number, required: true },
    recipient: { type: String, default: '' },
    subject: { type: String, required: true },
    body: { type: String, required: true },
    summary: String,
    signature: String,
    writer: String,
    approval: Boolean,
    excludeDisputes: Boolean,
    selected: [
      {
        _id: false,
        id: { type: String, required: true },
        revision: { type: Number, required: true },
      },
    ],
    status: { type: String, required: true },
    sender: String,
    claimedAt: Date,
    history: [
      { revision: Number, sender: String, status: String, messageId: String, claimedAt: Date },
    ],
  },
  { timestamps: true },
);
draft.index({ workspaceId: 1, userId: 1, runId: 1 }, { unique: true });
export const DraftModel = model('EmailDraft', draft);
export const SinkModel = model(
  'LocalMail',
  new Schema({ _id: String, ...owner, raw: String }, { timestamps: true }),
);
const oauth = new Schema(
  {
    _id: String,
    ...owner,
    sessionId: String,
    verifier: String,
    runId: String,
    expiresAt: { type: Date, expires: 0 },
  },
  { timestamps: true },
);
export const OAuthModel = model('GoogleConsent', oauth);
const connection = new Schema(
  {
    ...owner,
    email: { type: String, required: true },
    encrypted: { type: String, required: true },
  },
  { timestamps: true },
);
connection.index({ workspaceId: 1, userId: 1 }, { unique: true });
export const GmailModel = model('GmailConnection', connection);
