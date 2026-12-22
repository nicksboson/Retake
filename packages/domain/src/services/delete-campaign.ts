import mongoose, { Schema, model } from 'mongoose';
import { AppError } from '../errors/app-error';
import { CampaignModel } from '../models/campaign.model';
import { BriefRevisionModel } from '../models/brief-revision.model';
import { RequirementModel } from '../models/requirement.model';
import { VideoVersionModel } from '../models/video-version.model';
import { AnalysisRunModel } from '../models/analysis-run.model';
import { JobRecordModel } from '../models/job-record.model';
import { ObservationModel } from '../models/observation.model';
import { TranscriptSegmentModel } from '../models/transcript-segment.model';
import { SpeechConflictModel } from '../models/speech-conflict.model';
import { FindingModel } from '../models/finding.model';
import { NoteModel } from './notes';
import { DraftModel, SinkModel, OAuthModel } from '../models/mail';
import { IdempotencyRecordModel } from '../models/idempotency-record.model';
import { AuditRepository } from '../repositories/audit.repository';
import type { StorageAdapter } from '../storage/storage-adapter';

// Commit file deletion intent with the records. Never delete objects before commit.
const Cleanup = model(
  'CampaignCleanup',
  new Schema(
    {
      _id: { type: String, required: true },
      workspaceId: { type: String, required: true },
      keys: [String],
      nextAttempt: { type: Date, index: true, required: true },
      repeatAfter: Date,
    },
    { timestamps: true },
  ),
);

export async function cleanCampaignFiles(storage: StorageAdapter, campaignId?: string) {
  const tasks = await Cleanup.find({
    nextAttempt: { $lte: new Date() },
    ...(campaignId ? { _id: campaignId } : {}),
  })
    .sort({ nextAttempt: 1 })
    .limit(25);
  for (const task of tasks) {
    const filter = { _id: task._id, workspaceId: task.workspaceId };
    try {
      for (const key of task.keys) {
        if (
          !key.startsWith('workspaces/' + task.workspaceId + '/campaigns/' + task._id + '/') ||
          key.split('/').includes('..')
        )
          throw Error('Unexpected campaign path');
        await storage.deleteObject(key);
      }
      // A signed PUT may still be valid when an unfinished upload is removed.
      if (task.repeatAfter && task.repeatAfter.getTime() > Date.now())
        await Cleanup.updateOne(filter, { $set: { nextAttempt: task.repeatAfter } });
      else await Cleanup.deleteOne(filter);
    } catch {
      await Cleanup.updateOne(filter, { $set: { nextAttempt: new Date(Date.now() + 60000) } });
    }
  }
}

export async function deleteCampaign(
  storage: StorageAdapter,
  workspaceId: string,
  actorId: string,
  campaignId: string,
) {
  await mongoose.connection.transaction(async (session) => {
    const scope = { workspaceId, campaignId };
    const owner = { workspaceId, _id: campaignId, ownerId: actorId };
    if (!(await CampaignModel.exists(owner).session(session)))
      throw AppError.notFound('Campaign not found.');
    const briefs = await BriefRevisionModel.find(scope, 'storageKey').session(session);
    const videos = await VideoVersionModel.find(
      scope,
      'storageKey uploadExpiresAt processingState',
    ).session(session);
    const runs = await AnalysisRunModel.find(scope, 'activeRemoteUploads').session(session);
    const runScope = { workspaceId, runId: { $in: runs.map((r) => r._id) } };
    const ids = [
      campaignId,
      ...briefs.map((b) => b._id),
      ...videos.map((v) => v._id),
      ...runs.map((r) => r._id),
    ];
    const jobs = { workspaceId, resourceId: { $in: ids } };
    if (
      runs.some((r) => r.activeRemoteUploads?.length) ||
      (await JobRecordModel.exists({ ...jobs, state: { $in: ['queued', 'running'] } }).session(
        session,
      )) ||
      (await DraftModel.exists({ ...scope, status: 'sending' }).session(session))
    )
      throw AppError.conflict(
        'CONFLICT',
        'This campaign is still processing or sending email. Wait for completion or cancel the analysis, then retry.',
      );
    const drafts = await DraftModel.find(scope, 'history revision').session(session);
    const messages = drafts.flatMap((d) =>
      [d.revision, ...d.history.map((h) => h.revision)].map((revision) => d._id + '_' + revision),
    );
    const keys = [...briefs, ...videos].flatMap((v) => (v.storageKey ? [v.storageKey] : []));
    if (keys.length) {
      const expiry = Math.max(0, ...videos.map((v) => v.uploadExpiresAt?.getTime() ?? 0));
      await Cleanup.create(
        [
          {
            _id: campaignId,
            workspaceId,
            keys,
            nextAttempt: new Date(),
            repeatAfter: expiry > Date.now() ? new Date(expiry + 60000) : null,
          },
        ],
        { session },
      );
    }
    await SinkModel.deleteMany({ workspaceId, _id: { $in: messages } }, { session });
    await OAuthModel.deleteMany(runScope, { session });
    await DraftModel.deleteMany(scope, { session });
    await NoteModel.deleteMany(
      { workspaceId, videoId: { $in: videos.map((v) => v._id) } },
      { session },
    );
    await FindingModel.deleteMany(scope, { session });
    await SpeechConflictModel.deleteMany(runScope, { session });
    await ObservationModel.deleteMany(runScope, { session });
    await TranscriptSegmentModel.deleteMany(runScope, { session });
    await JobRecordModel.deleteMany(jobs, { session });
    await AnalysisRunModel.deleteMany(scope, { session });
    await VideoVersionModel.deleteMany(scope, { session });
    await RequirementModel.deleteMany(scope, { session });
    await BriefRevisionModel.deleteMany(scope, { session });
    await IdempotencyRecordModel.deleteMany(
      {
        workspaceId,
        $or: [
          { 'responseBody.campaign.id': campaignId },
          { 'responseBody.brief.campaignId': campaignId },
          { 'responseBody.run.campaignId': campaignId },
          { 'responseBody.video.campaignId': campaignId },
          { 'responseBody.finding.campaignId': campaignId },
          { 'responseBody.job.resourceId': { $in: ids } },
          { path: { $in: runs.map((r) => '/api/v1/runs/' + r._id + '/drafts') } },
        ],
      },
      { session },
    );
    if (!(await CampaignModel.deleteOne(owner, { session })).deletedCount)
      throw AppError.notFound();
    await new AuditRepository().record(
      {
        workspaceId,
        actorId,
        action: 'campaign.deleted',
        resourceType: 'campaign',
        resourceId: campaignId,
        metadata: {},
      },
      session,
    );
  });
  await cleanCampaignFiles(storage, campaignId).catch(() => undefined);
}
