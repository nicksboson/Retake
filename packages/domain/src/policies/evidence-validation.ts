import {
  RawGeminiVideoAnalysisSchema,
  type AudioOutcome,
  type ObservationSource,
  type RawGeminiVideoAnalysis,
  type TranscriptWordDto,
} from '@retake/contracts';
import { AppError } from '../errors/app-error';
import { assertSafeRequirementText } from './requirements-processing';

const MODALITY_TO_SOURCE: Record<'visual' | 'audio' | 'ocr', ObservationSource> = {
  visual: 'gemini_visual',
  audio: 'gemini_audio',
  ocr: 'gemini_ocr',
};

const MAX_MINOR_CLAMP_MS = 500;
const OUT_OF_BOUNDS_TOLERANCE_MS = 2000;
const PURE_PUNCTUATION_PATTERN = /^[\s.,!?;:\-–—'"`…♪♫[\]()]*$/;

export interface ValidatedObservationInput {
  source: ObservationSource;
  modality: 'visual' | 'audio' | 'ocr';
  startMs: number | null;
  endMs: number | null;
  rawStartSec: number | null;
  rawEndSec: number | null;
  content: string;
  verbatimText: string | null;
  uncertainty: string | null;
}

export interface ValidatedGeminiAnalysis {
  summary: string;
  observations: ValidatedObservationInput[];
  coverageLimitations: string[];
  undetectedCues: string[];
}

function toValidatedTimeBounds(params: {
  startSec: number | null;
  endSec: number | null;
  durationMs: number;
  label: string;
}): { startMs: number | null; endMs: number | null } {
  const { startSec, endSec, durationMs, label } = params;

  if (startSec === null && endSec === null) {
    return { startMs: null, endMs: null };
  }

  if (startSec === null && endSec !== null) {
    throw AppError.unprocessable(
      'PROVIDER_INVALID_OUTPUT',
      `${label} provided endSec without startSec.`
    );
  }

  const s = startSec as number;
  const e = endSec === null ? s : endSec;

  if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e < 0) {
    throw AppError.unprocessable(
      'PROVIDER_INVALID_OUTPUT',
      `${label} contained a negative or non-finite timestamp.`
    );
  }

  if (e < s) {
    throw AppError.unprocessable(
      'PROVIDER_INVALID_OUTPUT',
      `${label} had reversed interval bounds (endSec < startSec).`
    );
  }

  let startMs = Math.round(s * 1000);
  let endMs = Math.round(e * 1000);

  if (durationMs > 0) {
    if (
      startMs > durationMs + MAX_MINOR_CLAMP_MS ||
      endMs > durationMs + MAX_MINOR_CLAMP_MS
    ) {
      throw AppError.unprocessable(
        'PROVIDER_INVALID_OUTPUT',
        `${label} timestamp (${endMs}ms) exceeds video duration (${durationMs}ms).`
      );
    }
    startMs = Math.min(startMs, durationMs);
    endMs = Math.min(Math.max(startMs, endMs), durationMs);
  }

  return { startMs, endMs };
}

export interface SalvagedGeminiAnalysisResult {
  analysis: ValidatedGeminiAnalysis;
  droppedInvalidItems: Array<{ index: number; reason: string }>;
  incompleteWarnings: string[];
}

/**
 * After a single re-request retry, salvages valid observations while dropping
 * major invalid/out-of-bounds timings and recording an explicit incomplete-evidence warning.
 * Never silently clamps major timing errors.
 */
export function salvageValidGeminiObservationsWithWarning(
  rawInput: unknown,
  durationMs: number
): SalvagedGeminiAnalysisResult {
  const parsed = RawGeminiVideoAnalysisSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw AppError.unprocessable(
      'PROVIDER_INVALID_OUTPUT',
      'Video analysis response did not match the expected schema.',
      { issues: parsed.error.issues.slice(0, 10) }
    );
  }

  const raw: RawGeminiVideoAnalysis = parsed.data;
  const summary = raw.summary.trim();
  assertSafeRequirementText(summary, 'videoAnalysis.summary');

  const observations: ValidatedObservationInput[] = [];
  const droppedInvalidItems: Array<{ index: number; reason: string }> = [];

  for (let i = 0; i < raw.observations.length; i += 1) {
    const item = raw.observations[i]!;
    const content = item.content.trim();
    if (!content) continue;

    assertSafeRequirementText(content, `observation[${i}].content`);
    const verbatimText = item.verbatimText?.trim() || null;
    if (verbatimText) {
      assertSafeRequirementText(verbatimText, `observation[${i}].verbatimText`);
    }
    const uncertainty = item.uncertainty?.trim() || null;
    if (uncertainty) {
      assertSafeRequirementText(uncertainty, `observation[${i}].uncertainty`);
    }

    try {
      const { startMs, endMs } = toValidatedTimeBounds({
        startSec: item.startSec,
        endSec: item.endSec,
        durationMs,
        label: `observation[${i}]`,
      });

      observations.push({
        source: MODALITY_TO_SOURCE[item.modality],
        modality: item.modality,
        startMs,
        endMs,
        rawStartSec: item.startSec,
        rawEndSec: item.endSec,
        content,
        verbatimText,
        uncertainty,
      });
    } catch (err) {
      droppedInvalidItems.push({
        index: i,
        reason: err instanceof Error ? err.message : 'Invalid timestamp bounds',
      });
    }
  }

  observations.sort((a, b) => {
    const aTime = a.startMs ?? Number.MAX_SAFE_INTEGER;
    const bTime = b.startMs ?? Number.MAX_SAFE_INTEGER;
    return aTime - bTime;
  });

  const coverageLimitations = raw.coverageLimitations
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of coverageLimitations) {
    assertSafeRequirementText(entry, 'coverageLimitations');
  }

  const undetectedCues = raw.undetectedCues
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of undetectedCues) {
    assertSafeRequirementText(entry, 'undetectedCues');
  }

  const incompleteWarnings: string[] = [];
  if (droppedInvalidItems.length > 0) {
    incompleteWarnings.push(
      `Dropped ${droppedInvalidItems.length} model observation${droppedInvalidItems.length === 1 ? '' : 's'} with invalid or out-of-bounds timestamps after re-verification; review timing coverage manually.`
    );
  }

  return {
    analysis: {
      summary,
      observations,
      coverageLimitations,
      undetectedCues,
    },
    droppedInvalidItems,
    incompleteWarnings,
  };
}

