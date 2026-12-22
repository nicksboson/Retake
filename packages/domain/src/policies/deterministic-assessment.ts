import type {
  FindingConfidence,
  FindingEvaluationMode,
  FindingEvidenceRef,
  FindingVerdict,
  RequirementOperator,
  VideoMetadataDto,
} from '@retake/contracts';
import type { AnalysisRunDoc } from '../models/analysis-run.model';
import type { ObservationDoc } from '../models/observation.model';
import type { RequirementDoc } from '../models/requirement.model';

export interface EvaluatedFindingCandidate {
  requirementId: string;
  requirementOrderIndex: number;
  requirementLabel: string;
  requirementRule: string;
  requirementCategory: RequirementDoc['category'];
  requirementModality: RequirementDoc['modality'];
  requirementPriority: RequirementDoc['priority'];
  requirementVerificationMode: RequirementDoc['verificationMode'];
  evaluationMode: FindingEvaluationMode;
  verdict: FindingVerdict;
  confidence: FindingConfidence;
  rationale: string;
  suggestedFix: string | null;
  suggestedInsertMs: number | null;
  evidenceRefs: FindingEvidenceRef[];
  occurrenceCount: number;
  uncertaintyReasons: string[];
  conflictNotice: string | null;
  modelId: string | null;
  promptVersion: string | null;
}

export function classifyRequirementEvaluationMode(
  req: Pick<RequirementDoc, 'modality' | 'verificationMode' | 'category'>
): FindingEvaluationMode {
  if (
    req.modality === 'off_video' ||
    req.verificationMode === 'manual_off_video' ||
    req.category === 'posting_metadata'
  ) {
    return 'manual_off_video';
  }
  if (req.modality === 'metadata' || req.category === 'duration') {
    return 'deterministic';
  }
  return 'semantic';
}

function parseTargetDurationMs(req: RequirementDoc): number | null {
  const raw = req.expectedValue;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (req.expectedUnit === 'seconds') return Math.round(raw * 1000);
    if (req.expectedUnit === 'ms') return Math.round(raw);
    if (raw <= 600 && /\b(sec|secs|second|seconds|s)\b/i.test(`${req.label} ${req.rule}`)) {
      return Math.round(raw * 1000);
    }
    return Math.round(raw);
  }

  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    const match = /^([0-9]+(?:\.[0-9]+)?)\s*(ms|s|sec|secs|second|seconds)?$/i.exec(trimmed);
    if (match?.[1]) {
      const val = Number.parseFloat(match[1]);
      if (Number.isFinite(val)) {
        const unit = (match[2] ?? req.expectedUnit ?? '').toLowerCase();
        if (unit.startsWith('s')) return Math.round(val * 1000);
        if (unit === 'ms') return Math.round(val);
        if (val <= 600 && /\b(sec|secs|second|seconds|s)\b/i.test(`${req.label} ${req.rule}`)) {
          return Math.round(val * 1000);
        }
        return Math.round(val);
      }
    }
  }

  return null;
}

function compareNumericOperator(
  actual: number,
  expected: number,
  operator: RequirementOperator
): { evaluated: boolean; passed: boolean; symbol: string } {
  switch (operator) {
    case 'lt':
      return { evaluated: true, passed: actual < expected, symbol: '<' };
    case 'lte':
      return { evaluated: true, passed: actual <= expected, symbol: '<=' };
    case 'gt':
      return { evaluated: true, passed: actual > expected, symbol: '>' };
    case 'gte':
      return { evaluated: true, passed: actual >= expected, symbol: '>=' };
    case 'eq':
      return { evaluated: true, passed: actual === expected, symbol: '==' };
    case 'neq':
      return { evaluated: true, passed: actual !== expected, symbol: '!=' };
    default:
      return { evaluated: false, passed: false, symbol: operator };
  }
}

function detectDeterministicVsModelConflict(params: {
  req: RequirementDoc;
  verdict: FindingVerdict;
  metadata: VideoMetadataDto;
  run: AnalysisRunDoc;
  observations: ObservationDoc[];
}): string | null {
  const { req, verdict, metadata, run, observations } = params;
  const textCorpus = [
    run.videoSummary ?? '',
    ...observations.map((o) => `${o.content} ${o.verbatimText ?? ''}`),
  ]
    .join(' ')
    .toLowerCase();

  if (req.category === 'duration' || req.expectedUnit === 'ms' || req.expectedUnit === 'seconds') {
    const targetMs = parseTargetDurationMs(req);
    if (targetMs !== null && verdict === 'failed') {
      const targetSec = Math.round(targetMs / 1000);
      if (
        textCorpus.includes(`under ${targetSec}s`) ||
        textCorpus.includes(`under ${targetSec} sec`) ||
        textCorpus.includes(`under ${targetSec} seconds`) ||
        textCorpus.includes(`duration requirement satisfied`)
      ) {
        return `Deterministic FFprobe check failed at ${metadata.durationMs.toLocaleString('en-US')} ms, conflicting with model duration wording.`;
      }
    }
  }

  if (/audio|voice|speech|sound/i.test(`${req.label} ${req.rule}`)) {
    const geminiHasAudioObs = observations.some((o) => o.source === 'gemini_audio');
    if (!metadata.hasAudio && geminiHasAudioObs) {
      return 'FFprobe reports no audio track in the video container, conflicting with audio observations.';
    }
  }

  return null;
}

