import type {
  BriefParagraph,
  RawProviderConflict,
  RawProviderExtraction,
  RawProviderRequirementItem,
  RequirementVerificationWarning,
} from '@retake/contracts';
import { AppError } from '../errors/app-error';
import { createId } from '../ids/id-generator';
import type { BriefConflictStored } from '../models/brief-revision.model';
import type { BriefPromptChunk } from '../prompts/requirements-extraction.prompt';
import { splitParagraphs } from './brief-txt-parser';

const UNSAFE_HTML_PATTERN =
  /<\s*(script|iframe|object|embed|svg|style|link|meta|form|img|a|div|span|p|br|table)\b|javascript\s*:|on[a-z]+\s*=/i;

export function containsUnsafeHtml(value: string): boolean {
  return UNSAFE_HTML_PATTERN.test(value);
}

export function assertSafeRequirementText(value: string, fieldName: string): void {
  if (containsUnsafeHtml(value)) {
    throw AppError.unprocessable(
      'PROVIDER_INVALID_OUTPUT',
      `Disallowed HTML or script content detected in ${fieldName}.`
    );
  }
}

export function assertSafeExtractionPayload(raw: RawProviderExtraction): void {
  for (const item of raw.requirements) {
    assertSafeRequirementText(item.label, 'requirement.label');
    assertSafeRequirementText(item.rule, 'requirement.rule');
    if (item.sourceQuote) {
      assertSafeRequirementText(item.sourceQuote, 'requirement.sourceQuote');
    }
    if (typeof item.expectedValue === 'string') {
      assertSafeRequirementText(item.expectedValue, 'requirement.expectedValue');
    }
  }
  for (const conflict of raw.conflicts) {
    assertSafeRequirementText(conflict.summary, 'conflict.summary');
    assertSafeRequirementText(conflict.question, 'conflict.question');
    for (const q of conflict.quotes) {
      assertSafeRequirementText(q, 'conflict.quote');
    }
  }
  for (const q of raw.openQuestions) {
    assertSafeRequirementText(q, 'openQuestion');
  }
}

