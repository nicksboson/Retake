import type { AnalysisRunDoc } from '../models/analysis-run.model';
import type { RequirementDoc } from '../models/requirement.model';
import type { SpeechConflictDoc } from '../models/speech-conflict.model';

export const ASSESSMENT_PROMPT_VERSION = 'req_assess_v1';

export interface PromptEvidenceItem {
  evidenceId: string;
  source: 'gemini_visual' | 'gemini_audio' | 'gemini_ocr' | 'ffprobe' | 'whisper';
  startMs: number | null;
  endMs: number | null;
  content: string;
  verbatimText: string | null;
  uncertainty: string | null;
}

export interface ChatPromptMessage {
  role: 'system' | 'user';
  content: string;
}

function formatRunCoverageContext(
  run: AnalysisRunDoc,
  conflicts: SpeechConflictDoc[]
): string {
  return JSON.stringify(
    {
      audioOutcome: run.audioOutcome,
      audioLanguage: run.audioLanguage,
      videoUnderstandingState: run.stepStates.videoUnderstanding,
      audioTranscriptionState: run.stepStates.audioTranscription,
      uncertainChecksFlagged: run.uncertainChecksFlagged,
      videoSummary: run.videoSummary,
      coverageLimitations: run.coverageLimitations ?? [],
      undetectedCues: run.undetectedCues ?? [],
      incompleteEvidenceWarnings: run.incompleteEvidenceWarnings ?? [],
      speechConflicts: conflicts.map((c) => ({
        conflictId: c._id,
        status: c.status,
        resolutionChoice: c.resolutionChoice,
        resolvedText: c.resolvedText,
        geminiEvidenceId: c.geminiEvidenceId,
        geminiText: c.geminiText,
        whisperEvidenceIds: c.whisperEvidenceIds,
        whisperText: c.whisperText,
      })),
    },
    null,
    2
  );
}

function formatRequirementsList(requirements: RequirementDoc[]): string {
  return JSON.stringify(
    requirements.map((r) => ({
      requirementId: r._id,
      orderIndex: r.orderIndex,
      label: r.label,
      rule: r.rule,
      category: r.category,
      modality: r.modality,
      priority: r.priority,
      operator: r.operator,
      expectedValue: r.expectedValue,
      expectedUnit: r.expectedUnit,
      sourceQuote: r.sourceQuote,
    })),
    null,
    2
  );
}

export function buildAssessmentChunkMessages(params: {
  requirements: RequirementDoc[];
  evidenceChunk: PromptEvidenceItem[];
  chunkIndex: number;
  totalChunks: number;
}): ChatPromptMessage[] {
  const system = [
    'You are gathering evidence references for a creative-review video cut chunk.',
    'This is chunk ' +
      `${params.chunkIndex + 1} of ${params.totalChunks}.`,
    'CRITICAL: Do NOT judge a requirement as missing or failed just because this chunk lacked evidence — other chunks may contain it.',
    'For each requirement, list ONLY exact matching evidenceIds from the provided chunk and brief factual notes.',
    'Never invent evidenceIds and never invent timestamps.',
  ].join('\n');

  const user = [
    'Confirmed requirements:',
    formatRequirementsList(params.requirements),
    '',
    'Indexed evidence in this video chunk:',
    JSON.stringify(params.evidenceChunk, null, 2),
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export function buildRequirementAssessmentMessages(params: {
  campaignTitle: string;
  brandName: string | null;
  requirements: RequirementDoc[];
  evidence: PromptEvidenceItem[];
  run: AnalysisRunDoc;
  conflicts: SpeechConflictDoc[];
  chunkFindingsSummary?: string | undefined;
  correctionNote?: string | undefined;
}): ChatPromptMessage[] {
  const system = [
    'You are the compliance evaluator for Retake creative review.',
    'Evaluate each confirmed requirement strictly against the stored evidence and known run coverage.',
    'Rules you MUST follow:',
    '1. Return EXACTLY ONE assessment per requirementId in the requested list, using the exact requirementId string.',
    '2. Cite ONLY existing evidenceId strings present in the Indexed Evidence payload. Never invent, alter, or duplicate an evidenceId within one item.',
    '3. Do NOT output timestamps or numeric seconds/ms — the server resolves evidenceIds to stored timestamps.',
    '4. Use the four verdicts accurately:',
    '   - "satisfied": requires positive supporting evidenceIds.',
    '   - "failed": requires a demonstrated violation OR reliable proof that a mandatory condition was missed across complete inspection (e.g. silent_audio/no_audio or full transcript contradiction).',
    '   - "uncertain": required for subjective creative judgments, model/speech conflicts, incomplete inspection (failed branch/warnings), or unverified absence.',
    '   - "not_applicable": only when the requirement clearly does not apply to this deliverable, with an explicit rationale.',
    '5. Distinguish "not detected" from "definitely absent": for prohibited visual elements (e.g. prohibited logos), sampled frames cannot prove absence—set notDetectedOnly=true and use "uncertain" rather than "satisfied" if none were seen.',
    '6. Keep suggestedFix concise and actionable only when failed/uncertain, or null when satisfied/not_applicable.',
  ].join('\n');

  const userParts = [
    `Campaign: ${params.campaignTitle}${params.brandName ? ` (${params.brandName})` : ''}`,
    '',
    'Run Coverage & Speech Conflicts:',
    formatRunCoverageContext(params.run, params.conflicts),
    '',
    'Confirmed Requirements to Assess:',
    formatRequirementsList(params.requirements),
    '',
    'Indexed Stored Evidence:',
    JSON.stringify(params.evidence, null, 2),
  ];

  if (params.chunkFindingsSummary) {
    userParts.push('', 'Whole-Cut Pre-Collected Evidence Summary:', params.chunkFindingsSummary);
  }

  if (params.correctionNote) {
    userParts.push('', `CORRECTION REQUIRED: ${params.correctionNote}`);
  }

  return [
    { role: 'system', content: system },
    { role: 'user', content: userParts.join('\n') },
  ];
}
