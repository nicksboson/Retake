import type { VideoMetadataDto } from '@retake/contracts';
import {
  AppError,
  buildIndexedEvidence,
  computeFindingsSummary,
  evaluateDeterministicRequirement,
  evaluateManualOffVideoRequirement,
  finalizeSemanticFinding,
  validateAndResolveGptAssessmentBatch,
  type AnalysisRunDoc,
  type ObservationDoc,
  type RequirementDoc,
  type SpeechConflictDoc,
  type TranscriptSegmentDoc,
} from '@retake/domain';

function makeRequirement(
  overrides: Partial<RequirementDoc> & { _id: string; label: string; rule: string }
): RequirementDoc {
  const now = new Date('2026-12-20T00:00:00.000Z');
  return {
    workspaceId: 'ws_s6',
    campaignId: 'cmp_s6',
    briefId: 'brf_s6',
    orderIndex: 0,
    sourceQuote: overrides.rule,
    sourceLocator: 'p_1',
    category: 'visual',
    modality: 'visual',
    priority: 'mandatory',
    verificationMode: 'semantic',
    expectedValue: null,
    expectedUnit: null,
    operator: 'present',
    provenance: 'ai',
    quoteVerified: true,
    verificationWarning: null,
    matchedParagraphIds: ['p_1'],
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeRun(overrides: Partial<AnalysisRunDoc> = {}): AnalysisRunDoc {
  const now = new Date('2026-12-20T00:00:00.000Z');
  return {
    _id: 'run_s6',
    workspaceId: 'ws_s6',
    campaignId: 'cmp_s6',
    videoId: 'vid_s6',
    videoVersion: 1,
    videoSha256: 'abc',
    briefId: 'brf_s6',
    briefRevision: 1,
    confirmedRequirementCount: 1,
    inputHash: 'hash_s6',
    state: 'ready',
    stepStates: {
      mediaValidation: 'succeeded',
      videoUnderstanding: 'succeeded',
      audioTranscription: 'succeeded',
      assessment: 'running',
    },
    audioOutcome: 'transcribed',
    audioLanguage: 'English',
    videoSummary: 'Creator demonstrates Minto bottle.',
    coverageLimitations: [],
    undetectedCues: [],
    incompleteEvidenceWarnings: [],
    proceedWithPartialEvidence: false,
    uncertainChecksFlagged: false,
    modelIds: {
      videoUnderstanding: 'gemini-helium',
      audioTranscription: 'whisper-large-v3',
      assessment: 'openai/gpt-oss-120b',
    },
    promptVersions: {
      videoUnderstanding: 'video_obs_v1',
      audioTranscription: 'whisper_v1',
      assessment: 'req_assess_v1',
    },
    activeRemoteUploads: [],
    attempts: 0,
    quotaState: 'none',
    isSample: false,
    failureCode: null,
    failureMessage: null,
    createdBy: 'usr_s6',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeMetadata(durationMs: number): VideoMetadataDto {
  return {
    containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
    videoCodec: 'h264',
    audioCodec: 'aac',
    hasAudio: true,
    durationMs,
    codedWidth: 1080,
    codedHeight: 1920,
    displayWidth: 1080,
    displayHeight: 1920,
    rotation: 0,
    orientation: 'portrait',
    fps: 30,
    bitrateBps: 1_200_000,
    audioSampleRateHz: 48_000,
    audioChannels: 2,
  };
}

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
    workspaceId: 'ws_s6',
    runId: 'run_s6',
    startMs: 1000,
    endMs: 3000,
    verbatimText: null,
    uncertainty: null,
    rawStartSec: 1,
    rawEndSec: 3,
    modelId: 'gemini-helium',
    promptVersion: 'video_obs_v1',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe('Stage 6 deterministic assessment, semantic invariants, citation validation & summary calculations', () => {
  it('evaluates exact numeric threshold durationMs < 45000 (passes at 44999, fails at exactly 45000) and surfaces model conflict', () => {
    const req = makeRequirement({
      _id: 'rqt_dur',
      label: 'Video under 45 seconds',
      rule: 'Total duration must be strictly less than 45000 ms',
      category: 'duration',
      modality: 'metadata',
      verificationMode: 'deterministic',
      operator: 'lt',
      expectedValue: 45_000,
      expectedUnit: 'ms',
    });

    const ffprobeObs = makeObs({
      _id: 'obs_meta',
      evidenceId: 'ev_meta_1',
      source: 'ffprobe',
      modality: 'metadata',
      startMs: null,
      endMs: null,
      content: 'File metadata',
    });

    const passFinding = evaluateDeterministicRequirement({
      req,
      metadata: makeMetadata(44_999),
      run: makeRun(),
      observations: [ffprobeObs],
    });
    expect(passFinding.verdict).toBe('satisfied');
    expect(passFinding.evidenceRefs[0]?.evidenceId).toBe('ev_meta_1');

    // Exact boundary 45000 fails, AND contradicts Gemini summary claiming "under 45 seconds"
    const failFinding = evaluateDeterministicRequirement({
      req,
      metadata: makeMetadata(45_000),
      run: makeRun({ videoSummary: 'Cut completes quickly under 45 seconds.' }),
      observations: [ffprobeObs],
    });
    expect(failFinding.verdict).toBe('failed');
    expect(failFinding.conflictNotice).toMatch(/45,000 ms/i);
  });

  it('rejects hallucinated evidence IDs, duplicate references, duplicate requirement outputs, and generated timestamps', () => {
    const obs = makeObs({
      _id: 'obs_1',
      evidenceId: 'ev_v_1',
      source: 'gemini_visual',
      modality: 'visual',
      startMs: 500,
      endMs: 2500,
      content: 'Creator holds bottle',
    });
    const { byId } = buildIndexedEvidence([obs], []);

    // Hallucinated/foreign evidenceId
    expect(() =>
      validateAndResolveGptAssessmentBatch({
        rawJson: {
          assessments: [
            {
              requirementId: 'rqt_1',
              verdict: 'satisfied',
              confidence: 'high',
              rationale: 'Bottle shown',
              evidenceIds: ['ev_hallucinated_999'],
              suggestedFix: null,
              notDetectedOnly: false,
            },
          ],
        },
        expectedRequirementIds: ['rqt_1'],
        validEvidenceById: byId,
      })
    ).toThrow(AppError);

    // Duplicate evidenceId inside one assessment
    expect(() =>
      validateAndResolveGptAssessmentBatch({
        rawJson: {
          assessments: [
            {
              requirementId: 'rqt_1',
              verdict: 'satisfied',
              confidence: 'high',
              rationale: 'Bottle shown',
              evidenceIds: ['ev_v_1', 'ev_v_1'],
              suggestedFix: null,
              notDetectedOnly: false,
            },
          ],
        },
        expectedRequirementIds: ['rqt_1'],
        validEvidenceById: byId,
      })
    ).toThrow(expect.objectContaining({ code: 'PROVIDER_INVALID_OUTPUT' }));

    // Duplicate requirementId result
    expect(() =>
      validateAndResolveGptAssessmentBatch({
        rawJson: {
          assessments: [
            {
              requirementId: 'rqt_1',
              verdict: 'satisfied',
              confidence: 'high',
              rationale: 'First row',
              evidenceIds: ['ev_v_1'],
              suggestedFix: null,
              notDetectedOnly: false,
            },
            {
              requirementId: 'rqt_1',
              verdict: 'failed',
              confidence: 'low',
              rationale: 'Duplicate row',
              evidenceIds: [],
              suggestedFix: null,
              notDetectedOnly: false,
            },
          ],
        },
        expectedRequirementIds: ['rqt_1'],
        validEvidenceById: byId,
      })
    ).toThrow(expect.objectContaining({ code: 'PROVIDER_INVALID_OUTPUT' }));

    // Forbidden generated timestamp key in model output
    expect(() =>
      validateAndResolveGptAssessmentBatch({
        rawJson: {
          assessments: [
            {
              requirementId: 'rqt_1',
              verdict: 'satisfied',
              confidence: 'high',
              rationale: 'Has timestamp',
              evidenceIds: ['ev_v_1'],
              suggestedFix: null,
              notDetectedOnly: false,
              startMs: 500,
            },
          ],
        },
        expectedRequirementIds: ['rqt_1'],
        validEvidenceById: byId,
      })
    ).toThrow(expect.objectContaining({ code: 'PROVIDER_INVALID_OUTPUT' }));
  });

  it('distinguishes absent required CTA (failed with null timestamp) from sampled prohibited absence (uncertain), subjective rules, unresolved conflicts, omitted items, off-video checks, and multiple occurrences', () => {
    const reqCta = makeRequirement({
      _id: 'rqt_cta',
      label: 'Say Shop Today CTA',
      rule: 'Creator must speak "Shop today" aloud',
      category: 'spoken_claim',
      modality: 'audio',
      operator: 'contains',
    });

    // Absent required CTA across complete audio inspection -> failed with null time & separate fix
    const absentRequired = finalizeSemanticFinding({
      req: reqCta,
      entry: {
        raw: {
          requirementId: 'rqt_cta',
          verdict: 'failed',
          confidence: 'high',
          rationale: 'Full audio track transcribed; "Shop today" was never spoken.',
          evidenceIds: [],
          suggestedFix: 'Add "Shop today" voiceover at end card.',
          notDetectedOnly: false,
        },
        resolvedRefs: [],
      },
      run: makeRun(),
      conflicts: [],
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_assess_v1',
    });
    expect(absentRequired.verdict).toBe('failed');
    expect(absentRequired.evidenceRefs).toEqual([]);
    expect(absentRequired.suggestedFix).toMatch(/Add "Shop today"/i);

    // Prohibited competitor logo with notDetectedOnly=true -> coerced to uncertain ("not detected" != "definitely absent")
    const reqProhibited = makeRequirement({
      _id: 'rqt_proh',
      label: 'No competitor logos',
      rule: 'Do not show competitor logos anywhere in frame',
      category: 'prohibited',
      modality: 'visual',
      operator: 'absent',
    });
    const prohibitedResult = finalizeSemanticFinding({
      req: reqProhibited,
      entry: {
        raw: {
          requirementId: 'rqt_proh',
          verdict: 'satisfied',
          confidence: 'high',
          rationale: 'No competitor logo seen.',
          evidenceIds: [],
          suggestedFix: null,
          notDetectedOnly: true,
        },
        resolvedRefs: [],
      },
      run: makeRun(),
      conflicts: [],
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_assess_v1',
    });
    expect(prohibitedResult.verdict).toBe('uncertain');
    expect(prohibitedResult.uncertaintyReasons[0]).toMatch(/sampled frames/i);

    // Subjective requirement -> forced uncertain even if model returned satisfied
    const reqSubj = makeRequirement({
      _id: 'rqt_subj',
      label: 'Authentic energetic delivery',
      rule: 'Creator must feel authentic and energetic',
      category: 'subjective_direction',
      modality: 'subjective',
      operator: 'none',
    });
    const subjResult = finalizeSemanticFinding({
      req: reqSubj,
      entry: {
        raw: {
          requirementId: 'rqt_subj',
          verdict: 'satisfied',
          confidence: 'high',
          rationale: 'Tone looks upbeat.',
          evidenceIds: ['ev_v_1'],
          suggestedFix: null,
          notDetectedOnly: false,
        },
        resolvedRefs: [
          {
            evidenceId: 'ev_v_1',
            source: 'gemini_visual',
            startMs: 500,
            endMs: 2500,
            quote: 'Creator smiles',
          },
        ],
      },
      run: makeRun(),
      conflicts: [],
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_assess_v1',
    });
    expect(subjResult.verdict).toBe('uncertain');

    // Conflicting speech evidence forces spoken claim uncertain with conflictNotice
    const unresolvedSpeechConflict: SpeechConflictDoc = {
      _id: 'cnf_1',
      workspaceId: 'ws_s6',
      runId: 'run_s6',
      startMs: 10_000,
      endMs: 12_000,
      kind: 'code_or_number_mismatch',
      geminiObservationId: 'obs_aud',
      geminiEvidenceId: 'ev_v_2',
      geminiText: 'Use SAVE10',
      whisperSegmentIds: ['seg_1'],
      whisperEvidenceIds: ['ev_a_1'],
      whisperText: 'Use SAVE20',
      status: 'unresolved',
      resolutionChoice: null,
      resolvedText: null,
      resolutionNote: null,
      resolvedBy: null,
      resolvedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const conflictResult = finalizeSemanticFinding({
      req: makeRequirement({
        _id: 'rqt_code',
        label: 'Say SAVE20',
        rule: 'Speak SAVE20 aloud',
        category: 'spoken_claim',
        modality: 'audio',
      }),
      entry: {
        raw: {
          requirementId: 'rqt_code',
          verdict: 'satisfied',
          confidence: 'medium',
          rationale: 'Whisper heard SAVE20.',
          evidenceIds: ['ev_a_1'],
          suggestedFix: null,
          notDetectedOnly: false,
        },
        resolvedRefs: [
          {
            evidenceId: 'ev_a_1',
            source: 'whisper',
            startMs: 10_000,
            endMs: 12_000,
            quote: 'Use SAVE20',
          },
        ],
      },
      run: makeRun(),
      conflicts: [unresolvedSpeechConflict],
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_assess_v1',
    });
    expect(conflictResult.verdict).toBe('uncertain');
    expect(conflictResult.conflictNotice).toMatch(/SAVE10.*SAVE20/);

    // Omitted requirement after single retry -> uncertain for human review
    const omittedResult = finalizeSemanticFinding({
      req: reqCta,
      entry: null,
      run: makeRun(),
      conflicts: [],
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_assess_v1',
    });
    expect(omittedResult.verdict).toBe('uncertain');

    // Two valid occurrences resolved chronologically
    const obsA = makeObs({
      _id: 'o1',
      evidenceId: 'ev_v_1',
      source: 'gemini_visual',
      modality: 'visual',
      startMs: 1200,
      endMs: 3000,
      content: 'Bottle shown early',
    });
    const obsB = makeObs({
      _id: 'o2',
      evidenceId: 'ev_v_4',
      source: 'gemini_visual',
      modality: 'visual',
      startMs: 18_500,
      endMs: 21_000,
      content: 'Bottle shown in closing frame',
    });
    const { byId: multiById } = buildIndexedEvidence([obsB, obsA], [] as TranscriptSegmentDoc[]);
    const multiBatch = validateAndResolveGptAssessmentBatch({
      rawJson: {
        assessments: [
          {
            requirementId: 'rqt_bottle',
            verdict: 'satisfied',
            confidence: 'high',
            rationale: 'Bottle appears twice cleanly.',
            evidenceIds: ['ev_v_4', 'ev_v_1'],
            suggestedFix: null,
            notDetectedOnly: false,
          },
        ],
      },
      expectedRequirementIds: ['rqt_bottle'],
      validEvidenceById: multiById,
    });
    const twoOcc = multiBatch.resolvedByReqId.get('rqt_bottle')!;
    expect(twoOcc.resolvedRefs).toHaveLength(2);
    expect(twoOcc.resolvedRefs[0]?.startMs).toBe(1200);
    expect(twoOcc.resolvedRefs[1]?.startMs).toBe(18_500);

    // Off-video metadata stays unverifiable until supplied
    const offVideo = evaluateManualOffVideoRequirement(
      makeRequirement({
        _id: 'rqt_caption',
        label: 'Include #ad in caption',
        rule: 'Post caption must include #ad',
        category: 'posting_metadata',
        modality: 'off_video',
        verificationMode: 'manual_off_video',
      })
    );
    expect(offVideo.verdict).toBe('uncertain');
    expect(offVideo.evaluationMode).toBe('manual_off_video');
  });

  it('computes server summary cleanly when zero applicable requirements exist', () => {
    const summary = computeFindingsSummary(
      [
        { effectiveVerdict: 'not_applicable', requirementPriority: 'mandatory', override: null },
        { effectiveVerdict: 'not_applicable', requirementPriority: 'recommended', override: null },
      ],
      makeRun(),
      0
    );

    expect(summary.totalRequirements).toBe(2);
    expect(summary.applicableCount).toBe(0);
    expect(summary.notApplicableCount).toBe(2);
    expect(summary.scorePercentage).toBeNull();
    expect(summary.mandatoryUnresolvedCount).toBe(0);
    expect(summary.allMandatorySatisfied).toBe(true);
  });

  it('handles legacy Stage 3/4 runs missing incompleteEvidenceWarnings or coverageLimitations arrays', () => {
    const legacyRun = {
      ...makeRun(),
      incompleteEvidenceWarnings: undefined,
      coverageLimitations: undefined,
      undetectedCues: undefined,
    } as unknown as AnalysisRunDoc;

    const finding = finalizeSemanticFinding({
      req: makeRequirement({
        _id: 'rqt_legacy',
        label: 'Show bottle',
        rule: 'Show bottle',
      }),
      entry: {
        raw: {
          requirementId: 'rqt_legacy',
          verdict: 'satisfied',
          confidence: 'high',
          rationale: 'Shown in opening frame.',
          evidenceIds: ['ev_v_1'],
          suggestedFix: null,
          notDetectedOnly: false,
        },
        resolvedRefs: [
          {
            evidenceId: 'ev_v_1',
            source: 'gemini_visual',
            startMs: 500,
            endMs: 2500,
            quote: 'Bottle visible',
          },
        ],
      },
      run: legacyRun,
      conflicts: [],
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_assess_v1',
    });

    const summary = computeFindingsSummary(
      [
        {
          effectiveVerdict: finding.verdict,
          requirementPriority: finding.requirementPriority,
          override: null,
        },
      ],
      legacyRun,
      0
    );

    expect(finding.verdict).toBe('satisfied');
    expect(summary.hasIncompleteEvidence).toBe(false);
    expect(summary.scorePercentage).toBe(100);
  });
});
