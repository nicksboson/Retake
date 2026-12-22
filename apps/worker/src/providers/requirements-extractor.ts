import type { BriefParagraph, RawProviderExtraction } from '@retake/contracts';

export interface ExtractRequirementsProviderInput {
  campaignTitle: string;
  brandName: string | null;
  briefText: string;
  paragraphs: BriefParagraph[];
  chunkSizeChars?: number;
  signal?: AbortSignal;
}

export interface ExtractRequirementsProviderResult {
  extraction: RawProviderExtraction;
  modelId: string;
  promptVersion: string;
}

export interface RequirementsExtractorProvider {
  readonly modelId: string;
  readonly promptVersion: string;
  extractRequirements(
    input: ExtractRequirementsProviderInput
  ): Promise<ExtractRequirementsProviderResult>;
}
