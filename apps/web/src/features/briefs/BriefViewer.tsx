import type { BriefRevisionDto } from '@retake/contracts';
import { ChevronDown, ChevronUp, FileText } from 'lucide-react';
import { useState } from 'react';
import { formatBytes, formatNumber, formatShortDate } from '@/lib/format';

export function BriefViewer({ brief }: { brief: BriefRevisionDto }) {
  const [showOriginal, setShowOriginal] = useState(false);

  return (
    <section className="studio-surface rounded-[14px] p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line-subtle pb-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-md bg-accent-subtle px-2.5 py-0.5 text-[12px] font-medium text-accent-text border border-[var(--accent-border)] tabular-nums">
              Revision {brief.revision}
            </span>
            <span className="inline-flex items-center rounded-md bg-subtle px-2.5 py-0.5 text-[12px] font-medium text-secondary border border-line-subtle capitalize">
              {brief.status}
            </span>
            {brief.isEdited ? (
              <span className="inline-flex items-center rounded-md bg-[var(--warning-subtle)] px-2.5 py-0.5 text-[12px] font-medium text-[var(--warning-text)] border border-[var(--warning-border)]">
                Edited from original
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-secondary tabular-nums pt-0.5">
            <FileText className="h-4 w-4 text-muted" aria-hidden="true" />
            <span>
              {brief.sourceType === 'paste'
                ? 'Pasted text'
                : `${brief.sourceType.toUpperCase()}${
                    brief.originalFilename ? ` · ${brief.originalFilename}` : ''
                  }`}
            </span>
            {brief.fileSizeBytes && brief.sourceType !== 'paste' ? (
              <span>&middot; {formatBytes(brief.fileSizeBytes)}</span>
            ) : null}
            {brief.pageCount ? (
              <span>
                &middot; {brief.pageCount} {brief.pageCount === 1 ? 'page' : 'pages'}
              </span>
            ) : null}
            <span>&middot; {formatNumber(brief.characterCount)} characters</span>
          </div>
        </div>
        <p className="text-[12px] text-muted tabular-nums">
          Saved {formatShortDate(brief.createdAt)}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className={brief.paragraphs.length > 0 ? 'lg:col-span-7 space-y-2' : 'lg:col-span-12 space-y-2'}>
          <h2 className="text-[14px] font-semibold text-ink">Saved brief text</h2>
          <div
            role="region"
            aria-label="Saved brief text"
            tabIndex={0}
            className="max-h-[28rem] overflow-y-auto rounded-xl border border-line-subtle bg-subtle p-4 text-[14px] leading-relaxed text-ink whitespace-pre-wrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {brief.text}
          </div>
        </div>

        {brief.paragraphs.length > 0 ? (
          <div className="lg:col-span-5 space-y-2">
            <h3 className="text-[13px] font-medium text-secondary">
              Extracted paragraphs ({brief.paragraphs.length})
            </h3>
            <div className="max-h-[28rem] overflow-y-auto rounded-xl border border-line-subtle bg-subtle p-3.5 space-y-2.5">
              {brief.paragraphs.map((p) => (
                <div key={p.id} className="text-[13px] leading-relaxed text-ink">
                  <span className="mr-2 inline-flex items-center rounded bg-subtle px-1.5 py-0.5 text-[11px] font-medium text-muted border border-line-subtle tabular-nums">
                    {p.pageNumber ? `p.${p.pageNumber} · ` : ''}
                    {p.id}
                  </span>
                  <span className="whitespace-pre-wrap">{p.text}</span>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      {brief.isEdited ? (
        <div className="border-t border-line-subtle pt-4 space-y-3">
          <button
            type="button"
            onClick={() => setShowOriginal((prev) => !prev)}
            aria-expanded={showOriginal}
            className="inline-flex min-h-[44px] sm:min-h-[36px] items-center gap-1.5 text-[13px] font-medium text-accent-text hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg"
          >
            {showOriginal ? (
              <>
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
                Hide original extracted text ({formatNumber(brief.originalCharacterCount)} chars)
              </>
            ) : (
              <>
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
                View original extracted text ({formatNumber(brief.originalCharacterCount)} chars)
              </>
            )}
          </button>

          {showOriginal ? (
            <div className="max-h-64 overflow-y-auto rounded-xl border border-line-subtle bg-subtle p-4 text-[13px] leading-relaxed text-secondary whitespace-pre-wrap">
              {brief.originalText}
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
