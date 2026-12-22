import { createHash } from 'node:crypto';
import { Schema, model } from 'mongoose';
import { createNote, editNote, type Note } from '@retake/contracts';
import { AppError } from '../errors/app-error';
import { VideoVersionModel } from '../models/video-version.model';
import { AnalysisRunModel } from '../models/analysis-run.model';
import { FindingModel, type FindingDoc } from '../models/finding.model';

const schema = new Schema(
  {
    _id: { type: String, required: true },
    workspaceId: { type: String, required: true },
    videoId: { type: String, required: true },
    videoVersion: { type: Number, required: true },
    runId: { type: String, default: null },
    findingId: { type: String, default: null },
    authorId: { type: String, required: true },
    source: { type: String, enum: ['manual', 'ai'], required: true },
    startMs: { type: Number, default: null },
    endMs: { type: Number, default: null },
    body: { type: String, required: true },
    originalBody: { type: String, default: null },
    visibility: { type: String, enum: ['internal', 'creator_facing'], default: 'internal' },
    selectedForDraft: { type: Boolean, default: false },
    resolvedAt: { type: Date, default: null },
    revision: { type: Number, default: 1 },
    deleted: { type: Boolean, default: false },
    hash: String,
  },
  { timestamps: true },
);
schema.index({ workspaceId: 1, videoId: 1, startMs: 1 });
schema.index(
  { workspaceId: 1, findingId: 1 },
  { unique: true, partialFilterExpression: { source: 'ai' } },
);
export const NoteModel = model('ReviewNote', schema);
export function blocked(f?: FindingDoc | null) {
  return !f || f.effectiveVerdict !== 'failed' || Boolean(f.conflictNotice && !f.override);
}
export function stale(): never {
  throw AppError.conflict(
    'REVISION_CONFLICT',
    'This item changed. Reload and review the latest version.',
  );
}
async function scope(workspaceId: string, videoId: string, runId: string) {
  const video = await VideoVersionModel.findOne({ _id: videoId, workspaceId });
  if (!video?.metadata || !(await AnalysisRunModel.exists({ _id: runId, workspaceId, videoId })))
    throw AppError.notFound();
  return video;
}
function validate(start: number | null, end: number | null, duration: number) {
  if (
    (start !== null && start > duration) ||
    (end !== null && (start === null || end <= start || end > duration))
  )
    throw AppError.unprocessable(
      'VALIDATION_ERROR',
      'Choose a valid point or increasing range within this cut.',
    );
}
export async function listNotes(
  workspaceId: string,
  videoId: string,
  runId: string,
  seed = false,
): Promise<Note[]> {
  const video = await scope(workspaceId, videoId, runId);
  const findings = await FindingModel.find({ workspaceId, videoId, runId });
  if (seed) {
    const ops = findings
      .filter((f) => f.suggestedFix && ['failed', 'uncertain'].includes(f.verdict))
      .map((f) => {
        const ref = f.evidenceRefs.find((e) => e.startMs != null);
        return {
          updateOne: {
            filter: { _id: 'ai_' + f._id, workspaceId, videoId },
            update: {
              $setOnInsert: {
                workspaceId,
                videoId,
                videoVersion: video.version,
                runId,
                findingId: f._id,
                authorId: 'ai',
                source: 'ai' as const,
                body: f.suggestedFix!,
                originalBody: f.suggestedFix!,
                startMs: ref?.startMs ?? null,
                endMs:
                  ref && ref.endMs != null && ref.endMs > (ref.startMs ?? 0) ? ref.endMs : null,
                createdAt: new Date(),
                updatedAt: new Date(),
                visibility: 'internal' as const,
                selectedForDraft: false,
                resolvedAt: null,
                revision: 1,
                deleted: false,
              },
            },
            upsert: true,
            timestamps: false,
          },
        };
      });
    if (ops.length) await NoteModel.bulkWrite(ops);
  }
  const notes = await NoteModel.find({
    workspaceId,
    videoId,
    deleted: false,
    $or: [{ runId }, { runId: null }],
  }).sort({ startMs: 1, createdAt: 1 });
  return notes.map((n) => {
    const { videoId, videoVersion, authorId, source, revision, body, visibility } = n;
    const locked = !!n.findingId && blocked(findings.find((f) => f._id === n.findingId));
    return {
      videoId,
      videoVersion,
      authorId,
      source,
      revision,
      body,
      visibility,
      id: n._id,
      runId: n.runId ?? null,
      findingId: n.findingId ?? null,
      originalBody: n.originalBody ?? null,
      startMs: n.startMs ?? null,
      endMs: n.endMs ?? null,
      blocked: locked,
      selectedForDraft: !locked && n.selectedForDraft,
      createdAt: n.createdAt.toISOString(),
      updatedAt: n.updatedAt.toISOString(),
      resolvedAt: n.resolvedAt?.toISOString() ?? null,
    };
  });
}
export async function addNote(
  workspaceId: string,
  authorId: string,
  videoId: string,
  input: unknown,
) {
  const { clientId, runId, findingId, ...data } = createNote.parse(input);
  const video = await scope(workspaceId, videoId, runId);
  validate(data.startMs, data.endMs, video.metadata!.durationMs);
  if (findingId && !(await FindingModel.exists({ _id: findingId, workspaceId, videoId, runId })))
    throw AppError.notFound();
  const id =
    'note_' +
    createHash('sha256')
      .update(JSON.stringify([workspaceId, authorId, videoId, clientId]))
      .digest('hex');
  const hash = createHash('sha256')
    .update(JSON.stringify([runId, findingId, data]))
    .digest('hex');
  const n = await NoteModel.findOneAndUpdate(
    { _id: id, workspaceId, videoId },
    {
      $setOnInsert: {
        ...data,
        hash,
        authorId,
        videoVersion: video.version,
        source: 'manual',
        runId: findingId ? runId : null,
        findingId,
        visibility: 'internal',
        selectedForDraft: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    },
    { upsert: true, new: true, timestamps: false },
  );
  if (n.hash !== hash || n.deleted) stale();
  return { id };
}
export async function changeNote(workspaceId: string, id: string, input: unknown, remove = false) {
  const { expectedRevision, resolved, ...changes } = editNote.parse(input);
  const filter = { _id: id, workspaceId, deleted: false };
  const n = await NoteModel.findOne(filter);
  if (!n) throw AppError.notFound();
  if (n.revision !== expectedRevision) stale();
  const video = await VideoVersionModel.findOne({ _id: n.videoId, workspaceId });
  if (!video?.metadata) throw AppError.notFound();
  const next = { ...n.toObject(), ...changes };
  validate(next.startMs ?? null, next.endMs ?? null, video.metadata.durationMs);
  const resolvedAt = resolved === undefined ? n.resolvedAt : resolved ? new Date() : null;
  if (next.visibility === 'internal' || resolvedAt || remove) changes.selectedForDraft = false;
  if (
    changes.selectedForDraft &&
    n.findingId &&
    blocked(
      await FindingModel.findOne({
        _id: n.findingId,
        workspaceId,
        videoId: n.videoId,
        runId: n.runId,
      }),
    )
  )
    stale();
  if (
    !(
      await NoteModel.updateOne(
        { ...filter, revision: expectedRevision },
        { $set: { ...changes, resolvedAt, deleted: remove }, $inc: { revision: 1 } },
      )
    ).modifiedCount
  )
    stale();
  return { id };
}
