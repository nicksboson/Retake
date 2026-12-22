import type { BriefParagraph, RawProviderRequirementItem } from '@retake/contracts';
import {
  AppError,
  assertSafeExtractionPayload,
  buildBriefConflicts,
  chunkBriefForExtraction,
  mergeChunkRequirements,
  normalizeBoundaryItem,
  verifySourceQuoteAgainstBrief,
} from '@retake/domain';
import { FixtureRequirementsExtractor } from '@retake/worker/providers/fixture-requirements-extractor';

describe('Stage 2 requirements processing policies', () => {
  it('splits a single compound sentence with three rules into three atomic requirements with strict lt for under 45s', async () => {
    const extractor = new FixtureRequirementsExtractor('default');
    const compoundSentence =
      'Show the Minto bottle in the first three seconds, say SAVE20 aloud, and keep the ad under 45 seconds.';

    const result = await extractor.extractRequirements({
      campaignTitle: 'Minto Compound',
      brandName: 'Minto',
      briefText: compoundSentence,
      paragraphs: [{ id: 'p_1', text: compoundSentence, pageNumber: 1 }],
    });

    expect(result.extraction.requirements).toHaveLength(3);
    expect(result.extraction.requirements.map((r) => r.category)).toEqual([
      'visual',
      'spoken_claim',
      'duration',
    ]);

    const durationRule = result.extraction.requirements[2]!;
    expect(durationRule.operator).toBe('lt');
    expect(durationRule.expectedValue).toBe(45000);
    expect(durationRule.expectedUnit).toBe('ms');
  });

  it('corrects under-X boundary operators from lte to strict lt and normalizes seconds to ms', () => {
    const normalized = normalizeBoundaryItem({
      label: 'Ad length',
      rule: 'Keep the ad under 45 seconds.',
      sourceQuote: 'Keep the ad under 45 seconds.',
      sourceLocator: 'p_1',
      category: 'duration',
      modality: 'metadata',
      priority: 'mandatory',
      verificationMode: 'deterministic',
      expectedValue: 45,
      expectedUnit: 'seconds',
      operator: 'lte',
    });

    expect(normalized.operator).toBe('lt');
    expect(normalized.expectedValue).toBe(45000);
    expect(normalized.expectedUnit).toBe('ms');
  });

  it('validates source quotations against saved brief text and flags missing or ungrounded quotes', () => {
    const paragraphs: BriefParagraph[] = [
      { id: 'p_1_1', text: 'Show the Minto bottle in the first three seconds.', pageNumber: 1 },
      { id: 'p_2_1', text: 'End with “Shop today”.', pageNumber: 2 },
    ];
    const briefText = paragraphs.map((p) => p.text).join('\n\n');

    const verified = verifySourceQuoteAgainstBrief({
      sourceQuote: 'End with "Shop today".',
      sourceLocator: null,
      briefText,
      paragraphs,
    });
    expect(verified.quoteVerified).toBe(true);
    expect(verified.verificationWarning).toBeNull();
    expect(verified.matchedParagraphIds).toEqual(['p_2_1']);
    expect(verified.resolvedLocator).toBe('p.2 · p_2_1');

    const missing = verifySourceQuoteAgainstBrief({
      sourceQuote: null,
      sourceLocator: 'p_1_1',
      briefText,
      paragraphs,
    });
    expect(missing.quoteVerified).toBe(false);
    expect(missing.verificationWarning).toBe('MISSING_QUOTE');

    const hallucinated = verifySourceQuoteAgainstBrief({
      sourceQuote: 'Offer free shipping worldwide.',
      sourceLocator: 'p_1_1',
      briefText,
      paragraphs,
    });
    expect(hallucinated.quoteVerified).toBe(false);
    expect(hallucinated.verificationWarning).toBe('QUOTE_NOT_FOUND');
  });

  it('chunks long briefs with paragraph overlap and merges duplicates without dropping exceptions', () => {
    const paragraphs: BriefParagraph[] = Array.from({ length: 6 }, (_, i) => ({
      id: `p_${i + 1}`,
      text: `Section ${i + 1}: ${'Detail sentence for campaign rules. '.repeat(8)}`,
      pageNumber: Math.floor(i / 2) + 1,
    }));
    const briefText = paragraphs.map((p) => p.text).join('\n\n');

    const chunks = chunkBriefForExtraction({
      briefText,
      paragraphs,
      maxChunkChars: 700,
    });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[1]?.paragraphs[0]?.id).toBe(
      chunks[0]?.paragraphs[chunks[0].paragraphs.length - 1]?.id
    );

    const dupBase: RawProviderRequirementItem = {
      label: 'Mention product',
      rule: 'Mention Minto once during the video.',
      sourceQuote: 'Mention Minto once during the video.',
      sourceLocator: 'p_1',
      category: 'spoken_claim',
      modality: 'audio',
      priority: 'mandatory',
      verificationMode: 'semantic',
      expectedValue: 1,
      expectedUnit: 'count',
      operator: 'gte',
    };
    const exceptionRule: RawProviderRequirementItem = {
      ...dupBase,
      rule: 'Mention Minto once during the video except in paid whitelisting cutdowns.',
      sourceQuote: 'Mention Minto once during the video except in paid whitelisting cutdowns.',
    };

    const merged = mergeChunkRequirements([dupBase, { ...dupBase }, exceptionRule]);
    expect(merged).toHaveLength(2);
  });

  it('surfaces conflicting discount codes without dropping either rule', () => {
    const reqs: RawProviderRequirementItem[] = [
      {
        label: 'Spoken promo',
        rule: 'Say SAVE20 aloud.',
        sourceQuote: 'Say SAVE20 aloud.',
        sourceLocator: 'p_1',
        category: 'spoken_claim',
        modality: 'audio',
        priority: 'mandatory',
        verificationMode: 'semantic',
        expectedValue: 'SAVE20',
        expectedUnit: 'text',
        operator: 'contains',
      },
      {
        label: 'Overlay promo',
        rule: 'Display SAVE15 on screen.',
        sourceQuote: 'Display SAVE15 on screen.',
        sourceLocator: 'p_3',
        category: 'on_screen_text',
        modality: 'ocr',
        priority: 'mandatory',
        verificationMode: 'semantic',
        expectedValue: 'SAVE15',
        expectedUnit: 'text',
        operator: 'contains',
      },
    ];

    const conflicts = buildBriefConflicts({ requirements: reqs, modelConflicts: [] });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]?.status).toBe('unresolved');
    expect(conflicts[0]?.summary).toContain('SAVE20 vs SAVE15');
  });

  it('rejects HTML or script payloads inside model extraction output', () => {
    expect(() =>
      assertSafeExtractionPayload({
        requirements: [
          {
            label: '<script>alert(1)</script>',
            rule: 'Safe rule',
            sourceQuote: null,
            sourceLocator: null,
            category: 'visual',
            modality: 'visual',
            priority: 'mandatory',
            verificationMode: 'semantic',
            expectedValue: null,
            expectedUnit: null,
            operator: 'present',
          },
        ],
        conflicts: [],
        openQuestions: [],
      })
    ).toThrow(AppError);
  });
});
