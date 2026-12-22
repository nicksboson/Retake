import {mailPart} from '../mail-part';
import { renderGroups, writeEmail } from '../../apps/api/src/modules/writer';
import { compose, mailSettings, submitGmail } from '../../apps/api/src/modules/gmail';
const notes = [
  { id: 'a', body: 'Say SAVE20', startMs: 14500, endMs: null },
  { id: 'b', body: 'Hold label', startMs: 8200, endMs: null },
];
const groups = notes.map((n) => ({ ids: [n.id], instruction: n.body }));
const output = { subject: 'Changes', greeting: 'Hi', signOff: 'Thanks', groups };
it('renders only supplied IDs and stored times in order', () => {
  expect(renderGroups(output, notes)).toBe(
    '1. [00:08.200] Hold label\n\n2. [00:14.500] Say SAVE20',
  );
  for (const ids of [['foreign'], ['a', 'a'], []])
    expect(() =>
      renderGroups({ ...output, groups: [{ ids, instruction: 'Say SAVE20' }] }, notes),
    ).toThrow();
  expect(() => renderGroups({ ...output, groups: groups.slice(0, 1) }, notes)).toThrow();
  expect(() => renderGroups(output, [{ ...notes[0]!, body: 'Say SAVE10' }, notes[1]!])).toThrow();
});
it('disables external sends in tests and fails closed if live mail is incomplete', () => {
  expect(mailSettings({ MAIL_MODE: 'live' }, 'test').mode).toBe('sink');
  expect(() => mailSettings({ MAIL_MODE: 'live' }, 'development')).toThrow();
});
it('keeps unicode mail text and rejects recipient injection', async () => {
  const m = {
    subject: 'Edits',
    body: 'Hello there\n\u0928\u092e\u0938\u094d\u0924\u0947 SAVE20',
    recipient: 'one@example.test',
  };
  const mime = Buffer.from(await compose(m, 'reviewer@example.test'), 'base64url').toString();
  expect(mailPart(mime,'plain')).toBe(m.body);
  expect(mailPart(mime,'html')).toContain('SAVE20');
  await expect(
    compose({ ...m, recipient: 'one@example.test, two@example.test' }, 'reviewer@example.test'),
  ).rejects.toThrow();
});
it('never retries an ambiguous Gmail submission', async () => {
  const http = jest.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('timeout'));
  try {
    expect(await submitGmail('sample', 'fixture')).toEqual({ status: 'unknown' });
    expect(http).toHaveBeenCalledTimes(1);
  } finally {
    http.mockRestore();
  }
});

it('keeps formal revisions, clarification requests and approvals distinct', async () => {
  const config = {} as Parameters<typeof writeEmail>[0];
  const input: Parameters<typeof writeEmail>[1] = {
    writer: 'template',
    selected: [],
    tone: 'formal',
    approval: false,
    excludeDisputes: false,
    expectedRevision: 0,
  };
  const edits = await writeEmail(config, input, 'Spring Launch', 'Priya', notes);
  expect(edits.subject).toBe('Video revisions requested | Spring Launch');
  expect(edits.body).toMatch(/^Dear Priya,/);
  expect(edits.body).toContain('2. [00:14.500] Say SAVE20');
  expect(edits.body).toContain('Please share the revised video');
  const question = await writeEmail(config, input, 'Spring Launch', null, [
    {
      id: 'finding:x',
      clarification: true,
      body: 'Can you confirm the logo is visible?',
      startMs: null,
      endMs: null,
    },
  ]);
  expect(question.subject).toMatch(/^Confirmation requested/);
  expect(question.body).toContain('1. [Whole video] Can you confirm the logo is visible?');
  expect(question.body).not.toMatch(/revised video|Dear null/);
  const approval = await writeEmail(
    config,
    { ...input, approval: true },
    'Spring Launch',
    null,
    [],
  );
  expect(approval.body).toContain('confirm its approval');
  expect(approval.body).not.toMatch(/revised video/);
});

it('excludes satisfied and inapplicable findings and explains actions', async () => {
  const { findingCorrection } = await import('@retake/contracts');
  const item = (effectiveVerdict: string) =>
    findingCorrection({
      effectiveVerdict,
      requirementLabel: 'Brand visibility',
      requirementRule: 'Show the logo',
      suggestedFix: 'Extend the logo shot.',
      evidenceRefs: [],
    } as unknown as Parameters<typeof findingCorrection>[0]);
  expect(item('satisfied')).toBeNull();
  expect(item('not_applicable')).toBeNull();
  expect(item('failed')?.body).toContain('Campaign brief: Show the logo');
  expect(item('failed')?.body).toContain('Requested change: Extend the logo shot.');
  expect(item('uncertain')?.body).not.toContain('Extend the logo shot.');
});

