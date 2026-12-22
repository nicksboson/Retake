import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Trash2, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/features/auth/AuthContext';
import { apiClient } from '@/lib/api-client';

export function DeleteCampaign({
  campaign,
  detail = false,
}: {
  campaign: { id: string; title: string; ownerId: string };
  detail?: boolean;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const client = useQueryClient();
  const navigate = useNavigate();
  const { session } = useAuth();
  if (session?.user.id !== campaign.ownerId) return null;

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await apiClient.deleteCampaign(campaign.id);
      modal.current?.close();
      client.removeQueries({
        type: 'inactive',
        predicate: (q) => q.queryKey.includes(campaign.id),
      });
      if (detail) navigate('/', { replace: true });
      await client.invalidateQueries({ queryKey: ['campaigns'] });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete this campaign. Try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg min-h-[44px] lg:min-h-[36px] min-w-[44px] lg:min-w-0 px-2.5 text-[13px] font-medium text-[var(--danger-text)] hover:bg-[var(--danger-subtle)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        aria-label={'Delete campaign ' + campaign.title}
        title="Delete campaign"
        onClick={() => {
          setError('');
          modal.current?.showModal();
        }}
      >
        <Trash2 size={15} aria-hidden="true" />
        <span className={detail ? '' : 'hidden sm:inline'}>
          {detail ? 'Delete campaign' : 'Delete'}
        </span>
      </button>

      <dialog
        ref={modal}
        aria-label="Delete campaign"
        className="m-auto w-[calc(100%-2rem)] max-w-md rounded-[18px] border border-line-subtle bg-elevated p-6 text-ink shadow-[var(--shadow-elevated)] backdrop:bg-black/50"
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-[18px] font-semibold tracking-tight text-ink break-words">
            Delete &ldquo;{campaign.title}&rdquo;?
          </h2>
          <button
            type="button"
            disabled={busy}
            onClick={() => modal.current?.close()}
            aria-label="Close"
            title="Close"
            className="inline-flex h-11 w-11 lg:h-9 lg:w-9 shrink-0 -mr-1.5 -mt-1 items-center justify-center rounded-lg text-secondary hover:bg-subtle hover:text-ink transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <p className="mt-3 text-[14px] leading-relaxed text-secondary">
          This permanently removes all briefs, video versions, analysis results, notes, and email
          drafts for this campaign. Emails already sent are unaffected.
        </p>
        <p className="mt-2 text-[13px] font-semibold text-ink">This cannot be undone.</p>
        {error ? (
          <p role="alert" className="mt-3 text-[13px] text-[var(--danger-text)]">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2 mt-6">
          <Button variant="secondary" disabled={busy} onClick={() => modal.current?.close()}>
            Cancel
          </Button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void remove()}
            className="inline-flex min-h-[44px] items-center justify-center rounded-[10px] px-4 text-[14px] font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] transition-colors disabled:opacity-60"
          >
            {busy ? 'Deleting…' : 'Delete campaign'}
          </button>
        </div>
      </dialog>
    </>
  );
}