export function validateAndNormalizeGeminiAnalysis(
  rawInput: unknown,
  durationMs: number
): ValidatedGeminiAnalysis {
  const parsed = RawGeminiVideoAnalysisSchema.safeParse(rawInput);
  if (!parsed.success) {
    throw AppError.unprocessable(
      'PROVIDER_INVALID_OUTPUT',
      'Video analysis response did not match the expected schema.',
      { issues: parsed.error.issues.slice(0, 10) }
    );
  }

  const raw: RawGeminiVideoAnalysis = parsed.data;
  const summary = raw.summary.trim();
  assertSafeRequirementText(summary, 'videoAnalysis.summary');

  const observations: ValidatedObservationInput[] = [];
  for (let i = 0; i < raw.observations.length; i += 1) {
    const item = raw.observations[i]!;
    const content = item.content.trim();
    if (!content) continue;

    assertSafeRequirementText(content, `observation[${i}].content`);
    const verbatimText = item.verbatimText?.trim() || null;
    if (verbatimText) {
      assertSafeRequirementText(verbatimText, `observation[${i}].verbatimText`);
    }
    const uncertainty = item.uncertainty?.trim() || null;
    if (uncertainty) {
      assertSafeRequirementText(uncertainty, `observation[${i}].uncertainty`);
    }

    const { startMs, endMs } = toValidatedTimeBounds({
      startSec: item.startSec,
      endSec: item.endSec,
      durationMs,
      label: `observation[${i}]`,
    });

    observations.push({
      source: MODALITY_TO_SOURCE[item.modality],
      modality: item.modality,
      startMs,
      endMs,
      rawStartSec: item.startSec,
      rawEndSec: item.endSec,
      content,
      verbatimText,
      uncertainty,
    });
  }

  observations.sort((a, b) => {
    const aTime = a.startMs ?? Number.MAX_SAFE_INTEGER;
    const bTime = b.startMs ?? Number.MAX_SAFE_INTEGER;
    return aTime - bTime;
  });

  const coverageLimitations = raw.coverageLimitations
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of coverageLimitations) {
    assertSafeRequirementText(entry, 'coverageLimitations');
  }

  const undetectedCues = raw.undetectedCues
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  for (const entry of undetectedCues) {
    assertSafeRequirementText(entry, 'undetectedCues');
  }

  return {
    summary,
    observations,
    coverageLimitations,
    undetectedCues,
  };
}

export interface WhisperRawWord {
  word: string;
  start: number;
  end: number;
}

export interface WhisperRawSegment {
  start: number;
  end: number;
  text: string;
  no_speech_prob?: number | null;
  avg_logprob?: number | null;
}

export interface WhisperChunkTranscript {
  chunkOffsetMs: number;
  streamOffsetMs: number;
  durationMs: number;
  language: string | null;
  segments: WhisperRawSegment[];
  words?: WhisperRawWord[];
}

export interface ValidatedTranscriptSegmentInput {
  startMs: number;
  endMs: number;
  content: string;
  language: string | null;
  uncertainty: string | null;
  noSpeechProb: number | null;
  avgLogprob: number | null;
  words: TranscriptWordDto[];
}

export interface ValidatedWhisperResult {
  audioOutcome: Extract<AudioOutcome, 'transcribed' | 'silent_audio'>;
  language: string | null;
  segments: ValidatedTranscriptSegmentInput[];
}