it('escapes edited email content in the formatted version',async()=>{
  const {emailHtml}=await import('@retake/contracts');
  const html=emailHtml('1. [00:02] Logo & title\n   Requested change: <img src=x>','<script>');
  expect(html).toContain('Logo &amp; title');
  expect(html).toContain('&lt;img src=x&gt;');
  expect(html).not.toMatch(/<script|<img/);
});

it('writes a polished Groq email preserving exact codes, chronological order, and HTML card layout', async () => {
  const { emailHtml } = await import('@retake/contracts');
  const config = {
    groqModelId: 'openai/gpt-oss-120b',
    mail: { groq: 'test-only' },
  } as unknown as Parameters<typeof writeEmail>[0];
  const notes: Parameters<typeof writeEmail>[4] = [
    {
      id: 'n_late',
      startMs: null,
      endMs: null,
      body: 'Keep CTA "Shop today" and spoken code SAVE20 for 20% off with @minto',
    },
    {
      id: 'n_early',
      startMs: 5000,
      endMs: 8000,
      body: 'Bottle label out of focus, hold steady for 2 seconds',
    },
  ];
  const spy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    const payload = JSON.parse(String(options?.body));
    const userMsg = JSON.parse(payload.messages[1].content);
    expect(userMsg.brand).toBe('Minto');
    expect(userMsg.title).toBe('Spring Launch');
    expect(userMsg.creator).toBe('Priya');
    expect(userMsg.tone).toBe('friendly');
    expect(JSON.stringify(userMsg)).not.toContain('startMs');
    expect(userMsg.groups.map((g: { ids: string[] }) => g.ids[0])).toEqual(['n_early', 'n_late']);

    const reply = {
      subject: 'Minto · Spring Launch — Quick updates on your cut',
      greeting: 'Hi Priya,',
      intro:
        'Thanks for sending over your cut for Minto Spring Launch — the energy works really well. Before we move forward, could you update these two moments?',
      groups: [
        {
          ids: ['n_late'],
          headline: 'Keep the spoken SAVE20 promo and tag exact',
          briefContext: null,
          instruction:
            'In the closing CTA, keep the phrase "Shop today", mention @minto, and state promo code SAVE20 for 20% off clearly.',
          confirm: null,
        },
        {
          ids: ['n_early'],
          headline: 'Hold the bottle label steady in focus',
          briefContext: 'Product visibility keeps the opening brand reveal unmistakable.',
          instruction:
            'Hold the bottle slightly steadier for 2 seconds so the label stays sharp in frame.',
          confirm: null,
        },
      ],
      closing:
        'Whenever your updated cut is ready, send it over and let us know if anything needs clarification.',
      signOff: 'Warmly',
    };
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  });

  try {
    const draft = await writeEmail(
      config,
      {
        selected: notes.map((n) => ({ id: n.id, revision: 1 })),
        tone: 'friendly',
        approval: false,
        excludeDisputes: true,
        expectedRevision: 0,
        writer: 'groq',
      },
      'Spring Launch',
      'Priya',
      notes,
      { brandName: 'Minto' },
    );
    expect(draft.subject).toBe('Minto · Spring Launch — Quick updates on your cut');
    expect(draft.body).toContain('Thanks for sending over your cut for Minto Spring Launch');
    expect(draft.body).toContain('Warmly,\nCampaign Review Team');
    // Chronological order enforced by server: 00:05.000 before Whole video
    const earlyIdx = draft.body.indexOf('1. [00:05.000 - 00:08.000] Hold the bottle label steady in focus');
    const lateIdx = draft.body.indexOf('2. [Whole video] Keep the spoken SAVE20 promo and tag exact');
    expect(earlyIdx).toBeGreaterThan(-1);
    expect(lateIdx).toBeGreaterThan(earlyIdx);
    const html = emailHtml(draft.body, draft.subject);
    expect(html).toMatch(/<strong[^>]*>Campaign brief:<\/strong>/);
    expect(html).toMatch(/<strong[^>]*>Requested change:<\/strong>/);
    expect(html).toContain('SAVE20');
  } finally {
    spy.mockRestore();
  }
});

