import { emailHtml, address, findingCorrection, type FindingDto } from '@retake/contracts';
import { X } from 'lucide-react';
import { useImperativeHandle, useEffect, useRef, useState } from 'react';
import type { MailView, Message, Note, Generation } from '@retake/contracts';
import { apiFetch } from '@/lib/api-client';
import { clock, send, useGuard } from './feedback';

async function copyEmail(form: Message) {
  const text = form.subject + '\n\n' + form.body;
  if (navigator.clipboard.write && typeof ClipboardItem !== 'undefined') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([emailHtml(form.body, form.subject)], { type: 'text/html' }),
        }),
      ]);
      return;
    } catch {
      /* Plain text fallback for restricted browsers. */
    }
  }
  await navigator.clipboard.writeText(text);
}

export function Drafts({
  notes,
  runId,
  findings,
  draftFromFindings,
}: {
  notes: Note[];
  runId: string;
  findings: FindingDto[];
  draftFromFindings: React.Ref<(ids: string[]) => void>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [view, show] = useState<MailView>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [status, tell] = useState('');
  const [form, change] = useState<Message>();
  const [included, setIncluded] = useState<string[] | null>(null);
  const [tone, setTone] = useState<Generation['tone']>('formal');
  const [ai, setAI] = useState(false);
  const [ack, agree] = useState(false);
  const [preview, setPreview] = useState(false);
  const [confirming, review] = useState(false);
  const path = 'runs/' + runId + '/drafts';
  const draft = view?.draft;
  const dirty = !!(
    form &&
    draft &&
    (form.subject !== draft.subject ||
      form.body !== draft.body ||
      form.recipient !== draft.recipient)
  );
  useGuard(dirty);
  const [direct, setDirect] = useState<string[]>([]);
  const corrections = findings.flatMap((f) => {
    const item = findingCorrection(f);
    return item ? [item] : [];
  });
  const approved = notes.filter(
    (n) =>
      (n.source !== 'ai' || corrections.some((c) => c.id === 'finding:' + n.findingId)) &&
      n.selectedForDraft &&
      !n.blocked &&
      !n.resolvedAt &&
      n.visibility === 'creator_facing',
  );
  const eligible = [
    ...approved.filter((n) => n.source !== 'ai' || !direct.includes('finding:' + n.findingId)),
    ...corrections.filter((c) => direct.includes(c.id)),
  ].sort((a, b) => (a.startMs ?? Infinity) - (b.startMs ?? Infinity));
  const selected = eligible
    .filter((n) => included === null || included.includes(n.id))
    .map(({ id, revision }) => ({ id, revision }));
  async function refresh() {
    const v = await apiFetch<MailView>('/api/v1/' + path);
    show(v);
    setDirect(v.draft?.selected.map((s) => s.id).filter((id) => id.startsWith('finding:')) ?? []);
    setIncluded(v.draft && !v.draft.stale ? v.draft.selected.map((s) => s.id) : null);
    change(
      v.draft
        ? { subject: v.draft.subject, recipient: v.draft.recipient, body: v.draft.body }
        : undefined,
    );
  }
  async function action(fn: () => Promise<unknown>) {
    if (busy) return;
    lock(true);
    fail('');
    tell('');
    try {
      await fn();
      await refresh();
      modal.current?.scrollTo?.(0,0);
      review(false);
    } catch (e) {
      fail((e as Error).message);
    } finally {
      lock(false);
    }
  }
  const gmail = new URLSearchParams(location.search).get('gmail');
  function openGmail(email: Message) {
    if (email.recipient && !address.safeParse(email.recipient).success) {
      fail('Enter one email address or leave To empty.');
      return;
    }
    const compose = new URL('https://mail.google.com/mail/');
    compose.search = new URLSearchParams({
      view: 'cm',
      fs: '1',
      to: email.recipient,
      su: email.subject,
      body: email.body,
    }).toString();
    if (compose.href.length > 8000) {
      fail('This message is too long for a Gmail link. Copy the email and paste it into Gmail.');
      return;
    }
    if (
      !confirm(
        'Open this edited message in Gmail? The recipient, subject and body will be in the link and may appear in your browser history. Review the account and press Send in Gmail.',
      )
    )
      return;
    window.open(compose.href, '_blank', 'noopener,noreferrer');
    tell('Check your Gmail tab. Retake has not sent this message.');
  }
  function saveGeneration(body: Generation) {
    return apiFetch('/api/v1/' + path, {
      method: 'POST',
      headers: { 'Idempotency-Key': crypto.randomUUID() },
      body: JSON.stringify(body),
    });
  }
  useImperativeHandle(draftFromFindings, () => (ids) => {
    if (busy) return;
    open(true);
    void action(async () => {
      const v = await apiFetch<MailView>('/api/v1/' + path);
      const selected = corrections
        .filter((c) => ids.includes(c.id))
        .map(({ id, revision }) => ({ id, revision }));
      if (!selected.length || selected.length !== ids.length)
        throw Error('Findings changed. Reopen the review and select again.');

      if (
        v.conflicts &&
        !confirm(
          'There are unresolved speech conflicts. Continue only if you independently verified these selections and left disputed items out.',
        )
      )
        return;
      await saveGeneration({
        selected,
        tone,
        approval: false,
        expectedRevision: v.draft?.revision ?? 0,
        excludeDisputes: !!v.conflicts,
        writer: v.ai && ai ? 'groq' : 'template',
      });
    });
  });
  function open(quick = false) {
    setPreview(false);
    document.querySelector<HTMLVideoElement>('video[data-review-player]')?.pause();
    modal.current?.showModal();
    modal.current?.scrollTo?.(0,0);
    setIncluded(null);
    agree(false);
    review(false);
    show(undefined);
    if (!quick) void action(async () => {});
  }
  useEffect(() => {
    if (gmail) {
      tell(
        gmail === 'connected'
          ? 'Gmail connected'
          : 'Gmail connection cancelled or unavailable. Your draft is saved.',
      );
      modal.current?.showModal();
      refresh().catch((e) => fail(e.message));
      const url = new URL(location.href);
      url.searchParams.delete('gmail');
      history.replaceState(history.state, '', url);
    }
    // Only reopen after returning from Google.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function close() {
    if (!busy && (!dirty || confirm('Discard unsaved email edits?'))) {
      modal.current?.close();
      change(undefined);
    }
  }
  function generate(approval: boolean) {

    const body: Generation = {
      tone,
      selected: approval ? [] : selected,
      expectedRevision: draft?.revision ?? 0,
      approval,
      excludeDisputes: ack,
      writer: ai ? 'groq' : 'template',
    };
    setPreview(false);
    void action(() => saveGeneration(body));
  }
  const selectionChanged =
    draft &&
    !draft.approval &&
    (selected.length !== draft.selected.length ||
      selected.some(
        (n) => !draft.selected.some((d) => d.id === n.id && d.revision === n.revision),
      ));
  const writable = draft?.status === 'draft' || draft?.status === 'failed';
  const sink = view?.mode === 'sink';
  return (
    <>
      <button type="button" className="primary" onClick={() => open()}>
        Email from notes
      </button>
      <dialog
        className="draft"
        ref={modal}
        aria-label="Review summary and email"
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-line-subtle">
          <div className="flex items-center gap-2.5">
            <h2 className="!mb-0">{confirming ? 'Review before sending' : 'Creator email'}</h2>
            <span className="inline-flex items-center rounded-md bg-accent-subtle border border-[var(--accent-border)] px-2 py-0.5 text-[12px] font-medium text-accent-text">
              {confirming ? 'Step 3 · Confirm' : draft ? 'Step 2 · Edit & send' : 'Step 1 · Select & draft'}
            </span>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={close}
            aria-label="Close"
            title="Close"
            className="inline-flex !min-h-[44px] !min-w-[44px] lg:!min-h-[36px] lg:!min-w-[36px] items-center justify-center rounded-lg !p-0 text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        {status && (
          <p role="status" className="rounded-xl bg-accent-subtle border border-[var(--accent-border)] px-3 py-2 text-[13px] text-accent-text">
            {status}
          </p>
        )}
        {busy && (
          <p role="status" className="rounded-xl bg-subtle px-3 py-2 text-[13px] text-secondary">
            Preparing email...
          </p>
        )}
        {view && (
          <fieldset disabled={busy} className="space-y-2">
            {!confirming && (
              <details
                className="email-options"
                key={draft?.revision ?? 'new'}
                open={!draft || !!draft.stale}
              >
                <summary>
                  <span>
                    Draft settings &middot;{' '}
                    <span className="font-normal text-secondary">
                      {selected.length} selected &middot; {tone}
                      {view.ai ? (ai ? ' · AI-polished' : ' · Standard template') : ''}
                    </span>
                  </span>
                </summary>
                <div className="mt-3 space-y-3">
                  <p className="!m-0 text-[12px] text-secondary">
                    {notes.filter((n) => n.visibility === 'internal').length} private notes excluded.
                    Only checked findings and approved creator-facing notes are included.
                  </p>
                  {eligible.length > 0 && (
                    <div className="max-h-44 overflow-auto space-y-1.5 rounded-xl border border-line-subtle bg-surface p-2.5">
                      {eligible.map((n) => (
                        <div key={n.id}>
                          <label className="!min-h-[36px] w-full cursor-pointer items-start gap-2.5 rounded-lg px-1.5 py-1 hover:bg-subtle">
                            <input
                              type="checkbox"
                              className="mt-1 shrink-0 accent-[var(--accent)]"
                              checked={included === null || included.includes(n.id)}
                              onChange={(e) =>
                                setIncluded(
                                  eligible
                                    .filter((item) =>
                                      item.id === n.id
                                        ? e.target.checked
                                        : included === null || included.includes(item.id),
                                    )
                                    .map((item) => item.id),
                                )
                              }
                            />
                            <span className="text-[13px] leading-snug text-ink">
                              <span className="mr-1.5 inline-flex items-center rounded bg-subtle border border-line-subtle px-1.5 py-0.5 text-[11px] font-medium text-secondary tabular-nums">
                                {n.startMs === null ? 'Whole video' : clock(n.startMs)}
                              </span>
                              {n.body}
                            </span>
                          </label>
                        </div>
                      ))}
                    </div>
                  )}
                  {!!view.conflicts && (
                    <label className="rounded-xl border border-[var(--warning-border)] bg-[var(--warning-subtle)] px-3 py-2 text-[13px] text-[var(--warning-text)]">
                      <input
                        type="checkbox"
                        className="accent-[var(--accent)]"
                        checked={ack}
                        onChange={(e) => agree(e.target.checked)}
                      />{' '}
                      Leave {view.conflicts} disputed speech items out. I checked these corrections
                      independently.
                    </label>
                  )}
                  {eligible.length ? (
                    <div className="space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                        <label className="!m-0 flex-1">
                          Tone
                          <select
                            value={tone}
                            onChange={(e) => setTone(e.target.value as Generation['tone'])}
                          >
                            <option value="formal">Formal</option>
                            <option value="friendly">Friendly</option>
                            <option value="direct">Direct</option>
                          </select>
                        </label>
                        <button
                          className="primary shrink-0 !ml-0"
                          disabled={
                            !selected.length ||
                            (!!view.conflicts && !ack) ||
                            draft?.status === 'sending'
                          }
                          onClick={() => generate(false)}
                        >
                          {draft
                            ? ai && view.ai
                              ? 'Regenerate with AI'
                              : 'Regenerate'
                            : ai && view.ai
                              ? 'Generate with AI'
                              : 'Generate draft'}
                        </button>
                      </div>
                      {view.ai && (
                        <label className="!min-h-0 flex items-start gap-2 rounded-xl border border-line-subtle bg-surface px-3 py-2 text-[12px] text-secondary">
                          <input
                            type="checkbox"
                            className="mt-0.5 shrink-0 accent-[var(--accent)]"
                            checked={ai}
                            onChange={(e) => setAI(e.target.checked)}
                          />{' '}
                          <span>
                            <span className="font-medium text-ink">AI-polished client copy</span>
                            {' — '}rewrite selected notes into natural, tone-matched feedback using
                            the brand, campaign title, creator name, and checked items (private
                            notes stay excluded). I have permission to share them.
                          </span>
                        </label>
                      )}
                    </div>
                  ) : view.approvalAllowed ? (
                    <button className="primary !ml-0" onClick={() => generate(true)}>
                      Create approval draft
                    </button>
                  ) : (
                    <p className="text-[13px] text-secondary">
                      Select requirements in Assessment or add creator-facing review notes.
                    </p>
                  )}
                  {(view.configured || view.connected) && (
                    <div className="flex items-center justify-between border-t border-line-subtle pt-2 text-[13px]">
                      <span className="text-secondary">
                        {view.connected ? 'Gmail connected' : 'Optional: send directly from Gmail'}
                      </span>
                      {view.configured &&
                        !view.connected &&
                        (dirty ? (
                          <span className="text-muted">Save edits before connecting Gmail.</span>
                        ) : (
                          <a
                            className="font-medium text-accent-text hover:underline"
                            href={'/api/v1/integrations/gmail/start?runId=' + runId}
                          >
                            Connect Gmail
                          </a>
                        ))}
                      {view.connected && (
                        <button
                          disabled={dirty}
                          onClick={() => void action(() => send('integrations/gmail', {}, 'DELETE'))}
                        >
                          Disconnect Gmail
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </details>
            )}
            {draft && form && (
              <div className="space-y-3 pt-1">
                {(confirming || view.connected) && (
                  <p className="!m-0 text-[13px] text-secondary">
                    From <span className="font-medium text-ink">{draft.sender || view.sender}</span>{' '}
                    {sink ? '(simulation)' : ''}
                  </p>
                )}
                {selectionChanged && (
                  <p role="alert" className="rounded-xl bg-[var(--danger-subtle)] border border-[var(--danger-border)] px-3 py-2 text-[13px]">
                    Selection changed. Open Draft settings to regenerate the email.
                  </p>
                )}
                {draft.stale && (
                  <p role="alert" className="rounded-xl bg-[var(--danger-subtle)] border border-[var(--danger-border)] px-3 py-2 text-[13px]">
                    Notes or findings changed. Review and regenerate before sending.
                  </p>
                )}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="!m-0">
                    To
                    <input
                      type="email"
                      value={form.recipient}
                      readOnly={confirming || !writable}
                      onChange={(e) => change({ ...form, recipient: e.target.value })}
                    />
                  </label>
                  <label className="!m-0">
                    Subject
                    <input
                      value={form.subject}
                      readOnly={confirming || !writable}
                      onChange={(e) => change({ ...form, subject: e.target.value })}
                    />
                  </label>
                </div>
                {preview || confirming || !writable ? (
                  <div className="space-y-1.5">
                    {!confirming && writable && (
                      <div className="flex items-center justify-between">
                        <span className="text-[13px] font-medium text-secondary">Formatted email</span>
                        <button
                          type="button"
                          aria-pressed={preview}
                          onClick={() => setPreview(!preview)}
                        >
                          Edit body
                        </button>
                      </div>
                    )}
                    <section
                      aria-label="Formatted email"
                      className="rounded-xl border border-line-subtle bg-surface p-4 text-ink"
                      dangerouslySetInnerHTML={{ __html: emailHtml(form.body) }}
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between">
                      <span className="text-[13px] font-medium text-secondary">Body</span>
                      <button
                        type="button"
                        aria-pressed={preview}
                        onClick={() => setPreview(!preview)}
                      >
                        Preview formatted email
                      </button>
                    </div>
                    <textarea
                      aria-label="Body"
                      rows={12}
                      style={{ lineHeight: 1.6, padding: 14 }}
                      value={form.body}
                      onChange={(e) => change({ ...form, body: e.target.value })}
                    />
                  </div>
                )}
                {draft.status === 'unknown' && (
                  <p role="alert" className="rounded-xl bg-[var(--danger-subtle)] border border-[var(--danger-border)] px-3 py-2 text-[13px]">
                    Outcome unknown. Check Gmail Sent before considering another send.
                  </p>
                )}
                {draft.status === 'sending' && (
                  <button onClick={() => void action(async () => {})}>
                    Sending / Check status
                  </button>
                )}
                {draft.status === 'sent' && (
                  <p className="rounded-xl bg-[var(--success-subtle)] border border-[var(--success-border)] px-3 py-2 text-[13px] text-[var(--success-text)]">
                    Sent via Gmail
                  </p>
                )}
                {draft.status === 'simulated' && (
                  <p className="rounded-xl bg-subtle border border-line-subtle px-3 py-2 text-[13px] text-secondary">
                    Saved to local mail sink. No email sent.
                  </p>
                )}
                {draft.status === 'failed' && (
                  <p role="alert" className="rounded-xl bg-[var(--danger-subtle)] border border-[var(--danger-border)] px-3 py-2 text-[13px]">
                    Send failed. Check Gmail and save a new revision to try again.
                  </p>
                )}
                {!confirming && (
                  <details className="email-options">
                    <summary>Private review summary</summary>
                    <p className="!mb-0 mt-2 text-[13px] text-secondary">{draft.summary}</p>
                  </details>
                )}
                <div className="actions email-actions">
                  {confirming ? (
                    <>
                      <button onClick={() => review(false)}>Back to editing</button>
                      <button
                        className="primary"
                        onClick={() =>
                          void action(() =>
                            send('drafts/' + draft.id + '/send', {
                              expectedRevision: draft.revision,
                              recipient: draft.recipient,
                              sender: view.sender,
                              confirmed: true,
                            }),
                          )
                        }
                      >
                        {sink ? 'Confirm simulation' : 'Confirm send via Gmail'}
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        disabled={draft.stale || !!selectionChanged}
                        onClick={() =>
                          copyEmail(form)
                            .then(() => tell('Copied email'))
                            .catch(() => fail('Copy unavailable. Select the text manually.'))
                        }
                      >
                        Copy email
                      </button>
                      {writable && (
                        <button
                          disabled={!dirty && draft.status !== 'failed'}
                          onClick={() =>
                            void action(() =>
                              send(
                                'drafts/' + draft.id,
                                { ...form, expectedRevision: draft.revision },
                                'PATCH',
                              ),
                            )
                          }
                        >
                          {dirty
                            ? 'Save edits'
                            : draft.status === 'failed'
                              ? 'Save new revision'
                              : 'Saved'}
                        </button>
                      )}
                      {writable && (!view.connected || view.mode !== 'live') && (
                        <button
                          className="primary"
                          disabled={
                            draft.stale ||
                            !!selectionChanged ||
                            !form.subject.trim() ||
                            !form.body.trim()
                          }
                          onClick={() => openGmail(form)}
                        >
                          Open in Gmail
                        </button>
                      )}
                      {draft.status === 'draft' && view.mode !== 'disabled' && view.sender && (
                        <button
                          className={sink ? '' : 'primary'}
                          disabled={dirty || selectionChanged || draft.stale || !draft.recipient}
                          onClick={() => review(true)}
                        >
                          {sink ? 'Review simulation' : 'Send with Gmail'}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </fieldset>
        )}
        {error && <p role="alert">{error}</p>}
      </dialog>
    </>
  );
}
