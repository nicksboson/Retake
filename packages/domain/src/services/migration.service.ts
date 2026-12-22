import {DraftModel,GmailModel,OAuthModel} from '../models/mail';
import {NoteModel} from './notes';
import { AnalysisRunModel } from '../models/analysis-run.model';
import { AuditEventModel } from '../models/audit-event.model';
import { BriefRevisionModel } from '../models/brief-revision.model';
import { CampaignModel } from '../models/campaign.model';
import { FindingModel } from '../models/finding.model';
import { IdempotencyRecordModel } from '../models/idempotency-record.model';
import { JobRecordModel } from '../models/job-record.model';
import { MembershipModel } from '../models/membership.model';
import { MigrationRecordModel } from '../models/migration.model';
import { ObservationModel } from '../models/observation.model';
import { RequirementModel } from '../models/requirement.model';
import { SessionModel } from '../models/session.model';
import { SpeechConflictModel } from '../models/speech-conflict.model';
import { StagedUploadModel } from '../models/staged-upload.model';
import { TranscriptSegmentModel } from '../models/transcript-segment.model';
import { UserModel } from '../models/user.model';
import { VideoVersionModel } from '../models/video-version.model';
import { WorkspaceModel } from '../models/workspace.model';

const STAGE1_MIGRATION_ID = '001_stage1_indexes';
const STAGE2_MIGRATION_ID = '002_stage2_requirements_jobs';
const STAGE3_MIGRATION_ID = '003_stage3_videos_runs';
const STAGE4_MIGRATION_ID = '004_stage4_evidence_transcripts';
const STAGE5_MIGRATION_ID = '005_stage5_speech_conflicts';
const STAGE6_MIGRATION_ID = '006_stage6_findings';

/**
 * Repeatable, non-destructive schema index and seed migration runner.
 */
export async function runStage1Migrations(): Promise<void> {
  await Promise.all([
    UserModel.syncIndexes(),
    WorkspaceModel.syncIndexes(),
    MembershipModel.syncIndexes(),
    SessionModel.syncIndexes(),
    CampaignModel.syncIndexes(),
    BriefRevisionModel.syncIndexes(),
    StagedUploadModel.syncIndexes(),
    IdempotencyRecordModel.syncIndexes(),
    AuditEventModel.syncIndexes(),
    MigrationRecordModel.syncIndexes(),
  ]);

  await MigrationRecordModel.updateOne(
    { _id: STAGE1_MIGRATION_ID },
    { $setOnInsert: { _id: STAGE1_MIGRATION_ID, appliedAt: new Date() } },
    { upsert: true }
  );
}

export async function runAllMigrations(): Promise<void> {
  await runStage1Migrations();

  await Promise.all([RequirementModel.syncIndexes(), JobRecordModel.syncIndexes()]);

  await MigrationRecordModel.updateOne(
    { _id: STAGE2_MIGRATION_ID },
    { $setOnInsert: { _id: STAGE2_MIGRATION_ID, appliedAt: new Date() } },
    { upsert: true }
  );

  await Promise.all([VideoVersionModel.syncIndexes(), AnalysisRunModel.syncIndexes()]);

  await MigrationRecordModel.updateOne(
    { _id: STAGE3_MIGRATION_ID },
    { $setOnInsert: { _id: STAGE3_MIGRATION_ID, appliedAt: new Date() } },
    { upsert: true }
  );

  await Promise.all([
    ObservationModel.syncIndexes(),
    TranscriptSegmentModel.syncIndexes(),
  ]);

  await MigrationRecordModel.updateOne(
    { _id: STAGE4_MIGRATION_ID },
    { $setOnInsert: { _id: STAGE4_MIGRATION_ID, appliedAt: new Date() } },
    { upsert: true }
  );

  await SpeechConflictModel.syncIndexes();

  await MigrationRecordModel.updateOne(
    { _id: STAGE5_MIGRATION_ID },
    { $setOnInsert: { _id: STAGE5_MIGRATION_ID, appliedAt: new Date() } },
    { upsert: true }
  );

  await FindingModel.syncIndexes();
  await Promise.all([NoteModel.createIndexes(), DraftModel.createIndexes(), GmailModel.createIndexes(), OAuthModel.createIndexes()]);

  await MigrationRecordModel.updateOne(
    { _id: STAGE6_MIGRATION_ID },
    { $setOnInsert: { _id: STAGE6_MIGRATION_ID, appliedAt: new Date() } },
    { upsert: true }
  );
}
