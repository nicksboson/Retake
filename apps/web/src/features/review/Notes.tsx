import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FindingDto, Note } from '@retake/contracts';
import { Pencil, Sparkles, X } from 'lucide-react';
import { clock, send, useGuard } from './feedback';
import { Drafts } from './Drafts';
import './feedback.css';

type Editor = {
  note?: Note;
  clientId: string;
  body: string;
  start: string;
  end: string;
  kind: string;
  findingId: string | null;
};
export function useNotes(videoId: string, runId: string, findings: FindingDto[] | undefined) {
  const key = ['notes', videoId, runId, findings?.map((f) => f.id + f.updatedAt).join()];
  const path = 'videos/' + videoId + '/notes';
  const query = useQuery({
    queryKey: key,
    queryFn: () => send<Note[]>(path, { seed: true, runId }),
    enabled: !!findings && !!videoId && !!runId,
    staleTime: 5000,
  });
  return { key, query, path };
}
export function Notes({
  draftFromFindings,
  openNewNote,
  hideInlineAdd = false,
  toolbarLeft,
  videoId,
  runId,
  findings,
  seek,
}: {
  draftFromFindings?: React.Ref<(ids: string[]) => void>;
  openNewNote?: React.Ref<() => void>;
  hideInlineAdd?: boolean;
  toolbarLeft?: React.ReactNode;
  videoId: string;
  runId: string;
  findings: FindingDto[] | undefined;
  seek: (t: number) => void;
}) {
  const { key, path, query } = useNotes(videoId, runId, findings);
  const client = useQueryClient();
  const notes = [...(query.data ?? [])].sort(
    (a, b) => (a.startMs ?? Infinity) - (b.startMs ?? Infinity),
  );
  const [editor, set] = useState<Editor | null>(null);
  const [open, expand] = useState(false);
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useGuard(!!editor);
  function begin(n?: Note, related?: string | null) {
    const player = document.querySelector<HTMLVideoElement>('video[data-review-player]');
    player?.pause();
    const time = n
      ? n.startMs
      : player && player.readyState >= 1
        ? Math.round(player.currentTime * 1000)
        : null;
    set({
      ...(n ? { note: n } : {}),
      clientId: crypto.randomUUID(),
      body: n?.body ?? '',
      kind: time === null ? 'Whole video' : n?.endMs != null ? 'Range' : 'Point',
      start: String(time ?? ''),
      end: String(n?.endMs ?? ''),
      findingId: related ?? n?.findingId ?? null,
    });
    fail('');
    dialog.current?.showModal();
  }
  useImperativeHandle(openNewNote, () => () => begin());
  useEffect(() => {
    function keydown(e: KeyboardEvent) {
      if (
        e.key.toLowerCase() === 'n' &&
        !e.repeat &&
        !e.ctrlKey &&
        !e.altKey &&
        !e.metaKey &&
        !document.querySelector('dialog[open]') &&
        !(e.target as HTMLElement).closest('input,textarea,select,[contenteditable]')
      ) {
        e.preventDefault();
        begin();
      }
    }
    document.addEventListener('keydown', keydown);
    return () => document.removeEventListener('keydown', keydown);
  }, []);
  async function save(
    items: Note[],
    changes: Partial<Note> & { resolved?: boolean },
    remove = false,
  ) {
    if (busy) return;
    lock(true);
    fail('');
    const prev = query.data;
    try {
      await client.cancelQueries({ queryKey: key });
      if (items.length) {
        client.setQueryData(
          key,
          notes.flatMap((n) => (items.includes(n) ? (remove ? [] : [{ ...n, ...changes }]) : [n])),
        );
        for (const n of items)
          await send(
            'notes/' + n.id,
            { expectedRevision: n.revision, ...changes },
            remove ? 'DELETE' : 'PATCH',
          );
      } else
        await send(path, {
          ...changes,
          runId,
          clientId: editor!.clientId,
          findingId: editor!.findingId,
        });
      set(null);
      dialog.current?.close();
      expand(true);
    } catch (e) {
      client.setQueryData(key, prev);
      fail((e as Error).message);
    } finally {
      await query.refetch();
      lock(false);
    }
  }
  const eligible = notes.filter(
    (n) => n.source === 'ai' && !n.blocked && !n.resolvedAt && !n.selectedForDraft,
  );
  const message = error && <p role="alert">{error}</p>;
  const close = () => {
    if (
      !busy &&
      (!editor?.body || editor.body === editor.note?.body || confirm('Discard unsaved note?'))
    ) {
      dialog.current?.close();
      set(null);
      fail('');
    }
  };
  return (
    <section className="studio-surface rounded-[14px] p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {toolbarLeft}
          <div className="feedback">
            <div className="actions">
              <button type="button" aria-expanded={open} onClick={() => expand(!open)}>
                Review notes ({notes.length}) {open ? '-' : '+'}
              </button>
              {!hideInlineAdd ? (
                <button type="button" className="primary" onClick={() => begin()}>
                  Add note <kbd className="rounded bg-white/20 px-1.5 py-0.5 text-[11px]">N</kbd>
                </button>
              ) : null}
            </div>
          </div>
        </div>
        <div className="feedback ml-auto">
          <div className="actions">
            <Drafts
              notes={notes}
              findings={findings ?? []}
              draftFromFindings={draftFromFindings ?? null}
              runId={runId}
            />
          </div>
        </div>
      </div>
      <div className="feedback">
        {query.isError && (
          <button onClick={() => void query.refetch()}>Could not load notes. Retry</button>
        )}
        {!editor && message}
      {open && (
        <fieldset disabled={busy} className="max-h-96 overflow-auto border-t border-line-subtle pt-2">
          {!notes.length && (
            <p className="text-[13px] text-secondary">
              Pause at a moment or add a whole-video note. New notes are private.
            </p>
          )}
          {eligible.length > 1 && (
            <button
              onClick={() => {
                if (
                  confirm(
                    'Make all ' +
                      eligible.length +
                      ' eligible suggested edits creator-facing and include in draft?',
                  )
                )
                  void save(eligible, { visibility: 'creator_facing', selectedForDraft: true });
              }}
            >
              Include all eligible suggested edits ({eligible.length})
            </button>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
          {notes.map((n) => (
            <article key={n.id} className="studio-subtle rounded-xl p-3.5 min-h-[190px] flex flex-col justify-between gap-2.5">
              <div className="space-y-1.5">
                <div className="actions text-[13px] text-secondary">
                  {n.source === 'ai' ? (
                    <>
                      <Sparkles size={15} className="text-accent-text" /> Suggested edit
                    </>
                  ) : (
                    <>
                      <Pencil size={14} className="text-accent-text" /> Reviewer
                    </>
                  )}
                  {n.startMs === null ? (
                    <span>Whole video</span>
                  ) : (
                    <button onClick={() => seek(n.startMs!)}>
                      {clock(n.startMs)}
                      {n.endMs !== null ? ' - ' + clock(n.endMs) : ''}
                    </button>
                  )}
                  {n.resolvedAt && (
                    <span className="rounded bg-[var(--success-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--success-text)]">
                      Resolved
                    </span>
                  )}
                </div>
                <p className="whitespace-pre-wrap break-words text-[13px] leading-snug text-ink">{n.body}</p>
                {n.findingId && (
                  <small className="block text-[12px] text-muted">
                    {findings?.find((f) => f.id === n.findingId)?.requirementLabel}{' '}
                    {n.blocked ? ' / Review verdict before including' : ''}
                  </small>
                )}
                {n.originalBody && n.originalBody !== n.body && (
                  <details className="text-[12px] text-muted">
                    <summary className="cursor-pointer font-medium text-accent-text">
                      Original suggestion
                    </summary>
                    <p className="mt-1 text-secondary">{n.originalBody}</p>
                  </details>
                )}
              </div>
              <div className="space-y-2 pt-2 border-t border-line-subtle">
                <div className="actions">
                  <label className="cursor-pointer text-[13px] text-ink">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--accent)]"
                      checked={n.visibility === 'creator_facing'}
                      onChange={(e) =>
                        void save([n], {
                          visibility: e.target.checked ? 'creator_facing' : 'internal',
                        })
                      }
                    />{' '}
                    Creator-facing
                  </label>
                  <label className="cursor-pointer text-[13px] text-ink">
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--accent)]"
                      checked={n.selectedForDraft}
                      disabled={n.visibility === 'internal' || !!n.resolvedAt || n.blocked}
                      onChange={(e) => void save([n], { selectedForDraft: e.target.checked })}
                    />{' '}
                    Include in draft
                  </label>
                </div>
                <div className="actions">
                  <button onClick={() => begin(n)}>Edit</button>
                  {n.findingId && (
                    <button onClick={() => begin(undefined, n.findingId)}>Related note</button>
                  )}
                  <button onClick={() => void save([n], { resolved: !n.resolvedAt })}>
                    {n.resolvedAt ? 'Reopen' : 'Resolve'}
                  </button>
                  <button
                    onClick={() => {
                      if (confirm('Remove this note from the review?')) void save([n], {}, true);
                    }}
                  >
                    {n.source === 'ai' ? 'Dismiss' : 'Delete'}
                  </button>
                </div>
              </div>
            </article>
          ))}
          </div>
        </fieldset>
      )}
      <dialog
        ref={dialog}
        aria-label="Note editor"
        onCancel={(e) => {
          e.preventDefault();
          close();
        }}
      >
        {editor && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save(editor.note ? [editor.note] : [], {
                body: editor.body,
                startMs: editor.kind === 'Whole video' ? null : Number(editor.start),
                endMs: editor.kind === 'Range' ? Number(editor.end) : null,
              });
            }}
          >
            <fieldset disabled={busy}>
              <div className="flex items-center justify-between gap-3 pb-2 border-b border-line-subtle mb-3">
                <h2 className="!mb-0">{editor.note ? 'Edit note' : 'New internal note'}</h2>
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
              <div className="actions">
                {['Point', 'Range', 'Whole video'].map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={editor.kind === k}
                    onClick={() => set({ ...editor, kind: k })}
                  >
                    {k}
                  </button>
                ))}
              </div>
              {editor.kind !== 'Whole video' && (
                <label>
                  Start (ms) / {clock(Number(editor.start))}
                  <input
                    required
                    type="number"
                    min="0"
                    value={editor.start}
                    onChange={(e) => set({ ...editor, start: e.target.value })}
                  />
                </label>
              )}
              {editor.kind === 'Range' && (
                <label>
                  End (ms)
                  <input
                    type="number"
                    required
                    min={Number(editor.start) + 1}
                    value={editor.end}
                    onChange={(e) => set({ ...editor, end: e.target.value })}
                  />
                </label>
              )}
              {!editor.note && (
                <label>
                  Related finding
                  <select
                    value={editor.findingId ?? ''}
                    onChange={(e) => set({ ...editor, findingId: e.target.value || null })}
                  >
                    <option value="">Independent note</option>
                    {findings?.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.requirementLabel}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Note
                <textarea
                  autoFocus
                  required
                  maxLength={3000}
                  rows={4}
                  value={editor.body}
                  onChange={(e) => set({ ...editor, body: e.target.value })}
                />
              </label>
              {message}
              <div className="actions">
                <button type="button" onClick={close}>
                  Cancel
                </button>
                <button disabled={!editor.body.trim()} className="primary">
                  Save note
                </button>
              </div>
            </fieldset>
          </form>
        )}
      </dialog>
      </div>
    </section>
  );
}