it('rejects Groq drafts that drop promo codes or hallucinate deadlines/approval claims', async () => {
  const config = {
    groqModelId: 'openai/gpt-oss-120b',
    mail: { groq: 'test-only' },
  } as unknown as Parameters<typeof writeEmail>[0];
  const notes: Parameters<typeof writeEmail>[4] = [
    { id: 'n_1', startMs: 1000, endMs: null, body: 'Include promo code SAVE20 in voiceover' },
  ];
  const input: Parameters<typeof writeEmail>[1] = {
    selected: [{ id: 'n_1', revision: 1 }],
    tone: 'formal',
    approval: false,
    excludeDisputes: true,
    expectedRevision: 0,
    writer: 'groq',
  };

  // Case 1: Dropped code SAVE20
  const dropSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const reply = {
      subject: 'Spring Launch — Updates',
      greeting: 'Dear Priya,',
      intro: 'Thank you for sharing your video.',
      groups: [
        {
          ids: ['n_1'],
          headline: 'Speak the discount code',
          briefContext: null,
          instruction: 'Please mention the discount code clearly in your voiceover.',
          confirm: null,
        },
      ],
      closing: 'Let us know if you have any questions.',
      signOff: 'Kind regards,',
    };
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  });
  await expect(writeEmail(config, input, 'Spring Launch', 'Priya', notes)).rejects.toThrow(
    /Assisted draft unavailable or inconsistent/,
  );
  dropSpy.mockRestore();

  // Case 2: Invented deadline/approval claim in closing
  const claimSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(async () => {
    const reply = {
      subject: 'Spring Launch — Updates',
      greeting: 'Dear Priya,',
      intro: 'Thank you for sharing your video.',
      groups: [
        {
          ids: ['n_1'],
          headline: 'Include SAVE20 in voiceover',
          briefContext: null,
          instruction: 'Please include SAVE20 clearly in the voiceover.',
          confirm: null,
        },
      ],
      closing: 'Send by tomorrow deadline so it will be approved.',
      signOff: 'Kind regards,',
    };
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  });
  await expect(writeEmail(config, input, 'Spring Launch', 'Priya', notes)).rejects.toThrow(
    /Assisted draft unavailable or inconsistent/,
  );
  claimSpy.mockRestore();
});

it('formats clarification-only Groq items with Please confirm labels', async () => {
  const config = {
    groqModelId: 'openai/gpt-oss-120b',
    mail: { groq: 'test-only' },
  } as unknown as Parameters<typeof writeEmail>[0];
  const notes: Parameters<typeof writeEmail>[4] = [
    {
      id: 'fnd_q',
      startMs: null,
      endMs: null,
      body: 'Product reveal angle\n   Please confirm: Confirm whether another take shows the wider label',
      clarification: true,
    },
  ];
  const spy = jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
    const payload = JSON.parse(String(options?.body));
    const userMsg = JSON.parse(payload.messages[1].content);
    expect(userMsg.confirmationOnly).toBe(true);
    expect(userMsg.clarificationIds).toEqual(['fnd_q']);
    const reply = {
      subject: 'Spring Launch — Quick confirmation on your cut',
      greeting: 'Hello,',
      intro: 'Thanks for sharing the video. Could you clarify one quick detail before we finalize review?',
      groups: [
        {
          ids: ['fnd_q'],
          headline: 'Wider bottle angle availability',
          briefContext: null,
          instruction: 'Check whether a wider take shows the label.',
          confirm: 'Could you confirm whether an alternate take shows the full label clearly?',
        },
      ],
      closing: 'Please reply whenever convenient so we can complete our review.',
      signOff: 'Thanks,',
    };
    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) } }] }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  });

  try {
    const draft = await writeEmail(
      config,
      {
        selected: [{ id: 'fnd_q', revision: 1 }],
        tone: 'direct',
        approval: false,
        excludeDisputes: true,
        expectedRevision: 0,
        writer: 'groq',
      },
      'Spring Launch',
      null,
      notes,
    );
    expect(draft.body).toContain('1. [Whole video] Wider bottle angle availability');
    expect(draft.body).toContain(
      '   Please confirm: Could you confirm whether an alternate take shows the full label clearly?',
    );
    expect(draft.body).not.toContain('Requested change:');
  } finally {
    spy.mockRestore();
  }
});