function normalizeTokenForDedup(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

export function rebaseAndDeduplicateWhisperChunks(
  chunks: WhisperChunkTranscript[]
): ValidatedWhisperResult {
  const rawSegments: ValidatedTranscriptSegmentInput[] = [];
  const allWords: TranscriptWordDto[] = [];
  let primaryLanguage: string | null = null;

  for (const chunk of chunks) {
    if (!primaryLanguage && chunk.language) {
      primaryLanguage = chunk.language.trim() || null;
    }

    const baseOffsetMs = Math.max(0, chunk.streamOffsetMs) + Math.max(0, chunk.chunkOffsetMs);

    for (const w of chunk.words ?? []) {
      const text = w.word.trim();
      if (!text) continue;
      assertSafeRequirementText(text, 'whisper.word');
      const startMs = Math.max(0, baseOffsetMs + Math.round(w.start * 1000));
      const endMs = Math.max(startMs, baseOffsetMs + Math.round(w.end * 1000));
      if (chunk.durationMs > 0 && startMs > chunk.durationMs + OUT_OF_BOUNDS_TOLERANCE_MS) {
        continue;
      }
      allWords.push({
        word: text,
        startMs: chunk.durationMs > 0 ? Math.min(startMs, chunk.durationMs) : startMs,
        endMs: chunk.durationMs > 0 ? Math.min(endMs, chunk.durationMs) : endMs,
      });
    }

    for (let i = 0; i < chunk.segments.length; i += 1) {
      const seg = chunk.segments[i]!;
      const content = seg.text.trim();
      if (!content) continue;
      assertSafeRequirementText(content, `whisper.segment[${i}]`);

      const noSpeechProb =
        typeof seg.no_speech_prob === 'number' && Number.isFinite(seg.no_speech_prob)
          ? seg.no_speech_prob
          : null;
      const avgLogprob =
        typeof seg.avg_logprob === 'number' && Number.isFinite(seg.avg_logprob)
          ? seg.avg_logprob
          : null;

      // Filter pure non-speech hallucinated punctuation from silent tones/noise.
      if (
        PURE_PUNCTUATION_PATTERN.test(content) &&
        (noSpeechProb === null || noSpeechProb >= 0.7)
      ) {
        continue;
      }
      if (noSpeechProb !== null && noSpeechProb >= 0.95 && content.length <= 3) {
        continue;
      }

      if (!Number.isFinite(seg.start) || !Number.isFinite(seg.end) || seg.start < 0 || seg.end < seg.start) {
        throw AppError.unprocessable(
          'PROVIDER_INVALID_OUTPUT',
          'Speech transcription returned invalid negative or reversed segment timestamps.'
        );
      }

      let startMs = baseOffsetMs + Math.round(seg.start * 1000);
      let endMs = baseOffsetMs + Math.round(seg.end * 1000);

      if (chunk.durationMs > 0) {
        if (startMs > chunk.durationMs + OUT_OF_BOUNDS_TOLERANCE_MS) {
          throw AppError.unprocessable(
            'PROVIDER_INVALID_OUTPUT',
            `Speech segment start (${startMs}ms) exceeds video duration (${chunk.durationMs}ms).`
          );
        }
        startMs = Math.min(startMs, chunk.durationMs);
        endMs = Math.min(Math.max(startMs, endMs), chunk.durationMs);
      }

      const uncertainty =
        avgLogprob !== null && avgLogprob < -1.0
          ? 'Low speech confidence reported by transcription model.'
          : null;

      rawSegments.push({
        startMs,
        endMs,
        content,
        language: chunk.language?.trim() || null,
        uncertainty,
        noSpeechProb,
        avgLogprob,
        words: [],
      });
    }
  }

  rawSegments.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
  allWords.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);

  // Deduplicate overlapping words across split boundaries.
  const dedupedWords: TranscriptWordDto[] = [];
  for (const w of allWords) {
    const prev = dedupedWords[dedupedWords.length - 1];
    if (
      prev &&
      Math.abs(w.startMs - prev.startMs) <= 350 &&
      normalizeTokenForDedup(w.word) === normalizeTokenForDedup(prev.word)
    ) {
      continue;
    }
    dedupedWords.push(w);
  }

  // Deduplicate overlapping segments across split boundaries.
  const dedupedSegments: ValidatedTranscriptSegmentInput[] = [];
  for (const seg of rawSegments) {
    const prev = dedupedSegments[dedupedSegments.length - 1];
    if (prev && seg.startMs <= prev.endMs + 250) {
      const prevNorm = normalizeTokenForDedup(prev.content);
      const currNorm = normalizeTokenForDedup(seg.content);
      if (currNorm && (prevNorm === currNorm || prevNorm.endsWith(currNorm))) {
        prev.endMs = Math.max(prev.endMs, seg.endMs);
        continue;
      }
      if (prevNorm && currNorm.startsWith(prevNorm)) {
        prev.content = seg.content;
        prev.endMs = Math.max(prev.endMs, seg.endMs);
        continue;
      }
    }
    dedupedSegments.push(seg);
  }

  // Attach deduped word timings to each segment's window.
  for (const seg of dedupedSegments) {
    seg.words = dedupedWords.filter(
      (w) => w.startMs >= seg.startMs - 50 && w.startMs <= seg.endMs + 50
    );
  }

  if (dedupedSegments.length === 0) {
    return {
      audioOutcome: 'silent_audio',
      language: primaryLanguage,
      segments: [],
    };
  }

  return {
    audioOutcome: 'transcribed',
    language: primaryLanguage,
    segments: dedupedSegments,
  };
}
