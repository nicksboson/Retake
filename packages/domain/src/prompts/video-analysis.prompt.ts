import type { RequirementDto } from '@retake/contracts';
import { COMMON_MODEL_INSTRUCTION } from './requirements-extraction.prompt';

export const VIDEO_OBSERVATION_PROMPT_VERSION = 'video_obs_v1';
export const WHISPER_PROMPT_VERSION = 'whisper_v1';

export const GEMINI_VIDEO_OBSERVATION_INSTRUCTION = [
  'Inspect the supplied video with its sound.',
  'Return a concise summary, chronological visual and spoken observations, visible text verbatim, relevant scenes, repeated occurrences, and coverage limitations.',
  'Use startSec and endSec in seconds relative to the beginning of this file (0.0 for the first frame). Set both to null when an observation has no specific timestamp.',
  'Keep on-screen text (modality: "ocr"), spoken wording (modality: "audio"), and visual scenes/objects/actions (modality: "visual") as separate observations.',
  'Capture repeated occurrences separately with their distinct time ranges.',
  'Identify unclear audio, unreadable text, short flashes, small text, or fast motion in uncertainty and coverageLimitations.',
  'Never convert an expected requirement into an observation. Only report what is genuinely visible or audible in the media.',
  'Report confirmed checklist cues you could not observe in undetectedCues without a fabricated timestamp.',
].join(' ');

export function buildGeminiVideoPrompt(params: {
  campaignTitle: string;
  brandName: string | null;
  durationMs: number;
  requirements: Array<Pick<RequirementDto, 'id' | 'label' | 'rule' | 'category' | 'modality'>>;
}): { systemInstruction: string; userPrompt: string } {
  const cueLines = params.requirements
    .slice(0, 50)
    .map(
      (req, idx) =>
        `${idx + 1}. [${req.category} / ${req.modality}] ${req.label}: ${req.rule}`
    )
    .join('\n');

  const durationSec = (params.durationMs / 1000).toFixed(3);

  const userPrompt = [
    `Campaign: ${params.campaignTitle}`,
    params.brandName ? `Brand: ${params.brandName}` : null,
    `Video duration: ${durationSec} seconds`,
    '',
    'Confirmed brief requirements (use as attention cues only — never assume they occurred unless directly observed):',
    cueLines || '(No requirement cues provided.)',
    '',
    'Return valid JSON matching the requested schema.',
  ]
    .filter((line): line is string => line !== null)
    .join('\n');

  return {
    systemInstruction: `${COMMON_MODEL_INSTRUCTION}\n\n${GEMINI_VIDEO_OBSERVATION_INSTRUCTION}`,
    userPrompt,
  };
}
