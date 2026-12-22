const { chromium, expect } = require('@playwright/test');
async function check() {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
  const p = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  p.setDefaultTimeout(7500);
  const button = (name) => p.getByRole('button', { name, exact: true });
  p.on('pageerror', (e) => console.error(e.message));
  p.on('response', (r) => {
    if (r.status() >= 400) console.error(r.status(), new URL(r.url()).pathname.slice(0, 70));
  });
  const prompts = [];
  p.on('dialog', d => { prompts.push(d.message()); return d.accept(); });
  try {
    const [campaign, suffix] = process.argv[2].split('/runs/');
    const id = suffix.split('/')[0];
    await p.route('**/api/v1/campaigns/*/runs', async route => {
      const response = await route.fetch();
      const data = await response.json();
      const run = data.items.find(item => item.id === id);
      await route.fulfill({response,json:{...data,items:[{...run,state:'processing'}]}});
    }, {times:1});
    await p.route('**/api/v1/runs/*/findings', async route => {
      const response = await route.fetch();
      const json = await response.json();
      json.run.stepStates.assessment = 'running';
      await route.fulfill({response,json});
    }, {times:1});
    await p.goto(campaign+'/video');
    await expect(p.getByRole('heading',{name:'Analyzing video'})).toBeVisible();
    await expect(p.getByRole('heading',{name:'Matching video to requirements'})).toBeVisible();
    await expect(p.getByRole('tab',{name:/Assessment/})).toHaveAttribute('aria-selected','true');
    await expect(p.locator('body')).not.toContainText(/gemini|whisper|groq|gpt-oss|ffprobe/i);
    await p.waitForFunction(
      () => globalThis.document.querySelector('video')?.readyState >= 1,
      null,
      { timeout: 12000 },
    );
    await p.getByRole('tab', { name: 'Assessment' }).click();
    await expect(p.getByRole('dialog', { name: 'Assessment' }).getByText('Brief match',{exact:true})).toBeVisible();
    await p.getByRole('dialog', { name: 'Assessment' }).getByRole('button', { name: 'Close' }).click();
    const more=p.getByRole('button',{name:'More review views'});
    await expect(button('Overview')).toHaveCount(0);
    await more.click();
    await button('Overview').click();
    await expect(p.getByText('Video overview',{exact:true})).toBeVisible();
    await p.getByRole('tab', { name: 'Assessment' }).click();
    await expect(p.getByRole('dialog', { name: 'Assessment' }).getByText('Brief match',{exact:true})).toBeVisible();
    await p.getByRole('dialog', { name: 'Assessment' }).getByRole('button', { name: 'Close' }).click();
    await p.keyboard.press('n');
    await expect(p.getByLabel(/Start \(ms\)/)).toHaveValue('0');
    await p.getByRole('textbox', { name: 'Note', exact: true }).fill('Hold the product in focus');
    await button('Range').click();
    await p.getByLabel('End (ms)').fill('1400');
    await button('Save note').click();
    const row = p.locator('article').filter({ hasText: 'Hold the product in focus' });
    await expect(row).toHaveCount(1);
    await p.getByRole('button', { name: /Jump to note 00:00.000 Hold/ }).click();
    await p.route('**/api/v1/notes/*', (route) => route.abort(), { times: 1 });
    await row.getByLabel('Creator-facing').click();
    await expect(p.getByText(/Could not reach the server/)).toBeVisible();
    await expect(row.getByLabel('Creator-facing')).not.toBeChecked();
    await row.getByLabel('Creator-facing').click();
    await row.getByLabel('Include in draft').click();
    await expect(row.getByLabel('Include in draft')).toBeChecked();
    await expect(row.getByLabel('Include in draft')).toBeEnabled();
    await p.reload();
    await p.getByRole('button', { name: /Review notes/ }).click();
    await expect(row.getByLabel('Include in draft')).toBeChecked();
    const ai = p.locator('article').filter({ hasText: 'Suggested edit' }).first();
    await ai.getByText('Edit', { exact: true }).click();
    await p.getByRole('textbox', { name: 'Note', exact: true }).fill('Shorten this cut');
    await button('Save note').click();
    await expect(ai.getByText('Original suggestion')).toBeVisible();
    await ai.getByLabel('Creator-facing').click();
    await expect(ai.getByLabel('Include in draft')).toBeDisabled();
    await p.getByRole('tab', { name: /Assessment/ }).click();
    const finding = p
      .locator('article')
      .filter({ hasText: /Under 5000 ms/i })
      .filter({ hasText: 'Override verdict' })
      .first();
    await finding.getByText('Override verdict').click();
    await p.locator('select[id^="override-verdict"]').selectOption('failed');
    await p.getByLabel('Override reason').fill('Confirmed the duration against the brief');
    await button('Save override').click();
    await p.getByRole('dialog', { name: 'Assessment' }).getByRole('button', { name: 'Close' }).click();
    await ai.getByLabel('Include in draft').click();
    await expect(ai.getByLabel('Include in draft')).toBeChecked();
    await expect(ai.getByLabel('Include in draft')).toBeEnabled();
    await row.getByText('Resolve', { exact: true }).click();
    await row.getByText('Reopen').click();
    await row.getByText('Edit', { exact: true }).click();
    await button('Whole video').click();
    await button('Save note').click();
    await expect(row.getByText('Whole video')).toBeVisible();
    await p.setViewportSize({ width: 360, height: 790 });
    await row.getByLabel('Include in draft').click();
    await expect(row.getByLabel('Include in draft')).toBeChecked();
    await expect(row.getByLabel('Include in draft')).toBeEnabled();
    await button('Email from notes').click();
    const modal = p.getByRole('dialog', { name: 'Review summary and email' });
    await modal.getByRole('button', { name: /Generate draft/ }).click();
    await expect(modal.getByRole('textbox', { name: 'Body', exact: true })).toHaveValue(
      /Hold the product/,
    );
    await expect(modal.getByRole('textbox', { name: 'Body', exact: true })).toHaveValue(
      /Shorten this cut/,
    );
    expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    const bodyEditor = modal.getByRole('textbox', { name: 'Body', exact: true });
    await bodyEditor.fill('Temporary manual edit');
    await modal.getByText(/Draft settings/).click();
    await modal.getByRole('button', { name: /Regenerate/ }).click();
    await expect(bodyEditor).toHaveValue(/Hold the product/);
    expect(prompts).not.toContainEqual(expect.stringMatching(/Replace this preview/i));
    await modal.getByLabel('To', { exact: true }).fill('creator@example.test');
    await modal.getByLabel('Subject', { exact: true }).fill('Edits for review');
    await button('Save edits').click();
    await expect(button('Review simulation')).toBeEnabled();
    await p.reload();
    await button('Email from notes').click();
    await expect(modal.getByLabel('Subject', { exact: true })).toHaveValue('Edits for review');
    await button('Review simulation').click();
    await button('Confirm simulation').click();
    await expect(modal.getByText('Saved to local mail sink. No email sent.')).toBeVisible();
    await button('Close').click();
    await p.getByRole('button', { name: /Review notes/ }).click();
    await p.getByRole('tab', { name: /Assessment/ }).click();
    await button('Passed').click();
    await p.getByLabel(/Select all shown/).check();
    await expect(button('Draft email (0)')).toBeDisabled();
    await button('All').click();
    await p.getByLabel(/Select all requirements/).check();
    await button('Draft email (1)').click();
    const mixedBody=modal.getByRole('textbox',{name:'Body',exact:true});
    await expect(mixedBody).toHaveValue(/Requested change:/);
    await button('Preview formatted email').click();
    await expect(modal.getByLabel('Formatted email').locator('strong').filter({hasText:'Requested change:'})).toBeVisible();
    await button('Edit body').click();
    await expect(mixedBody).not.toHaveValue(/Show the Minto bottle|Creator speaks SAVE20/);
    await button('Close').click();
    await button('Clear selection').click();
    await button('Needs attention').click();
    const all = p.getByLabel(/Select all needing attention/);
    await all.check();
    const item = p.getByLabel(/Include in email:/).first();
    await expect(item).toBeChecked();
    await item.uncheck();
    await expect(button('Draft email (0)')).toBeDisabled();
    await all.check();
    await button('Draft email (1)').click();
    const text = modal.getByRole('textbox', { name: 'Body', exact: true });
    await expect(text).toBeEditable();
    await expect(text).toHaveValue(/Thank you for sharing your video[\s\S]+1\. \[.*\][\s\S]+Kind regards,\nCampaign Review Team/);
    await expect(modal.getByLabel('Subject', {exact:true})).toHaveValue(/^Video revisions requested/);
    await expect(text).not.toHaveValue(/Hold the product|Shorten this cut/);
    expect(prompts).not.toContainEqual(expect.stringMatching(/Replace this preview/i));
    await text.fill('My editable feedback');
    await p.evaluate(() =>
      Object.defineProperty(globalThis.navigator, 'clipboard', {
        value: {
          writeText: async (value) => {
            globalThis.copied = value;
          },
        },
      }),
    );
    await button('Copy email').click();
    await expect.poll(() => p.evaluate(() => globalThis.copied)).toContain('My editable feedback');
    await p.evaluate(() => {
      globalThis.open = (url) => {
        globalThis.openedUrl = url;
      };
    });
    await button('Open in Gmail').click();
    const compose = new URL(await p.evaluate(() => globalThis.openedUrl));
    expect(compose.origin).toBe('https://mail.google.com');
    expect(compose.searchParams.get('body')).toBe('My editable feedback');
    expect(compose.searchParams.get('to')).toBe('creator@example.test');
    expect(compose.searchParams.get('su')).toBe(
      await modal.getByLabel('Subject', { exact: true }).inputValue(),
    );
    await button('Save edits').click();
    await expect(button('Review simulation')).toBeEnabled();
    await button('Close').click();
    await p.reload();
    await button('Email from notes').click();
    await expect(text).toHaveValue('My editable feedback');
    await button('Review simulation').click();
    await button('Confirm simulation').click();
    await expect(modal.getByText('Saved to local mail sink. No email sent.')).toBeVisible();
    await button('Close').click();
    await p.getByRole('button', { name: /Review notes/ }).click();
    await ai.getByText('Dismiss', { exact: true }).click();
    await expect(ai).toHaveCount(0);
    await expect(row.getByText('Delete', { exact: true })).toBeEnabled();
    await row.getByText('Delete', { exact: true }).click();
    await expect(row).toHaveCount(0);
    await p.goto(new URL('/', process.argv[2]).href);
    const remove = button('Delete campaign Disposable campaign');
    await remove.click();
    await button('Cancel').click();
    await expect(remove).toBeVisible();
    await remove.click();
    await button('Delete campaign').click();
    await expect(remove).toHaveCount(0);
    await p.reload();
    await expect(button('Delete campaign Minto Stage 6')).toBeVisible();
    await expect(remove).toHaveCount(0);
    await p.getByRole('link', { name: /Minto Stage 6/ }).click();
    await button('Delete campaign Minto Stage 6').click();
    await button('Cancel').click();
    await p.goto(new URL('/campaigns/new', process.argv[2]).href);
    const { PDFDocument } = require('pdf-lib');
    const pdf = await PDFDocument.create();
    pdf
      .addPage()
      .drawText(
        'Show the Minto bottle in the first three seconds. Say SAVE20 aloud. Keep the ad under 45 seconds.',
        { size: 10 },
      );
    await p
      .locator('input[type=file]')
      .setInputFiles({
        name: 'Minto_Sample.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from(await pdf.save()),
      });
    await expect(p.getByRole('status').filter({ hasText: 'Understanding PDF' })).toBeVisible();
    await expect(p.getByRole('status').filter({ hasText: 'Extracting key points' })).toBeVisible();
    await expect(
      p.getByRole('status').filter({ hasText: 'Formatting requirements' }),
    ).toBeVisible();
    await expect(p.getByRole('heading', { name: 'Show Minto bottle early' })).toBeVisible({
      timeout: 15000,
    });
    await expect(p.getByText('within the first 3 seconds', { exact: true })).toBeVisible();
    await expect(p.getByText('Speak promo code SAVE20', { exact: true })).toBeVisible();
    await expect(p.getByText('Original saved brief', { exact: true })).not.toBeVisible();
    expect(
      await p.evaluate(
        () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
      ),
    ).toBeTruthy();
    await p.setViewportSize({ width: 1280, height: 850 });
    await button('Add requirement').click();
    await p.getByLabel('Requirement name').fill('Closing shot');
    await p.getByLabel('Description', { exact: true }).fill('Hold the product for 2 seconds.');
    await button('Apply row').click();
    await expect(p.getByText('for 2 seconds', { exact: true })).toBeVisible();
    await button('Edit Closing shot').click();
    await p.getByLabel('Requirement name').fill('Final product shot');
    await button('Apply row').click();
    await button('Delete Speak promo code SAVE20').click();
    await button('Save changes').click();
    await expect(button('Save changes')).toBeDisabled();
    await expect(p.getByText(/Revision 2/)).toBeVisible();
    await p.reload();
    await expect(p.getByRole('heading', { name: 'Final product shot' })).toBeVisible();
    await expect(p.getByText('Speak promo code SAVE20', { exact: true })).toHaveCount(0);
    await button('Confirm requirements & continue').click();
    await expect(p.getByRole('heading',{name:'Upload video'})).toBeVisible();
  } catch (e) {
    console.error((await p.locator('body').innerText()).slice(0, 800));
    throw e;
  } finally {
    await browser.close();
  }
}
check().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
