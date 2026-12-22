import type { RawProviderExtraction, RawProviderRequirementItem } from '@retake/contracts';
import {
  assertSafeExtractionPayload,
  chunkBriefForExtraction,
  mergeChunkRequirements,
  REQUIREMENTS_PROMPT_VERSION,
} from '@retake/domain';
import { ProviderCallError } from './groq-requirements-extractor';
import type {
  ExtractRequirementsProviderInput,
  ExtractRequirementsProviderResult,
  RequirementsExtractorProvider,
} from './requirements-extractor';

export type FixtureScenario =
  | 'default'
  | 'timeout'
  | 'malformed_json'
  | 'missing_quote'
  | 'conflict';

export class FixtureRequirementsExtractor implements RequirementsExtractorProvider {
  public readonly modelId = 'openai/gpt-oss-120b';
  public readonly promptVersion = REQUIREMENTS_PROMPT_VERSION;

  constructor(private readonly scenario: FixtureScenario = 'default') {}

  async extractRequirements(
    input: ExtractRequirementsProviderInput
  ): Promise<ExtractRequirementsProviderResult> {
    if (this.scenario === 'timeout') {
      throw new ProviderCallError({
        code: 'PROVIDER_TIMEOUT',
        statusCode: 504,
        message: 'Fixture provider timed out.',
        retryable: true,
      });
    }

    if (this.scenario === 'malformed_json') {
      throw new ProviderCallError({
        code: 'PROVIDER_INVALID_OUTPUT',
        statusCode: 422,
        message: 'Fixture provider returned malformed JSON.',
        retryable: true,
      });
    }

    const chunks = chunkBriefForExtraction({
      briefText: input.briefText,
      paragraphs: input.paragraphs,
      ...(input.chunkSizeChars ? { maxChunkChars: input.chunkSizeChars } : {}),
    });

    const collected: RawProviderRequirementItem[] = [];

    for (const chunk of chunks) {
      const sentences = chunk.text
        .split(/(?<=[.!?])\s+|\n+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);

      for (const sentence of sentences) {
        const lower = sentence.toLowerCase();

        if (/bottle/i.test(sentence) && /first three seconds/i.test(sentence)) {
          collected.push({
            label: 'Show Minto bottle early',
            rule: 'Show the Minto bottle within the first 3 seconds.',
            sourceQuote: sentence,
            sourceLocator: chunk.paragraphs[0]?.id ?? null,
            category: 'visual',
            modality: 'visual',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: 3000,
            expectedUnit: 'ms',
            operator: 'lte',
          });
        }

        const spokenCodeMatch = sentence.match(/say\s+([A-Z0-9]+)\s+aloud/i);
        if (spokenCodeMatch?.[1]) {
          collected.push({
            label: `Speak promo code ${spokenCodeMatch[1]}`,
            rule: `Say the promo code ${spokenCodeMatch[1]} aloud.`,
            sourceQuote: sentence,
            sourceLocator: null,
            category: 'spoken_claim',
            modality: 'audio',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: spokenCodeMatch[1],
            expectedUnit: 'text',
            operator: 'contains',
          });
        }

        const overlayCodeMatch = sentence.match(/display\s+([A-Z0-9]+)\s+on\s+screen/i);
        if (overlayCodeMatch?.[1]) {
          collected.push({
            label: `Display ${overlayCodeMatch[1]} on screen`,
            rule: `Display ${overlayCodeMatch[1]} on screen.`,
            sourceQuote: sentence,
            sourceLocator: null,
            category: 'on_screen_text',
            modality: 'ocr',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: overlayCodeMatch[1],
            expectedUnit: 'text',
            operator: 'contains',
          });
        }

        if (/shop today/i.test(lower)) {
          collected.push({
            label: 'Closing CTA',
            rule: "End the ad with 'Shop today'.",
            sourceQuote: sentence,
            sourceLocator: null,
            category: 'spoken_claim',
            modality: 'audio',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: 'Shop today',
            expectedUnit: 'text',
            operator: 'contains',
          });
        }

        const underDurationMatch = sentence.match(/under\s+(\d+)\s+seconds/i);
        if (underDurationMatch?.[1]) {
          const seconds = Number(underDurationMatch[1]);
          collected.push({
            label: `Duration under ${seconds}s`,
            rule: `Keep the ad strictly under ${seconds} seconds.`,
            sourceQuote: sentence,
            sourceLocator: null,
            category: 'duration',
            modality: 'metadata',
            priority: 'mandatory',
            verificationMode: 'deterministic',
            expectedValue: seconds * 1000,
            expectedUnit: 'ms',
            operator: 'lt',
          });
        }

        if (/#[a-z0-9_]+/i.test(sentence) && /caption/i.test(lower)) {
          const tagMatch = sentence.match(/(#[a-z0-9_]+)/i);
          collected.push({
            label: `Caption hashtag ${tagMatch?.[1] ?? ''}`.trim(),
            rule: `Include ${tagMatch?.[1] ?? 'required hashtag'} in the post caption.`,
            sourceQuote: sentence,
            sourceLocator: null,
            category: 'posting_metadata',
            modality: 'off_video',
            priority: 'mandatory',
            verificationMode: 'manual_off_video',
            expectedValue: tagMatch?.[1] ?? null,
            expectedUnit: 'text',
            operator: 'contains',
          });
        }

        if (/avoid|do not|never\s+mention|prohibit/i.test(lower)) {
          collected.push({
            label: 'Prohibited mention check',
            rule: sentence,
            sourceQuote: sentence,
            sourceLocator: null,
            category: 'prohibited',
            modality: 'visual',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: null,
            expectedUnit: null,
            operator: 'absent',
          });
        }
      }
    }

    if (collected.length === 0) {
      collected.push({
        label: 'Follow campaign brief instructions',
        rule: input.briefText.slice(0, 200),
        sourceQuote: input.briefText.slice(0, 120),
        sourceLocator: input.paragraphs[0]?.id ?? null,
        category: 'subjective_direction',
        modality: 'subjective',
        priority: 'recommended',
        verificationMode: 'semantic',
        expectedValue: null,
        expectedUnit: null,
        operator: 'none',
      });
    }

    if (this.scenario === 'missing_quote' && collected[0]) {
      collected[0] = {
        ...collected[0],
        sourceQuote: 'This fabricated quotation is not in the saved brief.',
      };
    }

    const extraction: RawProviderExtraction = {
      requirements: mergeChunkRequirements(collected),
      conflicts: [],
      openQuestions: [],
    };

    assertSafeExtractionPayload(extraction);

    return {
      extraction,
      modelId: this.modelId,
      promptVersion: this.promptVersion,
    };
  }
}
