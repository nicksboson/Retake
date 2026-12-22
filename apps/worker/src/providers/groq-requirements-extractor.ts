import {
  RawProviderExtractionSchema,
  REQUIREMENTS_EXTRACTION_JSON_SCHEMA,
  type RawProviderConflict,
  type RawProviderExtraction,
  type RawProviderRequirementItem,
} from '@retake/contracts';
import {
  assertSafeExtractionPayload,
  buildRequirementsExtractionMessages,
  chunkBriefForExtraction,
  mergeChunkRequirements,
  REQUIREMENTS_PROMPT_VERSION,
} from '@retake/domain';
import Groq from 'groq-sdk';
import type {
  ExtractRequirementsProviderInput,
  ExtractRequirementsProviderResult,
  RequirementsExtractorProvider,
} from './requirements-extractor';
import {
  classifyProviderError,
  isConfiguredApiKey,
  ProviderCallError,
} from './provider-errors';

export { ProviderCallError };

function classifyGroqError(err: unknown): ProviderCallError {
  return classifyProviderError(err, {
    providerName: 'Groq',
    envVarName: 'GROQ_API_KEY',
    taskLabel: 'Requirements extraction',
  });
}

export class GroqRequirementsExtractor implements RequirementsExtractorProvider {
  public readonly modelId: string;
  public readonly promptVersion = REQUIREMENTS_PROMPT_VERSION;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRequirements: number;

  constructor(options: {
    apiKey: string;
    modelId?: string;
    timeoutMs?: number;
    maxRequirements?: number;
  }) {
    this.apiKey = options.apiKey;
    this.modelId = options.modelId ?? 'openai/gpt-oss-120b';
    this.timeoutMs = options.timeoutMs ?? 45_000;
    this.maxRequirements = options.maxRequirements ?? 200;
  }

  async extractRequirements(
    input: ExtractRequirementsProviderInput
  ): Promise<ExtractRequirementsProviderResult> {
    if (!isConfiguredApiKey(this.apiKey, 'your_groq_api_key_here')) {
      throw new ProviderCallError({
        code: 'PROVIDER_NOT_CONFIGURED',
        statusCode: 503,
        message: 'GROQ_API_KEY is not configured. Add a valid key or enter requirements manually.',
        retryable: false,
      });
    }

    const client = new Groq({
      apiKey: this.apiKey,
      timeout: this.timeoutMs,
      maxRetries: 0, // BullMQ handles bounded retries with backoff & Retry-After
    });

    const chunks = chunkBriefForExtraction({
      briefText: input.briefText,
      paragraphs: input.paragraphs,
      ...(input.chunkSizeChars ? { maxChunkChars: input.chunkSizeChars } : {}),
    });

    const allRequirements: RawProviderRequirementItem[] = [];
    const allConflicts: RawProviderConflict[] = [];
    const allOpenQuestions: string[] = [];
    const priorLabels: string[] = [];

    for (const chunk of chunks) {
      const messages = buildRequirementsExtractionMessages({
        campaignTitle: input.campaignTitle,
        brandName: input.brandName,
        chunk,
        ...(priorLabels.length > 0
          ? { priorContextSummary: priorLabels.slice(-15).join('; ') }
          : {}),
      });

      let rawContent: string | null = null;
      try {
        const completion = await client.chat.completions.create(
          {
            model: this.modelId,
            messages,
            temperature: 0,
            max_completion_tokens: 4096,
            include_reasoning: false,
            reasoning_effort: 'low',
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: 'requirements_extraction_v1',
                strict: true,
                schema: REQUIREMENTS_EXTRACTION_JSON_SCHEMA as unknown as Record<string, unknown>,
              },
            },
          },
          {
            timeout: this.timeoutMs,
            ...(input.signal ? { signal: input.signal } : {}),
          }
        );

        rawContent = completion.choices[0]?.message?.content ?? null;
      } catch (err) {
        throw classifyGroqError(err);
      }

      if (!rawContent) {
        throw new ProviderCallError({
          code: 'PROVIDER_INVALID_OUTPUT',
          statusCode: 422,
          message: 'Model returned an empty response during requirements extraction.',
          retryable: true,
        });
      }

      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawContent);
      } catch (err) {
        throw new ProviderCallError({
          code: 'PROVIDER_INVALID_OUTPUT',
          statusCode: 422,
          message: 'Model returned malformed JSON during requirements extraction.',
          retryable: true,
          cause: err,
        });
      }

      const validated = RawProviderExtractionSchema.safeParse(parsedJson);
      if (!validated.success) {
        throw new ProviderCallError({
          code: 'PROVIDER_INVALID_OUTPUT',
          statusCode: 422,
          message: 'Model output did not conform to the strict requirements schema.',
          retryable: true,
        });
      }

      assertSafeExtractionPayload(validated.data);

      allRequirements.push(...validated.data.requirements);
      allConflicts.push(...validated.data.conflicts);
      for (const q of validated.data.openQuestions) {
        if (!allOpenQuestions.includes(q)) {
          allOpenQuestions.push(q);
        }
      }
      for (const item of validated.data.requirements) {
        priorLabels.push(`${item.label}: ${item.rule}`);
      }
    }

    const mergedRequirements = mergeChunkRequirements(allRequirements).slice(
      0,
      this.maxRequirements
    );

    const extraction: RawProviderExtraction = {
      requirements: mergedRequirements,
      conflicts: allConflicts,
      openQuestions: allOpenQuestions,
    };

    return {
      extraction,
      modelId: this.modelId,
      promptVersion: this.promptVersion,
    };
  }
}