function normalizeForQuoteMatch(text: string): string {
  return text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export interface QuoteVerificationResult {
  quoteVerified: boolean;
  verificationWarning: RequirementVerificationWarning | null;
  matchedParagraphIds: string[];
  resolvedLocator: string | null;
}

export function verifySourceQuoteAgainstBrief(params: {
  sourceQuote: string | null;
  sourceLocator: string | null;
  briefText: string;
  paragraphs: BriefParagraph[];
}): QuoteVerificationResult {
  const rawQuote = params.sourceQuote?.trim() ?? '';
  if (rawQuote.length === 0) {
    return {
      quoteVerified: false,
      verificationWarning: 'MISSING_QUOTE',
      matchedParagraphIds: [],
      resolvedLocator: params.sourceLocator,
    };
  }

  const normalizedQuote = normalizeForQuoteMatch(rawQuote);
  const normalizedBrief = normalizeForQuoteMatch(params.briefText);

  if (!normalizedBrief.includes(normalizedQuote)) {
    return {
      quoteVerified: false,
      verificationWarning: 'QUOTE_NOT_FOUND',
      matchedParagraphIds: [],
      resolvedLocator: params.sourceLocator,
    };
  }

  const matchedParagraphs = params.paragraphs.filter((p) => {
    const normPara = normalizeForQuoteMatch(p.text);
    return normPara.includes(normalizedQuote) || normalizedQuote.includes(normPara);
  });

  const firstMatch = matchedParagraphs[0];
  let resolvedLocator = params.sourceLocator;
  if (firstMatch) {
    resolvedLocator = firstMatch.pageNumber
      ? `p.${firstMatch.pageNumber} · ${firstMatch.id}`
      : firstMatch.id;
  }

  return {
    quoteVerified: true,
    verificationWarning: null,
    matchedParagraphIds: matchedParagraphs.map((p) => p.id),
    resolvedLocator,
  };
}

export function normalizeBoundaryItem(
  item: RawProviderRequirementItem
): RawProviderRequirementItem {
  let next: RawProviderRequirementItem = { ...item };
  const combined = `${next.rule} ${next.sourceQuote ?? ''}`.toLowerCase();

  // Preserve strict less-than for "under X", "less than X", "below X" when not inclusive
  const hasStrictUnder =
    /\b(under|less than|below|shorter than)\b/.test(combined) &&
    !/\b(or less|at most|up to|no more than|<=)\b/.test(combined);

  if (next.category === 'duration' && hasStrictUnder && next.operator === 'lte') {
    next = {
      ...next,
      operator: 'lt',
    };
  }

  // Normalize seconds to ms on deterministic duration rules if model emitted seconds
  if (
    next.category === 'duration' &&
    next.verificationMode === 'deterministic' &&
    next.expectedUnit === 'seconds' &&
    typeof next.expectedValue === 'number'
  ) {
    next = {
      ...next,
      expectedValue: Math.round(next.expectedValue * 1000),
      expectedUnit: 'ms',
    };
  }

  return next;
}

export function chunkBriefForExtraction(params: {
  briefText: string;
  paragraphs: BriefParagraph[];
  maxChunkChars?: number;
}): BriefPromptChunk[] {
  const maxChunkChars = params.maxChunkChars ?? 8000;
  const paragraphs =
    params.paragraphs.length > 0 ? params.paragraphs : splitParagraphs(params.briefText, null, 'p');

  if (params.briefText.length <= maxChunkChars || paragraphs.length <= 1) {
    return [
      {
        chunkIndex: 0,
        totalChunks: 1,
        paragraphs,
        text: params.briefText,
      },
    ];
  }

  const rawChunks: BriefParagraph[][] = [];
  let currentGroup: BriefParagraph[] = [];
  let currentLen = 0;

  for (const para of paragraphs) {
    const additionLen = para.text.length + 2;
    if (currentGroup.length > 0 && currentLen + additionLen > maxChunkChars) {
      rawChunks.push(currentGroup);
      // Carry the trailing paragraph forward for cross-section continuity
      const overlap = currentGroup[currentGroup.length - 1];
      currentGroup = overlap ? [overlap, para] : [para];
      currentLen = currentGroup.reduce((sum, p) => sum + p.text.length + 2, 0);
    } else {
      currentGroup.push(para);
      currentLen += additionLen;
    }
  }

  if (currentGroup.length > 0) {
    rawChunks.push(currentGroup);
  }

  return rawChunks.map((group, idx) => ({
    chunkIndex: idx,
    totalChunks: rawChunks.length,
    paragraphs: group,
    text: group.map((p) => p.text).join('\n\n'),
  }));
}

const EXCEPTION_WORDS = /\b(except|unless|excluding|other than|but not|save for)\b/i;

function requirementDedupKey(item: RawProviderRequirementItem): string {
  const normalizedRule = item.rule
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const normalizedQuote = normalizeForQuoteMatch(item.sourceQuote ?? '');
  const exceptionClause = EXCEPTION_WORDS.test(item.rule) ? normalizedRule : '';

  return JSON.stringify([
    item.category,
    item.modality,
    item.operator,
    item.expectedValue,
    item.expectedUnit,
    normalizedRule,
    exceptionClause,
    normalizedQuote.slice(0, 80),
  ]);
}

export function mergeChunkRequirements(
  items: RawProviderRequirementItem[]
): RawProviderRequirementItem[] {
  const seen = new Map<string, RawProviderRequirementItem>();
  const ordered: RawProviderRequirementItem[] = [];

  for (const rawItem of items) {
    const normalized = normalizeBoundaryItem(rawItem);
    const key = requirementDedupKey(normalized);
    const existing = seen.get(key);

    if (!existing) {
      seen.set(key, normalized);
      ordered.push(normalized);
      continue;
    }

    // Never merge away differing exception wording or differing quotes
    if (
      EXCEPTION_WORDS.test(existing.rule) !== EXCEPTION_WORDS.test(normalized.rule) ||
      (existing.sourceQuote &&
        normalized.sourceQuote &&
        normalizeForQuoteMatch(existing.sourceQuote) !==
          normalizeForQuoteMatch(normalized.sourceQuote))
    ) {
      ordered.push(normalized);
      continue;
    }

    // Keep the better-grounded quote/locator if duplicate comes from chunk overlap
    if (!existing.sourceQuote && normalized.sourceQuote) {
      existing.sourceQuote = normalized.sourceQuote;
    }
    if (!existing.sourceLocator && normalized.sourceLocator) {
      existing.sourceLocator = normalized.sourceLocator;
    }
  }

  return ordered;
}

const PROMO_CODE_PATTERN = /\b([A-Z]{2,}[A-Z0-9]*\d+[A-Z0-9]*)\b/g;
const DISCOUNT_PERCENT_PATTERN = /\b(\d{1,3})\s*%\s*(off|discount)\b/gi;

export function buildBriefConflicts(params: {
  requirements: RawProviderRequirementItem[];
  modelConflicts: RawProviderConflict[];
}): BriefConflictStored[] {
  const conflicts: BriefConflictStored[] = [];
  const seenFingerprints = new Set<string>();

  for (const mc of params.modelConflicts) {
    const fp = normalizeForQuoteMatch(mc.quotes.join('||'));
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    conflicts.push({
      id: createId('cnf'),
      summary: mc.summary,
      quotes: mc.quotes,
      locators: mc.locators,
      question: mc.question,
      status: 'unresolved',
      resolutionNote: null,
    });
  }

  // Deterministic safeguard: detect differing promo codes or discount percentages across promo rules
  const promoCodes = new Map<string, RawProviderRequirementItem>();
  const discountPercents = new Map<string, RawProviderRequirementItem>();

  for (const req of params.requirements) {
    if (req.category !== 'spoken_claim' && req.category !== 'on_screen_text') {
      continue;
    }
    const text = `${req.rule} ${req.sourceQuote ?? ''}`;
    for (const match of text.matchAll(PROMO_CODE_PATTERN)) {
      const code = match[1];
      if (code && !promoCodes.has(code)) {
        promoCodes.set(code, req);
      }
    }
    for (const match of text.matchAll(DISCOUNT_PERCENT_PATTERN)) {
      const pct = match[1];
      if (pct && !discountPercents.has(pct)) {
        discountPercents.set(pct, req);
      }
    }
  }

  if (promoCodes.size > 1 && conflicts.length === 0) {
    const entries = Array.from(promoCodes.entries());
    const quotes = entries.map(([, r]) => r.sourceQuote ?? r.rule);
    const locators = entries
      .map(([, r]) => r.sourceLocator)
      .filter((loc): loc is string => Boolean(loc));
    const codeList = entries.map(([code]) => code).join(' vs ');
    conflicts.push({
      id: createId('cnf'),
      summary: `Conflicting promo codes found in brief (${codeList})`,
      quotes,
      locators,
      question: `Which promo code should be enforced in the video (${codeList})?`,
      status: 'unresolved',
      resolutionNote: null,
    });
  } else if (discountPercents.size > 1 && conflicts.length === 0) {
    const entries = Array.from(discountPercents.entries());
    const quotes = entries.map(([, r]) => r.sourceQuote ?? r.rule);
    const locators = entries
      .map(([, r]) => r.sourceLocator)
      .filter((loc): loc is string => Boolean(loc));
    const pctList = entries.map(([pct]) => `${pct}%`).join(' vs ');
    conflicts.push({
      id: createId('cnf'),
      summary: `Conflicting discount offers found in brief (${pctList})`,
      quotes,
      locators,
      question: `Which discount percentage is accurate (${pctList})?`,
      status: 'unresolved',
      resolutionNote: null,
    });
  }

  return conflicts;
}
