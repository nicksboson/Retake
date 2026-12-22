import {
  RawGptAssessmentBatchSchema,
  type FindingDto,
  type FindingEvidenceRef,
  type FindingsSummary,
  type FindingVerdict,
  type RawGptAssessmentItem,
} from '@retake/contracts';
import { AppError } from '../errors/app-error';
import type { AnalysisRunDoc } from '../models/analysis-run.model';
import type { ObservationDoc } from '../models/observation.model';
import type { RequirementDoc } from '../models/requirement.model';
import type { SpeechConflictDoc } from '../models/speech-conflict.model';
import type { TranscriptSegmentDoc } from '../models/transcript-segment.model';
import type { PromptEvidenceItem } from '../prompts/requirement-assessment.prompt';
import type { EvaluatedFindingCandidate } from './deterministic-assessment';
import { assertSafeRequirementText } from './requirements-processing';

export const ASSESSMENT_MAX_CONTEXT_CHARS = 18_000;
export const ASSESSMENT_CHUNK_CHARS = 14_000;

export interface IndexedEvidenceRecord extends PromptEvidenceItem {
  quote: string;
}

export function buildIndexedEvidence(
  observations: ObservationDoc[],
  transcriptSegments: TranscriptSegmentDoc[]
): {
  items: IndexedEvidenceRecord[];
  byId: Map<string, IndexedEvidenceRecord>;
} {
  const combined: IndexedEvidenceRecord[] = [
    ...observations.map((obs) => ({
      evidenceId: obs.evidenceId,
      source: obs.source,
      startMs: obs.startMs,
      endMs: obs.endMs,
      content: obs.content,
      verbatimText: obs.verbatimText,
      uncertainty: obs.uncertainty,
      quote: obs.verbatimText?.trim() || obs.content.trim(),
    })),
    ...transcriptSegments.map((seg) => ({
      evidenceId: seg.evidenceId,
      source: 'whisper' as const,
      startMs: seg.startMs,
      endMs: seg.endMs,
      content: seg.content,
      verbatimText: seg.content,
      uncertainty: seg.uncertainty,
      quote: seg.content.trim(),
    })),
  ];

  combined.sort((a, b) => {
    const aTime = a.startMs ?? Number.MAX_SAFE_INTEGER;
    const bTime = b.startMs ?? Number.MAX_SAFE_INTEGER;
    return aTime - bTime || a.evidenceId.localeCompare(b.evidenceId);
  });

  const byId = new Map<string, IndexedEvidenceRecord>();
  for (const item of combined) {
    byId.set(item.evidenceId, item);
  }

  return { items: combined, byId };
}

export function estimateEvidencePromptChars(items: PromptEvidenceItem[]): number {
  let total = 0;
  for (const item of items) {
    total += item.evidenceId.length + item.content.length + (item.verbatimText?.length ?? 0) + 96;
  }
  return total;
}