export function evaluateManualOffVideoRequirement(req: RequirementDoc): EvaluatedFindingCandidate {
  return {
    requirementId: req._id,
    requirementOrderIndex: req.orderIndex,
    requirementLabel: req.label,
    requirementRule: req.rule,
    requirementCategory: req.category,
    requirementModality: req.modality,
    requirementPriority: req.priority,
    requirementVerificationMode: req.verificationMode,
    evaluationMode: 'manual_off_video',
    verdict: 'uncertain',
    confidence: 'low',
    rationale:
      'Off-video posting metadata (captions, hashtags, link stickers, or account tags) is not present inside the video file and remains unverifiable until supplied.',
    suggestedFix: null,
    suggestedInsertMs: null,
    evidenceRefs: [],
    occurrenceCount: 0,
    uncertaintyReasons: ['Off-video metadata unverifiable until supplied'],
    conflictNotice: null,
    modelId: null,
    promptVersion: null,
  };
}

export function evaluateDeterministicRequirement(params: {
  req: RequirementDoc;
  metadata: VideoMetadataDto;
  run: AnalysisRunDoc;
  observations: ObservationDoc[];
}): EvaluatedFindingCandidate {
  const { req, metadata, run, observations } = params;
  const ffprobeObs = observations.find((o) => o.source === 'ffprobe') ?? null;

  const ffprobeRef: FindingEvidenceRef[] = ffprobeObs
    ? [
        {
          evidenceId: ffprobeObs.evidenceId,
          source: 'ffprobe',
          startMs: ffprobeObs.startMs,
          endMs: ffprobeObs.endMs,
          quote: ffprobeObs.content,
        },
      ]
    : [];

  const combinedText = `${req.label} ${req.rule}`.toLowerCase();

  // 1. Duration rule check
  if (
    req.category === 'duration' ||
    req.expectedUnit === 'ms' ||
    req.expectedUnit === 'seconds' ||
    /\b(duration|length|under\s+\d+|at most\s+\d+|seconds?|ms)\b/i.test(combinedText)
  ) {
    const targetMs = parseTargetDurationMs(req);
    if (targetMs !== null) {
      const effectiveOp: RequirementOperator =
        req.operator === 'none' ? 'lte' : req.operator;
      const cmp = compareNumericOperator(metadata.durationMs, targetMs, effectiveOp);
      if (cmp.evaluated) {
        const verdict: FindingVerdict = cmp.passed ? 'satisfied' : 'failed';
        const conflictNotice = detectDeterministicVsModelConflict({
          req,
          verdict,
          metadata,
          run,
          observations,
        });
        return {
          requirementId: req._id,
          requirementOrderIndex: req.orderIndex,
          requirementLabel: req.label,
          requirementRule: req.rule,
          requirementCategory: req.category,
          requirementModality: req.modality,
          requirementPriority: req.priority,
          requirementVerificationMode: req.verificationMode,
          evaluationMode: 'deterministic',
          verdict,
          confidence: 'high',
          rationale: cmp.passed
            ? `Measured duration ${metadata.durationMs.toLocaleString('en-US')} ms satisfies deterministic threshold (${cmp.symbol} ${targetMs.toLocaleString('en-US')} ms).`
            : `Measured duration ${metadata.durationMs.toLocaleString('en-US')} ms fails deterministic threshold (${cmp.symbol} ${targetMs.toLocaleString('en-US')} ms).`,
          suggestedFix: cmp.passed
            ? null
            : `Trim cut so duration is ${cmp.symbol} ${(targetMs / 1000).toFixed(2)}s (${targetMs.toLocaleString('en-US')} ms).`,
          suggestedInsertMs: null,
          evidenceRefs: ffprobeRef,
          occurrenceCount: ffprobeRef.length,
          uncertaintyReasons: [],
          conflictNotice,
          modelId: 'deterministic/ffprobe-evaluator',
          promptVersion: 'deterministic_v1',
        };
      }
    }
  }

  // 2. Orientation / aspect ratio rule check
  if (
    /\b(portrait|landscape|square|vertical|horizontal|9:16|16:9|1:1)\b/i.test(
      `${combinedText} ${String(req.expectedValue ?? '')}`
    )
  ) {
    const expectedRaw = `${String(req.expectedValue ?? '')} ${combinedText}`.toLowerCase();
    let expectedOrientation: VideoMetadataDto['orientation'] | null = null;
    if (/\b(portrait|vertical|9:16)\b/.test(expectedRaw)) {
      expectedOrientation = 'portrait';
    } else if (/\b(landscape|horizontal|16:9)\b/.test(expectedRaw)) {
      expectedOrientation = 'landscape';
    } else if (/\b(square|1:1)\b/.test(expectedRaw)) {
      expectedOrientation = 'square';
    }

    if (expectedOrientation) {
      const matches = metadata.orientation === expectedOrientation;
      const passed = req.operator === 'neq' || req.operator === 'absent' ? !matches : matches;
      return {
        requirementId: req._id,
        requirementOrderIndex: req.orderIndex,
        requirementLabel: req.label,
        requirementRule: req.rule,
        requirementCategory: req.category,
        requirementModality: req.modality,
        requirementPriority: req.priority,
        requirementVerificationMode: req.verificationMode,
        evaluationMode: 'deterministic',
        verdict: passed ? 'satisfied' : 'failed',
        confidence: 'high',
        rationale: passed
          ? `Video orientation is ${metadata.orientation} (${metadata.displayWidth}×${metadata.displayHeight}), matching requirement.`
          : `Video orientation is ${metadata.orientation} (${metadata.displayWidth}×${metadata.displayHeight}), failing expected ${expectedOrientation}.`,
        suggestedFix: passed ? null : `Re-export the MP4 in ${expectedOrientation} framing.`,
        suggestedInsertMs: null,
        evidenceRefs: ffprobeRef,
        occurrenceCount: ffprobeRef.length,
        uncertaintyReasons: [],
        conflictNotice: null,
        modelId: 'deterministic/ffprobe-evaluator',
        promptVersion: 'deterministic_v1',
      };
    }
  }

  // 3. Audio stream presence check
  if (
    /\b(audio track|has audio|soundtrack|mute|muted|silent)\b/i.test(combinedText) &&
    typeof req.expectedValue === 'boolean'
  ) {
    const expectedAudio =
      req.operator === 'absent' || req.operator === 'neq'
        ? !req.expectedValue
        : req.expectedValue;
    const passed = metadata.hasAudio === expectedAudio;
    return {
      requirementId: req._id,
      requirementOrderIndex: req.orderIndex,
      requirementLabel: req.label,
      requirementRule: req.rule,
      requirementCategory: req.category,
      requirementModality: req.modality,
      requirementPriority: req.priority,
      requirementVerificationMode: req.verificationMode,
      evaluationMode: 'deterministic',
      verdict: passed ? 'satisfied' : 'failed',
      confidence: 'high',
      rationale: passed
        ? `Container audio stream state (hasAudio=${metadata.hasAudio}) matches rule.`
        : `Container audio stream state (hasAudio=${metadata.hasAudio}) fails rule.`,
      suggestedFix: passed ? null : 'Export the cut with an audible AAC audio track.',
      suggestedInsertMs: null,
      evidenceRefs: ffprobeRef,
      occurrenceCount: ffprobeRef.length,
      uncertaintyReasons: [],
      conflictNotice: detectDeterministicVsModelConflict({
        req,
        verdict: passed ? 'satisfied' : 'failed',
        metadata,
        run,
        observations,
      }),
      modelId: 'deterministic/ffprobe-evaluator',
      promptVersion: 'deterministic_v1',
    };
  }

  // Unrecognized deterministic rule shape -> explicit uncertain for human review
  return {
    requirementId: req._id,
    requirementOrderIndex: req.orderIndex,
    requirementLabel: req.label,
    requirementRule: req.rule,
    requirementCategory: req.category,
    requirementModality: req.modality,
    requirementPriority: req.priority,
    requirementVerificationMode: req.verificationMode,
    evaluationMode: 'deterministic',
    verdict: 'uncertain',
    confidence: 'low',
    rationale:
      'Metadata rule parameters could not be mapped to an exact deterministic check; manual confirmation required.',
    suggestedFix: null,
    suggestedInsertMs: null,
    evidenceRefs: ffprobeRef,
    occurrenceCount: ffprobeRef.length,
    uncertaintyReasons: ['Deterministic metadata comparison incomplete; verify manually'],
    conflictNotice: null,
    modelId: 'deterministic/ffprobe-evaluator',
    promptVersion: 'deterministic_v1',
  };
}
