import type { SpeechConflictKind } from '@retake/contracts';
import type { ObservationDoc } from '../models/observation.model';
import type { TranscriptSegmentDoc } from '../models/transcript-segment.model';

export const DEFAULT_SPEECH_ALIGNMENT_TOLERANCE_MS = 2500;

export interface ReconciledSpeechConflictCandidate {
  startMs: number;
  endMs: number;
  kind: SpeechConflictKind;
  geminiObservationId: string;
  geminiEvidenceId: string;
  geminiText: string;
  whisperSegmentIds: string[];
  whisperEvidenceIds: string[];
  whisperText: string;
}

const FRAMING_STOPWORDS = new Set([
  'the',
  'a',
  'an',
  'and',
  'or',
  'to',
  'at',
  'in',
  'on',
  'for',
  'of',
  'with',
  'is',
  'are',
  'use',
  'creator',
  'speaker',
  'says',
  'said',
  'speaks',
  'spoken',
  'promo',
  'code',
]);

function extractUnicodeTokens(text: string): string[] {
  const matches = text.match(/[\p{L}\p{M}\p{N}%]+/gu) ?? [];
  return matches.map((t) => t.toLowerCase());
}

function extractCodesAndNumbers(text: string): string[] {
  const tokens = extractUnicodeTokens(text);
  return tokens.filter((t) => /\p{N}/u.test(t));
}

function hasDevanagari(text: string): boolean {
  return /\p{Script=Devanagari}/u.test(text);
}

function haveExactCodeOrNumberAgreement(geminiText: string, whisperText: string): boolean {
  const gCodes = Array.from(new Set(extractCodesAndNumbers(geminiText)));
  const wCodes = Array.from(new Set(extractCodesAndNumbers(whisperText)));

  if (gCodes.length === 0 && wCodes.length === 0) {
    return true;
  }

  // Exact numeric/promo tokens must agree when both transcripts contain codes or numbers.
  if (gCodes.length > 0 && wCodes.length > 0) {
    const gSet = new Set(gCodes);
    const wSet = new Set(wCodes);
    const allMatch =
      gCodes.every((c) => wSet.has(c)) && wCodes.every((c) => gSet.has(c));
    return allMatch;
  }

  // Only one side reported a numeric/code token within the same speech window.
  return false;
}

function computeContentTokenContainment(geminiText: string, whisperText: string): number {
  const gTokens = extractUnicodeTokens(geminiText).filter((t) => !FRAMING_STOPWORDS.has(t));
  const wTokens = extractUnicodeTokens(whisperText).filter((t) => !FRAMING_STOPWORDS.has(t));

  if (gTokens.length === 0 || wTokens.length === 0) {
    return 1;
  }

  const gSet = new Set(gTokens);
  const wSet = new Set(wTokens);

  let intersection = 0;
  for (const token of gSet) {
    if (wSet.has(token)) {
      intersection += 1;
    }
  }

  return intersection / Math.min(gSet.size, wSet.size);
}

/**
 * Compares overlapping like-modality speech observations (`gemini_audio` vs `whisper`).
 * Visual/OCR observations (such as `gemini_ocr`) are never treated as speech conflicts.
 */
export function reconcileSpeechStreams(params: {
  observations: ObservationDoc[];
  transcriptSegments: TranscriptSegmentDoc[];
  toleranceMs?: number;
}): ReconciledSpeechConflictCandidate[] {
  const toleranceMs = Math.max(0, params.toleranceMs ?? DEFAULT_SPEECH_ALIGNMENT_TOLERANCE_MS);

  const audioObservations = params.observations.filter(
    (obs) => obs.source === 'gemini_audio' && obs.startMs !== null
  );
  const segments = [...params.transcriptSegments].sort((a, b) => a.startMs - b.startMs);

  if (audioObservations.length === 0 || segments.length === 0) {
    return [];
  }

  const conflicts: ReconciledSpeechConflictCandidate[] = [];

  for (const obs of audioObservations) {
    const gStart = obs.startMs as number;
    const gEnd = obs.endMs ?? gStart;
    const windowStart = Math.max(0, gStart - toleranceMs);
    const windowEnd = gEnd + toleranceMs;

    const overlapping = segments.filter(
      (seg) => seg.endMs >= windowStart && seg.startMs <= windowEnd
    );

    if (overlapping.length === 0) {
      continue;
    }

    const geminiText = (obs.verbatimText?.trim() || obs.content.trim());
    const whisperText = overlapping.map((s) => s.content.trim()).join(' ').trim();

    if (!geminiText || !whisperText) {
      continue;
    }

    // 1. Compare exact promo codes / numbers without aggressive normalization
    if (!haveExactCodeOrNumberAgreement(geminiText, whisperText)) {
      conflicts.push({
        startMs: Math.min(gStart, overlapping[0]!.startMs),
        endMs: Math.max(gEnd, overlapping[overlapping.length - 1]!.endMs),
        kind: 'code_or_number_mismatch',
        geminiObservationId: obs._id,
        geminiEvidenceId: obs.evidenceId,
        geminiText,
        whisperSegmentIds: overlapping.map((s) => s._id),
        whisperEvidenceIds: overlapping.map((s) => s.evidenceId),
        whisperText,
      });
      continue;
    }

    // 2. Skip lexeme mismatch false-positives across Devanagari vs Romanized Hinglish transliteration
    // when numeric/promo codes agree cleanly.
    const mixedScriptTransliteration =
      hasDevanagari(geminiText) !== hasDevanagari(whisperText);
    if (mixedScriptTransliteration) {
      continue;
    }

    const gMeaningful = extractUnicodeTokens(geminiText).filter(
      (t) => !FRAMING_STOPWORDS.has(t)
    );
    const wMeaningful = extractUnicodeTokens(whisperText).filter(
      (t) => !FRAMING_STOPWORDS.has(t)
    );

    if (gMeaningful.length >= 2 && wMeaningful.length >= 2) {
      const containment = computeContentTokenContainment(geminiText, whisperText);
      if (containment < 0.34) {
        conflicts.push({
          startMs: Math.min(gStart, overlapping[0]!.startMs),
          endMs: Math.max(gEnd, overlapping[overlapping.length - 1]!.endMs),
          kind: 'transcript_mismatch',
          geminiObservationId: obs._id,
          geminiEvidenceId: obs.evidenceId,
          geminiText,
          whisperSegmentIds: overlapping.map((s) => s._id),
          whisperEvidenceIds: overlapping.map((s) => s.evidenceId),
          whisperText,
        });
      }
    }
  }

  return conflicts;
}
