import {
  REQUIREMENT_CATEGORIES,
  REQUIREMENT_EXPECTED_UNITS,
  REQUIREMENT_MODALITIES,
  REQUIREMENT_OPERATORS,
  REQUIREMENT_PRIORITIES,
  REQUIREMENT_VERIFICATION_MODES,
  type RequirementCategory,
  type RequirementExpectedUnit,
  type RequirementModality,
  type RequirementOperator,
  type RequirementPriority,
  type RequirementProvenance,
  type RequirementVerificationMode,
  type RequirementVerificationWarning,
} from '@retake/contracts';
import {
  ArrowDown,
  ArrowUp,
  Clock3,
  Edit3,
  Link2,
  MoreHorizontal,
  Scissors,
  Trash2,
} from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/Button';

export interface EditableRequirementRow {
  clientKey: string;
  id?: string;
  label: string;
  rule: string;
  sourceQuote: string | null;
  sourceLocator: string | null;
  category: RequirementCategory;
  modality: RequirementModality;
  priority: RequirementPriority;
  verificationMode: RequirementVerificationMode;
  expectedValue: string | number | boolean | null;
  expectedUnit: RequirementExpectedUnit | null;
  operator: RequirementOperator;
  provenance: RequirementProvenance;
  quoteVerified: boolean;
  verificationWarning: RequirementVerificationWarning | null;
  matchedParagraphIds: string[];
}

const CATEGORY_LABELS: Record<RequirementCategory, string> = {
  spoken_claim: 'Spoken claim',
  on_screen_text: 'On-screen text',
  visual: 'Visual',
  duration: 'Duration',
  prohibited: 'Prohibited',
  subjective_direction: 'Subjective direction',
  posting_metadata: 'Posting metadata',
};

const MODALITY_LABELS: Record<RequirementModality, string> = {
  audio: 'Audio',
  ocr: 'On-screen text',
  visual: 'Visual',
  metadata: 'Media metadata',
  off_video: 'Off-video',
  subjective: 'Subjective',
};

const OPERATOR_LABELS: Record<RequirementOperator, string> = {
  lt: 'Strictly less than (<)',
  lte: 'At most (≤)',
  gt: 'Strictly greater than (>)',
  gte: 'At least (≥)',
  eq: 'Equals (=)',
  neq: 'Not equal (≠)',
  contains: 'Contains',
  excludes: 'Excludes',
  present: 'Must appear',
  absent: 'Must be absent',
  none: 'Qualitative check',
};

