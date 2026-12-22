import Groq from 'groq-sdk';
import {
  GroqRequirementsExtractor,
  ProviderCallError,
} from '@retake/worker/providers/groq-requirements-extractor';
import { computeBackoffWithJitterMs } from '@retake/worker/worker';

jest.mock('groq-sdk');

const MockGroq = Groq as jest.MockedClass<typeof Groq>;

describe('GroqRequirementsExtractor & backoff', () => {
  beforeEach(() => {
    MockGroq.mockReset();
  });

  it('fails fast with non-retryable PROVIDER_NOT_CONFIGURED when GROQ_API_KEY is missing', async () => {
    const extractor = new GroqRequirementsExtractor({ apiKey: '' });
    await expect(
      extractor.extractRequirements({
        campaignTitle: 'Test',
        brandName: null,
        briefText: 'Say SAVE20 aloud.',
        paragraphs: [],
      })
    ).rejects.toMatchObject({
      code: 'PROVIDER_NOT_CONFIGURED',
      retryable: false,
    });
  });

  it('parses valid strict JSON schema output from Groq client', async () => {
    const createMock = jest.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: JSON.stringify({
              requirements: [
                {
                  label: 'Speak promo code',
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
              ],
              conflicts: [],
              openQuestions: [],
            }),
          },
        },
      ],
    });

    MockGroq.mockImplementation(
      () => ({ chat: { completions: { create: createMock } } }) as unknown as Groq
    );

    const extractor = new GroqRequirementsExtractor({ apiKey: 'gsk_test_valid_mock_key_12345' });
    const result = await extractor.extractRequirements({
      campaignTitle: 'Minto',
      brandName: 'Minto',
      briefText: 'Say SAVE20 aloud.',
      paragraphs: [{ id: 'p_1', text: 'Say SAVE20 aloud.', pageNumber: null }],
    });

    expect(createMock).toHaveBeenCalledTimes(1);
    expect(result.extraction.requirements).toHaveLength(1);
    expect(result.extraction.requirements[0]?.expectedValue).toBe('SAVE20');
  });

  it('rejects malformed JSON from Groq as retryable PROVIDER_INVALID_OUTPUT', async () => {
    const createMock = jest.fn().mockResolvedValue({
      choices: [{ message: { content: '{not valid json' } }],
    });
    MockGroq.mockImplementation(
      () => ({ chat: { completions: { create: createMock } } }) as unknown as Groq
    );

    const extractor = new GroqRequirementsExtractor({ apiKey: 'gsk_test_valid_mock_key_12345' });
    await expect(
      extractor.extractRequirements({
        campaignTitle: 'Minto',
        brandName: null,
        briefText: 'Say SAVE20 aloud.',
        paragraphs: [],
      })
    ).rejects.toMatchObject({
      code: 'PROVIDER_INVALID_OUTPUT',
      retryable: true,
    });
  });

  it('classifies 429 rate limits with Retry-After and computes bounded backoff', async () => {
    const rateErr = Object.assign(new Error('Rate limited'), {
      status: 429,
      headers: { 'retry-after': '5' },
    });
    const createMock = jest.fn().mockRejectedValue(rateErr);
    MockGroq.mockImplementation(
      () => ({ chat: { completions: { create: createMock } } }) as unknown as Groq
    );

    const extractor = new GroqRequirementsExtractor({ apiKey: 'gsk_test_valid_mock_key_12345' });
    try {
      await extractor.extractRequirements({
        campaignTitle: 'Minto',
        brandName: null,
        briefText: 'Say SAVE20 aloud.',
        paragraphs: [],
      });
      throw new Error('Expected rate limit error');
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderCallError);
      const pErr = err as ProviderCallError;
      expect(pErr.code).toBe('PROVIDER_RATE_LIMITED');
      expect(pErr.retryable).toBe(true);
      expect(pErr.retryAfterMs).toBe(5000);

      const delay = computeBackoffWithJitterMs(1, pErr);
      expect(delay).toBeGreaterThanOrEqual(5000);
      expect(delay).toBeLessThanOrEqual(5500);
    }
  });
});
