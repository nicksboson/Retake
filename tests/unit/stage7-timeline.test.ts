import type { FindingDto } from '@retake/contracts';
import {
  buildReviewMarkersFromFindings,
  computeMarkerPercent,
  formatPlaybackClock,
  msToPlaybackSeconds,
} from '@retake/domain';

function makeFinding(overrides: Partial<FindingDto>): FindingDto {
  return {
    id: 'fnd_1',
    workspaceId: 'ws_01',
    runId: 'run_s7',
    campaignId: 'cmp_s7',
    videoId: 'vid_s7',
    videoVersion: 1,
    briefId: 'brf_s7',
    briefRevision: 1,
    requirementId: 'rqt_1',
    requirementOrderIndex: 0,
    requirementLabel: 'Show bottle',
    requirementRule: 'Show bottle clearly',
    requirementCategory: 'visual',
    requirementModality: 'visual',
    requirementPriority: 'mandatory',
    requirementVerificationMode: 'semantic',
    evaluationMode: 'semantic',
    verdict: 'satisfied',
    effectiveVerdict: 'satisfied',
    confidence: 'high',
    rationale: 'Bottle visible.',
    suggestedFix: null,
    suggestedInsertMs: null,
    evidenceRefs: [],
    occurrenceCount: 0,
    uncertaintyReasons: [],
    conflictNotice: null,
    modelId: 'openai/gpt-oss-120b',
    promptVersion: 'req_assess_v1',
    override: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('Stage 7 review timeline math and marker grouping', () => {
  it('converts timestamps accurately for first frame (0), mid-cut, last frame, and rejects invalid durations', () => {
    expect(computeMarkerPercent(0, 30_000)).toBe(0);
    expect(computeMarkerPercent(15_000, 30_000)).toBe(50);
    expect(computeMarkerPercent(30_000, 30_000)).toBe(100);

    // Invalid durations return null without NaN/Infinity
    expect(computeMarkerPercent(5000, 0)).toBeNull();
    expect(computeMarkerPercent(5000, -1000)).toBeNull();
    expect(computeMarkerPercent(5000, Number.NaN)).toBeNull();

    expect(msToPlaybackSeconds(0, 30_000)).toBe(0);
    expect(msToPlaybackSeconds(14_500, 30_000)).toBe(14.5);
    expect(msToPlaybackSeconds(35_000, 30_000)).toBe(30);
    expect(formatPlaybackClock(0)).toBe('00:00');
    expect(formatPlaybackClock(65_900)).toBe('01:05');
  });

  it('creates separate markers for repeated evidence, groups crowded markers by highest severity, and places untimed items in wholeVideoFindingIds', () => {
    const repeated = makeFinding({
      id: 'fnd_repeat',
      requirementLabel: 'Bottle twice',
      verdict: 'satisfied',
      effectiveVerdict: 'satisfied',
      evidenceRefs: [
        {
          evidenceId: 'ev_1',
          source: 'gemini_visual',
          startMs: 0,
          endMs: 2000,
          quote: 'First appearance at 0s',
        },
        {
          evidenceId: 'ev_2',
          source: 'gemini_visual',
          startMs: 25_000,
          endMs: 28_000,
          quote: 'Second appearance at 25s',
        },
      ],
    });

    const overlappingFail = makeFinding({
      id: 'fnd_fail_overlap',
      requirementId: 'rqt_2',
      requirementLabel: 'Missing disclaimer',
      verdict: 'failed',
      effectiveVerdict: 'failed',
      evidenceRefs: [
        {
          evidenceId: 'ev_3',
          source: 'gemini_ocr',
          startMs: 500,
          endMs: 2500,
          quote: 'Disclaimer too tiny',
        },
      ],
    });

    const untimed = makeFinding({
      id: 'fnd_untimed',
      requirementId: 'rqt_3',
      requirementLabel: 'Duration under 45s',
      evaluationMode: 'deterministic',
      evidenceRefs: [
        {
          evidenceId: 'ev_meta_1',
          source: 'ffprobe',
          startMs: null,
          endMs: null,
          quote: 'Duration 30000 ms',
        },
      ],
    });

    const { markers, markerGroups, wholeVideoFindingIds } = buildReviewMarkersFromFindings({
      findings: [repeated, overlappingFail, untimed],
      durationMs: 30_000,
    });

    // Repeated appearance yields 2 separate markers pointing to fnd_repeat
    expect(markers.filter((m) => m.findingId === 'fnd_repeat')).toHaveLength(2);
    expect(markers).toHaveLength(3);

    // Untimed FFprobe finding placed under Whole video
    expect(wholeVideoFindingIds).toEqual(['fnd_untimed']);

    // Markers at 0ms (0%) and 500ms (1.67%) crowd into one group with highestVerdict = 'failed'
    expect(markerGroups).toHaveLength(2);
    expect(markerGroups[0]?.markerCount).toBe(2);
    expect(markerGroups[0]?.highestVerdict).toBe('failed');
    expect(markerGroups[0]?.findingIds).toEqual(
      expect.arrayContaining(['fnd_repeat', 'fnd_fail_overlap'])
    );
    expect(markerGroups[1]?.markerCount).toBe(1);
    expect(markerGroups[1]?.startMs).toBe(25_000);
  });
});