function formatRulePoints(rule: string): string[] {
  const parts = rule
    .split(/\s*[;\n]+\s*|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [rule.trim()];
}
// Only surface timing that is present in the rule or structured requirement.
export function timingFor(row: EditableRequirementRow) {
  const phrase = row.rule.match(
    /\b(?:(?:within(?: the)?(?: first)?|first|last|for|after|before|between|under|over|at least|at most|less than|longer than|no more than|up to|exactly)\s+)?(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)(?:\s*(?:-|\u2013|to|and)\s*\d+(?:\.\d+)?)?[\s-]*(?:milliseconds?|ms|seconds?|secs?|s|minutes?|mins?)\b/i,
  );
  if (phrase) return phrase[0];
  if ((row.expectedUnit === 'seconds' || row.expectedUnit === 'ms') && row.expectedValue !== null) {
    const sign: Record<string, string> = {
      lt: '< ',
      gt: '> ',
      gte: '\u2265 ',
      lte: '\u2264 ',
      eq: '',
      neq: '\u2260 ',
    };
    return (
      (sign[row.operator] ?? '') +
      String(row.expectedValue) +
      (row.expectedUnit === 'seconds' ? ' s' : ' ms')
    );
  }
  return null;
}

// Keep machine-readable duration checks aligned with a reviewer editing the description.
function applyTimingEdit(row: EditableRequirementRow, rule: string): EditableRequirementRow {
  const next = { ...row, rule };
  if (row.expectedUnit !== 'ms' && row.expectedUnit !== 'seconds' && row.category !== 'duration')
    return next;
  const phrase = timingFor({ ...next, expectedUnit: null });
  if (!phrase) return next;
  const match = phrase.match(
    /(\d+(?:\.\d+)?)[\s-]*(ms|milliseconds?|s|sec(?:ond)?s?|minutes?|mins?)\b/i,
  );
  if (!match) return next;
  const unit = match[2]!.toLowerCase();
  const factor =
    unit === 'ms' || unit.startsWith('millisecond') ? 1 : unit.startsWith('min') ? 60000 : 1000;
  const operator: RequirementOperator = /^(under|less than|before) /i.test(phrase)
    ? 'lt'
    : /^(at most|no more than|up to|within) /i.test(phrase)
      ? 'lte'
      : /^(over|longer than|after) /i.test(phrase)
        ? 'gt'
        : /^at least /i.test(phrase)
          ? 'gte'
          : /^exactly /i.test(phrase)
            ? 'eq'
            : row.operator;
  return {
    ...next,
    operator,
    expectedValue: Math.round(Number(match[1]) * factor),
    expectedUnit: 'ms',
  };
}

export interface RequirementRowCardProps {
  row: EditableRequirementRow;
  index: number;
  totalCount: number;
  isLocked: boolean;
  isInitiallyEditing?: boolean;
  onCancelCreate?: () => void;
  onLocateSource: (row: EditableRequirementRow) => void;
  onUpdate: (clientKey: string, updated: EditableRequirementRow) => void;
  onSplit: (clientKey: string) => void;
  onRemove: (clientKey: string) => void;
  onMove: (clientKey: string, direction: 'up' | 'down') => void;
}

export function RequirementRowCard({
  row,
  index,
  totalCount,
  isLocked,
  isInitiallyEditing = false,
  onCancelCreate,
  onLocateSource,
  onUpdate,
  onSplit,
  onRemove,
  onMove,
}: RequirementRowCardProps) {
  const fieldId = useId();
  const [isEditing, setIsEditing] = useState(isInitiallyEditing);
  const [draft, setDraft] = useState<EditableRequirementRow>(row);
  const [editError, setEditError] = useState<string | null>(null);

  const openEditor = () => {
    setDraft(row);
    setEditError(null);
    setIsEditing(true);
  };

  const handleSaveInline = () => {
    if (draft.label.trim().length === 0) {
      setEditError('Requirement label cannot be empty.');
      return;
    }
    if (draft.rule.trim().length === 0) {
      setEditError('Requirement rule cannot be empty.');
      return;
    }

    const nextProvenance: RequirementProvenance =
      row.provenance === 'human' ? 'human' : 'ai_edited';

    onUpdate(row.clientKey, {
      ...draft,
      label: draft.label.trim(),
      rule: draft.rule.trim(),
      sourceQuote: draft.sourceQuote?.trim() ? draft.sourceQuote.trim() : null,
      provenance: nextProvenance,
    });
    setIsEditing(false);
    setEditError(null);
  };

  const timing = timingFor(row);
  const points = formatRulePoints(row.rule);
  const isMandatory = row.priority === 'mandatory';

  return (
    <article
      id={'requirement-' + row.clientKey}
      tabIndex={-1}
      aria-label={`Requirement ${index + 1}: ${row.label}`}
      className={`studio-surface rounded-[14px] p-4 flex flex-col justify-between gap-3 transition-colors hover:border-line-strong ${
        isEditing ? 'md:col-span-2 xl:col-span-2' : 'min-h-[188px]'
      }`}
    >
      {!isEditing ? (
        <>
          <div className="space-y-2.5">
            <div className="flex items-start justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="inline-flex items-center rounded-md bg-ink text-canvas px-2 py-0.5 text-[11px] font-semibold tabular-nums">
                  #{index + 1}
                </span>
                <span
                  className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${
                    isMandatory
                      ? 'bg-[var(--accent-subtle)] text-[var(--accent-text)] border-[var(--accent-border)]'
                      : 'bg-subtle text-secondary border-line-subtle'
                  }`}
                >
                  {isMandatory ? 'Mandatory' : 'Recommended'}
                </span>
              </div>

              <div className="flex shrink-0 items-center -mr-1.5 -mt-1.5">
                {!isLocked ? (
                  <>
                    <button
                      type="button"
                      onClick={openEditor}
                      title="Edit"
                      aria-label={'Edit ' + row.label}
                      className="grid size-11 lg:size-9 place-items-center rounded-lg text-[var(--accent-text)] hover:bg-[var(--accent-subtle)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <Edit3 size={15} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemove(row.clientKey)}
                      title="Delete"
                      aria-label={'Delete ' + row.label}
                      className="grid size-11 lg:size-9 place-items-center rounded-lg text-[var(--danger-text)] hover:bg-[var(--danger-subtle)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      <Trash2 size={15} />
                    </button>
                  </>
                ) : null}

                <details className="relative">
                  <summary
                    className="cursor-pointer list-none grid size-11 lg:size-9 place-items-center rounded-lg text-secondary hover:bg-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    aria-label={'More options for ' + row.label}
                  >
                    <MoreHorizontal size={16} />
                  </summary>
                  <div
                    className="absolute right-0 top-full z-20 mt-1 w-52 rounded-xl border border-line-subtle bg-elevated p-1.5 shadow-[var(--shadow-elevated)] text-sm space-y-0.5"
                    onClick={(e) => {
                      const parent = e.currentTarget.closest('details');
                      if (parent) parent.open = false;
                    }}
                  >
                    {row.sourceQuote ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="w-full justify-start"
                        onClick={() => onLocateSource(row)}
                      >
                        <Link2 size={14} />
                        View source
                      </Button>
                    ) : null}
                    {!isLocked ? (
                      <>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="w-full justify-start"
                          onClick={() => onSplit(row.clientKey)}
                          aria-label={'Split ' + row.label}
                        >
                          <Scissors size={14} />
                          Split
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="w-full justify-start"
                          disabled={index === 0}
                          onClick={() => onMove(row.clientKey, 'up')}
                          aria-label={'Move ' + row.label + ' up'}
                        >
                          <ArrowUp size={14} />
                          Move up
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="w-full justify-start"
                          disabled={index === totalCount - 1}
                          onClick={() => onMove(row.clientKey, 'down')}
                          aria-label={'Move ' + row.label + ' down'}
                        >
                          <ArrowDown size={14} />
                          Move down
                        </Button>
                      </>
                    ) : null}
                    <p className="border-t border-line-subtle px-2.5 pt-2 pb-1 text-[11px] text-muted">
                      {row.provenance === 'ai'
                        ? 'Extracted'
                        : row.provenance === 'human'
                          ? 'Manual'
                          : 'Extracted, edited'}
                      {!row.quoteVerified && row.provenance !== 'human' ? ' · Check source' : ''}
                    </p>
                  </div>
                </details>
              </div>
            </div>

            <h3 className="text-[15px] font-semibold tracking-tight text-ink break-words leading-snug">
              {row.label}
            </h3>

            <ul className="space-y-1 pl-4 list-disc text-[13px] text-secondary leading-relaxed break-words">
              {points.map((pt, idx) => (
                <li key={idx}>{pt}</li>
              ))}
            </ul>
          </div>

          {timing ? (
            <div className="border-t border-line-subtle pt-2.5 flex items-center justify-between gap-2">
              <span className="inline-flex w-fit max-w-full items-center gap-1.5 rounded-md bg-[var(--accent-subtle)] border border-[var(--accent-border)] px-2 py-1 text-[12px] text-[var(--accent-text)] font-medium tabular-nums">
                <Clock3 size={12} aria-hidden="true" />
                {timing}
              </span>
            </div>
          ) : null}
        </>
      ) : (
        <div className="space-y-3">
          <div>
            <label
              htmlFor={fieldId + '-label'}
              className="block text-[12px] font-medium text-secondary mb-1"
            >
              Requirement name
            </label>
            <input
              type="text"
              id={fieldId + '-label'}
              autoFocus={isInitiallyEditing}
              placeholder="e.g. Product close-up"
              value={draft.label}
              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
              className="studio-input w-full min-h-[44px] rounded-[10px] px-3 py-1.5 text-[14px]"
            />
          </div>

          <div>
            <label
              htmlFor={fieldId + '-rule'}
              className="block text-[12px] font-medium text-secondary mb-1"
            >
              Description
            </label>
            <textarea
              rows={2}
              id={fieldId + '-rule'}
              placeholder="Describe what to do and when, if relevant"
              value={draft.rule}
              onChange={(e) => setDraft(applyTimingEdit(draft, e.target.value))}
              className="studio-input w-full rounded-[10px] p-2.5 text-[14px]"
            />
          </div>

          {timingFor(draft) ? (
            <p className="text-[13px] font-medium text-accent-text">
              Timing &middot; {timingFor(draft)}
            </p>
          ) : null}

          <details className="space-y-3">
            <summary className="cursor-pointer text-[13px] font-medium text-accent-text hover:underline">
              Advanced settings
            </summary>
            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1">Priority</label>
              <select
                value={draft.priority}
                onChange={(e) =>
                  setDraft({ ...draft, priority: e.target.value as RequirementPriority })
                }
                className="studio-input w-full min-h-[44px] rounded-[10px] px-3 py-1.5 text-[14px]"
              >
                {REQUIREMENT_PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p === 'mandatory' ? 'Mandatory' : 'Recommended'}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  Category
                </label>
                <select
                  value={draft.category}
                  onChange={(e) =>
                    setDraft({ ...draft, category: e.target.value as RequirementCategory })
                  }
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-2.5 py-1.5 text-[13px]"
                >
                  {REQUIREMENT_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {CATEGORY_LABELS[c]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  Evidence type
                </label>
                <select
                  value={draft.modality}
                  onChange={(e) =>
                    setDraft({ ...draft, modality: e.target.value as RequirementModality })
                  }
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-2.5 py-1.5 text-[13px]"
                >
                  {REQUIREMENT_MODALITIES.map((m) => (
                    <option key={m} value={m}>
                      {MODALITY_LABELS[m]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  Check mode
                </label>
                <select
                  value={draft.verificationMode}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      verificationMode: e.target.value as RequirementVerificationMode,
                    })
                  }
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-2.5 py-1.5 text-[13px]"
                >
                  {REQUIREMENT_VERIFICATION_MODES.map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  Operator
                </label>
                <select
                  value={draft.operator}
                  onChange={(e) =>
                    setDraft({ ...draft, operator: e.target.value as RequirementOperator })
                  }
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-2.5 py-1.5 text-[13px]"
                >
                  {REQUIREMENT_OPERATORS.map((op) => (
                    <option key={op} value={op}>
                      {OPERATOR_LABELS[op]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">
                  Expected value
                </label>
                <input
                  type="text"
                  value={draft.expectedValue === null ? '' : String(draft.expectedValue)}
                  onChange={(e) => {
                    const val = e.target.value;
                    const num =
                      val.trim() !== '' && !Number.isNaN(Number(val)) ? Number(val) : null;
                    setDraft({
                      ...draft,
                      expectedValue: val === '' ? null : num !== null ? num : val,
                    });
                  }}
                  placeholder="e.g., SAVE20 or 45000"
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-2.5 py-1.5 text-[13px]"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-secondary mb-1">Unit</label>
                <select
                  value={draft.expectedUnit ?? ''}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      expectedUnit: e.target.value
                        ? (e.target.value as RequirementExpectedUnit)
                        : null,
                    })
                  }
                  className="studio-input w-full min-h-[44px] rounded-[10px] px-2.5 py-1.5 text-[13px]"
                >
                  <option value="">None</option>
                  {REQUIREMENT_EXPECTED_UNITS.map((u) => (
                    <option key={u} value={u}>
                      {u}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="block text-[12px] font-medium text-secondary mb-1">
                Supporting brief quote
              </label>
              <input
                type="text"
                value={draft.sourceQuote ?? ''}
                onChange={(e) => setDraft({ ...draft, sourceQuote: e.target.value || null })}
                placeholder="Verbatim phrase from the brief"
                className="studio-input w-full min-h-[44px] rounded-[10px] px-3 py-1.5 text-[13px]"
              />
            </div>
          </details>

          {editError ? (
            <p role="alert" className="text-[13px] text-[var(--danger-text)]">
              {editError}
            </p>
          ) : null}

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              variant="ghost"
              onClick={() => {
                if (onCancelCreate) return onCancelCreate();
                setIsEditing(false);
                setEditError(null);
              }}
            >
              Cancel
            </Button>
            <Button variant="primary" onClick={handleSaveInline}>
              Apply row
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}