export function chunkIndexedEvidenceForAssessment(
  items: IndexedEvidenceRecord[],
  maxChunkChars = ASSESSMENT_CHUNK_CHARS
): IndexedEvidenceRecord[][] {
  if (items.length === 0) return [];
  const limit = Math.max(2000, maxChunkChars);
  const chunks: IndexedEvidenceRecord[][] = [];
  let current: IndexedEvidenceRecord[] = [];
  let currentChars = 0;

  for (const item of items) {
    const itemChars =
      item.evidenceId.length + item.content.length + (item.verbatimText?.length ?? 0) + 96;
    if (current.length > 0 && currentChars + itemChars > limit) {
      chunks.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += itemChars;
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

export interface ValidatedGptAssessmentEntry {
  raw: RawGptAssessmentItem;
  resolvedRefs: FindingEvidenceRef[];
}

export function validateAndResolveGptAssessmentBatch(params: {
  rawJson: unknown;
  expectedRequirementIds: string[];
  validEvidenceById: Map<string, IndexedEvidenceRecord>;
}): {
  resolvedByReqId: Map<string, ValidatedGptAssessmentEntry>;
  omittedRequirementIds: string[];
} {
  // Reject any unexpected generated timestamp properties proactively before Zod parse too
  if (params.rawJson && typeof params.rawJson === 'object' && 'assessments' in params.rawJson) {
    const arr = (params.rawJson as { assessments?: unknown }).assessments;
    if (Array.isArray(arr)) {
      for (const entry of arr) {
        if (entry && typeof entry === 'object') {
          const forbidden = ['startMs', 'endMs', 'startSec', 'endSec', 'timestamp', 'timestamps'];
          for (const key of forbidden) {
            if (key in entry) {
              throw AppError.unprocessable(
                'PROVIDER_INVALID_OUTPUT',
                `Model output contained forbidden generated timestamp field "${key}".`
              );
            }
          }
        }
      }
    }
  }

  const parsed = RawGptAssessmentBatchSchema.safeParse(params.rawJson);
  if (!parsed.success) {
    throw AppError.unprocessable(
      'PROVIDER_INVALID_OUTPUT',
      'Requirement assessment response did not conform to the expected strict schema.',
      { issues: parsed.error.issues.slice(0, 10) }
    );
  }

  const expectedSet = new Set(params.expectedRequirementIds);
  const resolvedByReqId = new Map<string, ValidatedGptAssessmentEntry>();

  for (const item of parsed.data.assessments) {
    if (!expectedSet.has(item.requirementId)) {
      throw AppError.unprocessable(
        'PROVIDER_INVALID_OUTPUT',
        `Assessment referenced unknown or foreign requirementId "${item.requirementId}".`
      );
    }

    if (resolvedByReqId.has(item.requirementId)) {
      throw AppError.unprocessable(
        'PROVIDER_INVALID_OUTPUT',
        `Assessment contained duplicate output for requirementId "${item.requirementId}".`
      );
    }

    assertSafeRequirementText(item.rationale, `assessment[${item.requirementId}].rationale`);
    if (item.suggestedFix) {
      assertSafeRequirementText(
        item.suggestedFix,
        `assessment[${item.requirementId}].suggestedFix`
      );
    }

    const seenEvidenceIds = new Set<string>();
    const resolvedRefs: FindingEvidenceRef[] = [];

    for (const evId of item.evidenceIds) {
      if (seenEvidenceIds.has(evId)) {
        throw AppError.unprocessable(
          'PROVIDER_INVALID_OUTPUT',
          `Assessment duplicated evidence reference "${evId}" on requirement "${item.requirementId}".`
        );
      }
      const stored = params.validEvidenceById.get(evId);
      if (!stored) {
        throw AppError.unprocessable(
          'PROVIDER_INVALID_OUTPUT',
          `Assessment cited unknown or foreign evidenceId "${evId}".`
        );
      }
      seenEvidenceIds.add(evId);
      resolvedRefs.push({
        evidenceId: stored.evidenceId,
        source: stored.source,
        startMs: stored.startMs,
        endMs: stored.endMs,
        quote: stored.quote,
      });
    }

    // Preserve chronological order of resolved evidence references (supports multiple occurrences).
    resolvedRefs.sort((a, b) => {
      const aTime = a.startMs ?? Number.MAX_SAFE_INTEGER;
      const bTime = b.startMs ?? Number.MAX_SAFE_INTEGER;
      return aTime - bTime || a.evidenceId.localeCompare(b.evidenceId);
    });

    resolvedByReqId.set(item.requirementId, {
      raw: item,
      resolvedRefs,
    });
  }

  const omittedRequirementIds = params.expectedRequirementIds.filter(
    (id) => !resolvedByReqId.has(id)
  );

  return { resolvedByReqId, omittedRequirementIds };
}

function isBranchFailedForModality(req: RequirementDoc, run: AnalysisRunDoc): boolean {
  if (req.modality === 'audio') {
    return run.stepStates.audioTranscription === 'failed';
  }
  if (req.modality === 'visual' || req.modality === 'ocr') {
    return run.stepStates.videoUnderstanding === 'failed';
  }
  return (
    run.stepStates.videoUnderstanding === 'failed' ||
    run.stepStates.audioTranscription === 'failed'
  );
}

export function finalizeSemanticFinding(params: {
  req: RequirementDoc;
  entry: ValidatedGptAssessmentEntry | null;
  run: AnalysisRunDoc;
  conflicts: SpeechConflictDoc[];
  modelId: string | null;
  promptVersion: string | null;
}): EvaluatedFindingCandidate {
  const { req, entry, run, conflicts, modelId, promptVersion } = params;
  const uncertaintyReasons: string[] = [];
  let conflictNotice: string | null = null;

  // Missing coverage after single retry -> explicit uncertain finding for human review
  if (!entry) {
    return {
      requirementId: req._id,
      requirementOrderIndex: req.orderIndex,
      requirementLabel: req.label,
      requirementRule: req.rule,
      requirementCategory: req.category,
      requirementModality: req.modality,
      requirementPriority: req.priority,
      requirementVerificationMode: req.verificationMode,
      evaluationMode: 'semantic',
      verdict: 'uncertain',
      confidence: 'low',
      rationale:
        'Model assessment omitted this requirement after single subset retry; human reviewer verification required.',
      suggestedFix: null,
      suggestedInsertMs: null,
      evidenceRefs: [],
      occurrenceCount: 0,
      uncertaintyReasons: ['Omitted from model assessment after single retry'],
      conflictNotice: null,
      modelId,
      promptVersion,
    };
  }

  const { raw, resolvedRefs } = entry;
  let verdict: FindingVerdict = raw.verdict;
  let confidence = raw.confidence;
  let rationale = raw.rationale.trim();
  const suggestedFix = raw.suggestedFix?.trim() || null;

  const isSubjective =
    req.category === 'subjective_direction' || req.modality === 'subjective';
  const isProhibited =
    req.category === 'prohibited' ||
    req.operator === 'absent' ||
    req.operator === 'excludes';

  // 1. Subjective requirement always stays uncertain
  if (isSubjective && verdict !== 'not_applicable') {
    if (verdict !== 'uncertain') {
      verdict = 'uncertain';
      confidence = 'low';
      rationale = `${rationale} Subjective creative quality requires human reviewer sign-off.`;
    }
    uncertaintyReasons.push('Subjective creative direction requires human judgment');
  }

  // 2. Prohibited visual/OCR checks cannot be declared "satisfied" merely because none was detected
  if (
    isProhibited &&
    verdict === 'satisfied' &&
    (raw.notDetectedOnly ||
      req.modality === 'visual' ||
      req.modality === 'ocr' ||
      (run.coverageLimitations ?? []).length > 0 ||
      run.stepStates.videoUnderstanding === 'failed')
  ) {
    verdict = 'uncertain';
    confidence = 'low';
    uncertaintyReasons.push('Not detected across sampled frames does not prove definite absence');
    rationale = `${rationale} Treated as uncertain because absence cannot be guaranteed between sampled video frames.`;
  }

  // 3. Satisfied requires supporting stored evidence IDs
  if (verdict === 'satisfied' && resolvedRefs.length === 0) {
    verdict = 'uncertain';
    confidence = 'low';
    uncertaintyReasons.push('No supporting evidence IDs cited by assessment');
    rationale = `${rationale} Flagged uncertain because no stored evidence reference was cited.`;
  }

  // 4. not_applicable requires explicit rationale explaining why it does not apply
  if (verdict === 'not_applicable' && rationale.length < 12) {
    verdict = 'uncertain';
    confidence = 'low';
    uncertaintyReasons.push('Not-applicable verdict lacked sufficient rationale');
  }

  // 5. Partial branch outage / incomplete evidence warnings touching this modality
  const branchFailed = isBranchFailedForModality(req, run);
  if (branchFailed && verdict !== 'not_applicable') {
    if (verdict !== 'failed' || resolvedRefs.length === 0) {
      verdict = 'uncertain';
      confidence = 'low';
      uncertaintyReasons.push(
        `Required ${req.modality} analysis step did not complete successfully`
      );
    }
  }

  if (
    (run.incompleteEvidenceWarnings ?? []).length > 0 &&
    verdict !== 'satisfied' &&
    verdict !== 'not_applicable'
  ) {
    uncertaintyReasons.push('Model timing salvage warning present on this run');
  }

  // 6. Spoken speech conflicts (unresolved Gemini Audio vs Whisper) touching cited evidence or spoken claims
  const unresolvedConflicts = conflicts.filter((c) => c.status === 'unresolved');
  if (unresolvedConflicts.length > 0) {
    const citedIds = new Set(resolvedRefs.map((r) => r.evidenceId));
    const overlappingConflict = unresolvedConflicts.find(
      (c) =>
        citedIds.has(c.geminiEvidenceId) ||
        c.whisperEvidenceIds.some((wId) => citedIds.has(wId)) ||
        req.modality === 'audio' ||
        req.category === 'spoken_claim'
    );
    if (overlappingConflict && verdict !== 'not_applicable') {
      verdict = 'uncertain';
      confidence = 'low';
      conflictNotice = `Unresolved spoken speech conflict between Gemini Audio ("${overlappingConflict.geminiText}") and Whisper ("${overlappingConflict.whisperText}").`;
      uncertaintyReasons.push('Unresolved speech transcription conflict');
    }
  }

  // 7. Required cue merely not detected under uncertain coverage / warnings -> uncertain rather than false fail
  if (
    !isProhibited &&
    verdict === 'failed' &&
    raw.notDetectedOnly &&
    resolvedRefs.length === 0 &&
    ((run.coverageLimitations ?? []).length > 0 || run.uncertainChecksFlagged) &&
    run.audioOutcome !== 'silent_audio' &&
    run.audioOutcome !== 'no_audio'
  ) {
    verdict = 'uncertain';
    confidence = 'low';
    uncertaintyReasons.push('Cue not detected under partial coverage limitations');
  }

  return {
    requirementId: req._id,
    requirementOrderIndex: req.orderIndex,
    requirementLabel: req.label,
    requirementRule: req.rule,
    requirementCategory: req.category,
    requirementModality: req.modality,
    requirementPriority: req.priority,
    requirementVerificationMode: req.verificationMode,
    evaluationMode: 'semantic',
    verdict,
    confidence,
    rationale,
    suggestedFix,
    suggestedInsertMs: null,
    evidenceRefs: resolvedRefs,
    occurrenceCount: resolvedRefs.length,
    uncertaintyReasons: Array.from(new Set(uncertaintyReasons)),
    conflictNotice,
    modelId,
    promptVersion,
  };
}

export function computeFindingsSummary(
  findings: Array<
    Pick<
      FindingDto,
      'effectiveVerdict' | 'requirementPriority' | 'override'
    >
  >,
  run: Pick<
    AnalysisRunDoc,
    'uncertainChecksFlagged' | 'incompleteEvidenceWarnings' | 'state'
  >,
  unresolvedSpeechConflicts: number
): FindingsSummary {
  let satisfiedCount = 0;
  let failedCount = 0;
  let uncertainCount = 0;
  let notApplicableCount = 0;
  let mandatoryFailedCount = 0;
  let mandatoryUncertainCount = 0;
  let overriddenCount = 0;

  for (const f of findings) {
    if (f.override) overriddenCount += 1;

    switch (f.effectiveVerdict) {
      case 'satisfied':
        satisfiedCount += 1;
        break;
      case 'failed':
        failedCount += 1;
        if (f.requirementPriority === 'mandatory') mandatoryFailedCount += 1;
        break;
      case 'uncertain':
        uncertainCount += 1;
        if (f.requirementPriority === 'mandatory') mandatoryUncertainCount += 1;
        break;
      case 'not_applicable':
        notApplicableCount += 1;
        break;
    }
  }

  const totalRequirements = findings.length;
  const applicableCount = totalRequirements - notApplicableCount;
  const scorePercentage =
    applicableCount === 0 ? null : Math.round((satisfiedCount / applicableCount) * 100);
  const mandatoryUnresolvedCount = mandatoryFailedCount + mandatoryUncertainCount;
  const hasIncompleteEvidence =
    Boolean(run.uncertainChecksFlagged) ||
    (run.incompleteEvidenceWarnings ?? []).length > 0 ||
    run.state === 'partial';

  return {
    totalRequirements,
    applicableCount,
    satisfiedCount,
    failedCount,
    uncertainCount,
    notApplicableCount,
    mandatoryUnresolvedCount,
    mandatoryFailedCount,
    mandatoryUncertainCount,
    overriddenCount,
    scorePercentage,
    hasIncompleteEvidence,
    unresolvedSpeechConflicts,
    allMandatorySatisfied: mandatoryUnresolvedCount === 0,
    requiresHumanReview:
      mandatoryUnresolvedCount > 0 ||
      uncertainCount > 0 ||
      unresolvedSpeechConflicts > 0 ||
      hasIncompleteEvidence,
  };
}
