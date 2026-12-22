import {
  AppError,
  DEFAULT_SPEECH_ALIGNMENT_TOLERANCE_MS,
  reconcileSpeechStreams,
  salvageValidGeminiObservationsWithWarning,
  validateAndNormalizeGeminiAnalysis,
  type ObservationDoc,
  type TranscriptSegmentDoc,
} from '@retake/domain';

function makeObs(
  overrides: Partial<ObservationDoc> & {
    _id: string;
    evidenceId: string;
    source: ObservationDoc['source'];
    modality: ObservationDoc['modality'];
    content: string;
  }
): ObservationDoc {
  const now = new Date('2026-12-20T00:00:00.000Z');
  return {
    workspaceId: 'ws_test',
    runId: 'run_test',
    startMs: 1000,
    endMs: 2500,
    verbatimText: null,
    uncertainty: null,
    rawStartSec: 1,
    rawEndSec: 2.5,
    modelId: 'gemini-helium',
    promptVersion: 'video_obs_v1',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeSeg(
  overrides: Partial<TranscriptSegmentDoc> & {
    _id: string;
    evidenceId: string;
    startMs: number;
    endMs: number;
    content: string;
  }
): TranscriptSegmentDoc {
  const now = new Date('2026-12-20T00:00:00.000Z');
  return {
    workspaceId: 'ws_test',
    runId: 'run_test',
    source: 'whisper',
    language: 'English',
    uncertainty: null,
    noSpeechProb: 0.01,
    avgLogprob: -0.1,
    words: [],
    modelId: 'whisper-large-v3',
    promptVersion: 'whisper_v1',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Stage 5 speech reconciliation, multilingual handling, and timestamp bounds', () => {
  it('does NOT flag written OCR (SAVE20) vs spoken Whisper (SAVE10) as a speech conflict', () => {
    const conflicts = reconcileSpeechStreams({
      observations: [
        makeObs({
          _id: 'obs_ocr_1',
          evidenceId: 'obs_01',
          source: 'gemini_ocr',
          modality: 'ocr',
          startMs: 14_000,
          endMs: 17_000,
          content: 'On-screen banner reads SAVE20',
          verbatimText: 'SAVE20',
        }),
        makeObs({
          _id: 'obs_vis_1',
          evidenceId: 'obs_02',
          source: 'gemini_visual',
          modality: 'visual',
          startMs: 1000,
          endMs: 3000,
          content: 'Creator holds bottle',
          verbatimText: null,
        }),
      ],
      transcriptSegments: [
        makeSeg({
          _id: 'seg_1',
          evidenceId: 'seg_01',
          startMs: 14_200,
          endMs: 15_800,
          content: 'Use code SAVE10 at checkout',
        }),
      ],
    });

    expect(conflicts).toHaveLength(0);
  });

  it('flags like-modality spoken code/number discrepancies and retains both verbatim quotes', () => {
    const conflicts = reconcileSpeechStreams({
      observations: [
        makeObs({
          _id: 'obs_aud_1',
          evidenceId: 'obs_aud_01',
          source: 'gemini_audio',
          modality: 'audio',
          startMs: 14_500,
          endMs: 15_600,
          content: 'Creator says promo code SAVE20 loudly',
          verbatimText: 'Use code SAVE20 today for 20% off',
        }),
      ],
      transcriptSegments: [
        makeSeg({
          _id: 'seg_1',
          evidenceId: 'seg_01',
          startMs: 14_200,
          endMs: 16_000,
          content: 'Use code SAVE10 today for 10% off',
        }),
      ],
    });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      kind: 'code_or_number_mismatch',
      geminiObservationId: 'obs_aud_1',
      geminiEvidenceId: 'obs_aud_01',
      geminiText: 'Use code SAVE20 today for 20% off',
      whisperSegmentIds: ['seg_1'],
      whisperEvidenceIds: ['seg_01'],
      whisperText: 'Use code SAVE10 today for 10% off',
      startMs: 14_200,
      endMs: 16_000,
    });
  });

  it('flags overlapping non-numeric transcript mismatches and keeps separated occurrences isolated', () => {
    const conflicts = reconcileSpeechStreams({
      toleranceMs: DEFAULT_SPEECH_ALIGNMENT_TOLERANCE_MS,
      observations: [
        makeObs({
          _id: 'obs_repeat_1',
          evidenceId: 'obs_01',
          source: 'gemini_audio',
          modality: 'audio',
          startMs: 1000,
          endMs: 2500,
          content: 'Shop Minto fresh mints today',
          verbatimText: 'Shop Minto fresh mints today',
        }),
        makeObs({
          _id: 'obs_repeat_2',
          evidenceId: 'obs_02',
          source: 'gemini_audio',
          modality: 'audio',
          startMs: 18_000,
          endMs: 19_500,
          content: 'Drink chilled lemon sparkle right away',
          verbatimText: 'Drink chilled lemon sparkle right away',
        }),
      ],
      transcriptSegments: [
        makeSeg({
          _id: 'seg_1',
          evidenceId: 'seg_01',
          startMs: 1100,
          endMs: 2400,
          content: 'Shop Minto fresh mints today',
        }),
        makeSeg({
          _id: 'seg_2',
          evidenceId: 'seg_02',
          startMs: 18_200,
          endMs: 19_600,
          content: 'Order warm herbal tea online',
        }),
      ],
    });

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({
      kind: 'transcript_mismatch',
      geminiObservationId: 'obs_repeat_2',
      geminiText: 'Drink chilled lemon sparkle right away',
      whisperText: 'Order warm herbal tea online',
    });
  });

  it('supports Hindi (Devanagari) and mixed Hindi/English speech reconciliation accurately', () => {
    // Mixed Devanagari vs Romanized Hinglish with matching promo code -> no false conflict
    const agreedMixed = reconcileSpeechStreams({
      observations: [
        makeObs({
          _id: 'obs_hi_1',
          evidenceId: 'obs_hi_01',
          source: 'gemini_audio',
          modality: 'audio',
          startMs: 3000,
          endMs: 5000,
          content: 'Abhi code SAVE20 lagao',
          verbatimText: 'Abhi code SAVE20 lagao',
        }),
      ],
      transcriptSegments: [
        makeSeg({
          _id: 'seg_hi_1',
          evidenceId: 'seg_hi_01',
          language: 'Hindi',
          startMs: 3100,
          endMs: 5100,
          content: 'अभी कोड SAVE20 लगाओ',
        }),
      ],
    });
    expect(agreedMixed).toHaveLength(0);

    // Mixed Devanagari vs Romanized Hinglish with conflicting numbers -> catches conflict!
    const disputedMixed = reconcileSpeechStreams({
      observations: [
        makeObs({
          _id: 'obs_hi_2',
          evidenceId: 'obs_hi_02',
          source: 'gemini_audio',
          modality: 'audio',
          startMs: 7000,
          endMs: 9000,
          content: 'अभी ऑफर SAVE20 और 20% छूट पाओ',
          verbatimText: 'अभी ऑफर SAVE20 और 20% छूट पाओ',
        }),
      ],
      transcriptSegments: [
        makeSeg({
          _id: 'seg_hi_2',
          evidenceId: 'seg_hi_02',
          language: 'Hindi',
          startMs: 7200,
          endMs: 9200,
          content: 'Abhi offer SAVE10 aur 10% chhoot pao',
        }),
      ],
    });

    expect(disputedMixed).toHaveLength(1);
    expect(disputedMixed[0]?.kind).toBe('code_or_number_mismatch');
    expect(disputedMixed[0]?.geminiText).toContain('SAVE20');
    expect(disputedMixed[0]?.whisperText).toContain('SAVE10');
  });

  it('rejects negative, reversed, missing-start, and >duration+500ms bounds without silent major clamping, then salvages valid items with warning', () => {
    // Missing startSec when endSec present -> rejected
    expect(() =>
      validateAndNormalizeGeminiAnalysis(
        {
          summary: 'Invalid end without start',
          observations: [
            {
              modality: 'visual',
              startSec: null,
              endSec: 4,
              content: 'Broken interval',
              verbatimText: null,
              uncertainty: null,
            },
          ],
          coverageLimitations: [],
          undetectedCues: [],
        },
        10_000
      )
    ).toThrow(AppError);

    // 10.6s > 10s + 500ms -> rejected (NOT silently clamped)
    expect(() =>
      validateAndNormalizeGeminiAnalysis(
        {
          summary: 'Slightly over 500ms',
          observations: [
            {
              modality: 'visual',
              startSec: 9.0,
              endSec: 10.6,
              content: 'Exceeds 500ms tolerance',
              verbatimText: null,
              uncertainty: null,
            },
          ],
          coverageLimitations: [],
          undetectedCues: [],
        },
        10_000
      )
    ).toThrow(AppError);

    // Minor clamp <= 500ms AND null start/end are accepted
    const minorClamped = validateAndNormalizeGeminiAnalysis(
      {
        summary: 'Valid summary with global and near-end observations',
        observations: [
          {
            modality: 'visual',
            startSec: null,
            endSec: null,
            content: 'Vertical portrait framing throughout',
            verbatimText: null,
            uncertainty: null,
          },
          {
            modality: 'visual',
            startSec: 9.0,
            endSec: 10.4,
            content: 'End card stays until video finish',
            verbatimText: null,
            uncertainty: null,
          },
        ],
        coverageLimitations: [],
        undetectedCues: [],
      },
      10_000
    );
    expect(minorClamped.observations[0]?.endMs).toBe(10_000);
    expect(minorClamped.observations[1]?.startMs).toBeNull();

    // Salvage keeps valid items and drops invalid ones with an explicit warning
    const salvaged = salvageValidGeminiObservationsWithWarning(
      {
        summary: 'Mixed valid and invalid items',
        observations: [
          {
            modality: 'visual',
            startSec: 0,
            endSec: 2,
            content: 'Opening frame valid at t=0',
            verbatimText: null,
            uncertainty: null,
          },
          {
            modality: 'audio',
            startSec: -1,
            endSec: 1,
            content: 'Negative timestamp',
            verbatimText: null,
            uncertainty: null,
          },
          {
            modality: 'ocr',
            startSec: 15,
            endSec: 18,
            content: 'Beyond 10s duration',
            verbatimText: 'SAVE50',
            uncertainty: null,
          },
        ],
        coverageLimitations: [],
        undetectedCues: [],
      },
      10_000
    );

    expect(salvaged.analysis.observations).toHaveLength(1);
    expect(salvaged.analysis.observations[0]?.startMs).toBe(0);
    expect(salvaged.droppedInvalidItems).toHaveLength(2);
    expect(salvaged.incompleteWarnings).toHaveLength(1);
    expect(salvaged.incompleteWarnings[0]).toMatch(/Dropped 2 model observations/i);
  });
});
