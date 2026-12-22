import { randomUUID, createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { findingCorrection, address, generation, message, type Generation, type MailView } from '@retake/contracts';
import {
  AppError,
  AnalysisRunModel,
  AssessmentService,
  CampaignModel,
  DraftModel,
  listNotes,
  SpeechConflictModel,
  stale,
  type AuthService,
  type AuthenticatedContext,
} from '@retake/domain';
import { createRequireAuthMiddleware } from '../middleware/auth';
import { requireCsrfToken } from '../middleware/csrf';
import { createIdempotencyMiddleware } from '../middleware/idempotency';
import type { AppConfig } from '../config/env';
import { asyncHandler as handle } from '../lib/async-handler';
import { account, callback, deliver, disconnect, owner, start } from './gmail';
import { writeEmail } from './writer';

async function context(a: AuthenticatedContext, runId: string) {
  const workspaceId = a.workspaceId;
  const {
    run,
    summary: s,
    findings,
  } = await new AssessmentService().getRunFindings({ workspaceId, runId });
  const campaign = await CampaignModel.findOne({ workspaceId, _id: run.campaignId });
  if (!campaign) throw AppError.notFound();
  const conflicts = await SpeechConflictModel.countDocuments({
    workspaceId,
    runId,
    status: 'unresolved',
  });
  const notes = await listNotes(workspaceId, run.videoId, runId);
  const summary = [
    s.satisfiedCount + ' passed',
    s.failedCount + ' failed',
    s.uncertainCount + ' uncertain',
    s.notApplicableCount + ' not applicable',
    s.overriddenCount + ' reviewer overrides',
    conflicts + ' open conflicts',
  ].join(' / ');
  const signature = createHash('sha256')
    .update(
      JSON.stringify([
        findings.map((f) => [f.id, f.updatedAt]),
        conflicts,
        notes.map((n) => [n.id, n.revision, n.blocked]).sort(),
      ]),
    )
    .digest('hex');
  const approvalAllowed =
    !!findings.length &&
    !s.failedCount &&
    !s.uncertainCount &&
    !conflicts &&
    !notes.some((n) => n.visibility === 'creator_facing' && !n.resolvedAt && !n.blocked);
  function verify(input: Pick<Generation, 'selected' | 'approval' | 'excludeDisputes'>) {
    if (run.stepStates.assessment !== 'succeeded' || (conflicts && !input.excludeDisputes)) stale();
    if (input.approval ? !approvalAllowed || input.selected.length : !input.selected.length)
      throw AppError.unprocessable(
        'VALIDATION_ERROR',
        'Review the selected changes before continuing.',
      );
    if (new Set(input.selected.map((n) => n.id)).size !== input.selected.length) stale();
    return input.selected.map(({ id, revision }) => {
      if(id.startsWith('finding:')){
        const finding=findings.find(f=>'finding:'+f.id===id)
        const correction=finding&&findingCorrection(finding)
        if(!correction||correction.revision!==revision)return stale()
        return correction
      }
      const note = notes.find((n) => n.id === id && n.revision === revision);
      if (
        !note ||
        (note.source === "ai" && !findings.some(f=>f.id===note.findingId && findingCorrection(f))) ||
        note.blocked ||
        note.resolvedAt ||
        note.visibility !== 'creator_facing' ||
        !note.selectedForDraft
      )
        return stale();
      return note;
    });
  }
  return { run, campaign, summary, signature, approvalAllowed, conflicts, verify };
}
export function draftsRouter(auth: AuthService, config: AppConfig) {
  const r = Router(),
    guard = [createRequireAuthMiddleware(auth, config), requireCsrfToken],
    mail = config.mail;
  const gmail = '/integrations/gmail';
  r.get(
    gmail + '/start',
    ...guard,
    handle(async (req, res) => {
      const runId = z.string().parse(req.query.runId);
      if (!(await AnalysisRunModel.exists({ _id: runId, workspaceId: req.auth!.workspaceId })))
        throw AppError.notFound();
      res.redirect(await start(mail, req.auth!, runId));
    }),
  );
  r.get(
    gmail + '/callback',
    ...guard,
    handle(async (req, res) => {
      const { runId, ok } = await callback(mail, req.auth!, req.query);
      const run = await AnalysisRunModel.findOne({
        _id: runId,
        workspaceId: req.auth!.workspaceId,
      });
      if (!run) throw AppError.notFound();
      res.redirect(
        '/campaigns/' +
          run.campaignId +
          '/runs/' +
          runId +
          '/review?gmail=' +
          (ok ? 'connected' : 'denied'),
      );
    }),
  );
  r.delete(
    gmail,
    ...guard,
    handle(async (req, res) => {
      await disconnect(mail, req.auth!);
      res.sendStatus(204);
    }),
  );
  r.get(
    '/runs/:id/drafts',
    ...guard,
    handle(async (req, res) => {
      const a = req.auth!,
        runId = req.params.id!,
        ctx = await context(a, runId);
      const d = await DraftModel.findOne({ ...owner(a), runId });
      if (d?.status === 'sending' && d.claimedAt && Date.now() - d.claimedAt.getTime() > 120000) {
        await DraftModel.updateOne(
          { ...owner(a), _id: d._id, revision: d.revision, status: 'sending' },
          { $set: { status: 'unknown' } },
        );
        d.status = 'unknown';
      }
      const view: MailView = {
        ...(await account(mail, a)),
        conflicts: ctx.conflicts,
        approvalAllowed: ctx.approvalAllowed,
        draft: d
          ? {
              id: d._id!,
              revision: d.revision,
              subject: d.subject,
              recipient: d.recipient,
              body: d.body,
              selected: d.selected.map((n) => ({ id: n.id, revision: n.revision })),
              summary: d.summary!,
              approval: !!d.approval,
              status: d.status as NonNullable<MailView['draft']>['status'],
              stale: d.signature !== ctx.signature,
              writer: d.writer!,
              sender: d.sender ?? '',
            }
          : null,
      };
      res.set('Cache-Control', 'no-store').json(view);
    }),
  );
  r.post(
    '/runs/:id/drafts',
    ...guard,
    createIdempotencyMiddleware(),
    handle(async (req, res) => {
      const a = req.auth!,
        runId = req.params.id!,
        input = generation.parse(req.body),
        ctx = await context(a, runId);
      const filter = { ...owner(a), runId };
      const old = await DraftModel.findOne(filter);
      if ((old?.revision ?? 0) !== input.expectedRevision || old?.status === 'sending') stale();
      const notes = ctx.verify(input);
      const result = await writeEmail(
        config,
        input,
        ctx.campaign.title,
        ctx.campaign.creatorName,
        notes,
        { brandName: ctx.campaign.brandName },
      );
      const content = message.parse({
        ...result,
        recipient: old?.recipient ?? ctx.campaign.creatorEmail ?? '',
      });
      const data = {
        ...content,
        ...filter,
        videoId: ctx.run.videoId,
        campaignId: ctx.run.campaignId,
        summary: ctx.summary,
        signature: ctx.signature,
        approval: input.approval,
        excludeDisputes: input.excludeDisputes,
        selected: input.selected,
        writer: input.approval ? 'template' : input.writer,
        status: 'draft',
        sender: '',
        revision: input.expectedRevision + 1,
      };
      if (old) {
        if (
          !(
            await DraftModel.updateOne(
              { ...filter, revision: old.revision, status: { $ne: 'sending' } },
              { $set: data },
            )
          ).modifiedCount
        )
          stale();
      } else
        try {
          await DraftModel.create({ ...data, _id: 'draft_' + randomUUID() });
        } catch (e) {
          if ((e as { code?: number }).code === 11000) stale();
          throw e;
        }
      res.status(201).json({ revision: data.revision });
    }),
  );
  r.patch(
    '/drafts/:id',
    ...guard,
    handle(async (req, res) => {
      const { expectedRevision, ...changes } = message
        .extend({ expectedRevision: z.number().int().positive() })
        .strict()
        .parse(req.body);
      if (
        !(
          await DraftModel.updateOne(
            {
              ...owner(req.auth!),
              _id: req.params.id,
              revision: expectedRevision,
              status: { $in: ['draft', 'failed'] },
            },
            { $set: { ...changes, status: 'draft' }, $inc: { revision: 1 } },
          )
        ).modifiedCount
      )
        stale();
      res.json({ revision: expectedRevision + 1 });
    }),
  );
  r.post(
    '/drafts/:id/send',
    ...guard,
    handle(async (req, res) => {
      const a = req.auth!,
        filter = { ...owner(a), _id: req.params.id };
      const input = z
        .object({
          expectedRevision: z.number().int().positive(),
          recipient: address,
          sender: address,
          confirmed: z.literal(true),
        })
        .strict()
        .parse(req.body);
      const d = await DraftModel.findOne(filter);
      if (!d) throw AppError.notFound();
      if (d.revision !== input.expectedRevision || input.recipient !== d.recipient) stale();
      if (d.status !== 'draft') {
        res.json({ status: d.status });
        return;
      }
      const ctx = await context(a, d.runId!);
      if (ctx.signature !== d.signature) stale();
      ctx.verify({
        selected: d.selected,
        approval: !!d.approval,
        excludeDisputes: !!d.excludeDisputes,
      });
      const { sender, mode } = await account(mail, a);
      if (
        mode === 'disabled' ||
        sender !== input.sender ||
        (mode === 'live' && mail.allowed && d.recipient !== mail.allowed)
      )
        throw AppError.forbidden('Check the connected account and allowed recipient.');
      const claim = { ...filter, revision: d.revision };
      const claimedAt = new Date();
      if (
        !(
          await DraftModel.updateOne(
            { ...claim, status: 'draft' },
            { $set: { status: 'sending', sender, claimedAt } },
          )
        ).modifiedCount
      ) {
        const latest = await DraftModel.findOne(claim);
        if (!latest) return stale();
        res.json({ status: latest.status });
        return;
      }
      const result = await deliver(mail, a, d, sender, d._id + '_' + d.revision).catch(() => ({
        status: 'failed',
      }));
      await DraftModel.updateOne(
        { ...claim, status: 'sending' },
        {
          $set: { status: result.status },
          $push: { history: { ...result, sender, revision: d.revision, claimedAt } },
        },
      );
      res.json({ status: result.status });
    }),
  );
  return r;
}
