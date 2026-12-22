import fs from 'node:fs/promises';
import path from 'node:path';
import {
  AppError,
  extractBriefFromUploadedFile,
  parseDocxBuffer,
  withParseTimeout,
} from '@retake/domain';
import {
  createDocxBuffer,
  createDocxWithXml,
  createEncryptedPdfBuffer,
  createGenericZipBuffer,
  createScannedEmptyPdfBuffer,
  createSearchablePdfBuffer,
} from '../fixtures/briefs/build-fixtures';

describe('brief-extraction', () => {
  it('extracts UTF-8 TXT fixture with BOM stripping and paragraph IDs', async () => {
    const fileBuf = await fs.readFile(
      path.resolve(__dirname, '../fixtures/briefs/minto-brief.txt')
    );
    const bomPrefixed = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), fileBuf]);

    const result = await extractBriefFromUploadedFile({
      originalFilename: 'minto-brief.txt',
      mimeType: 'text/plain',
      buffer: bomPrefixed,
    });

    expect(result.sourceType).toBe('txt');
    expect(result.pageCount).toBeNull();
    expect(result.originalText).toContain('Show the Minto bottle in the first three seconds.');
    expect(result.originalText).toContain('Say SAVE20 aloud.');
    expect(result.paragraphs).toHaveLength(5);
    expect(result.paragraphs[0]).toEqual({
      id: 'p_1',
      text: 'Show the Minto bottle in the first three seconds.',
      pageNumber: null,
    });
  });

  it('rejects invalid UTF-8 TXT files with BRIEF_INVALID_ENCODING', async () => {
    const badUtf8 = Buffer.from([0xff, 0xfe, 0x80, 0x81, 0x41]);
    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'bad-encoding.txt',
        mimeType: 'text/plain',
        buffer: badUtf8,
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_INVALID_ENCODING',
      statusCode: 422,
    });
  });

  it('rejects whitespace-only TXT files with BRIEF_NO_TEXT', async () => {
    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'blank.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('   \n\n\t  ', 'utf8'),
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_NO_TEXT',
      statusCode: 422,
    });
  });

  it('extracts multi-page searchable PDF preserving paragraph IDs and page numbers', async () => {
    const pdfBuf = await createSearchablePdfBuffer([
      ['Show the Minto bottle in the first three seconds.', 'Say SAVE20 aloud.'],
      ['Display SAVE20 on screen.', "End with 'Shop today'.", 'Keep the ad under 45 seconds.'],
    ]);

    const result = await extractBriefFromUploadedFile({
      originalFilename: 'minto-brief.pdf',
      mimeType: 'application/pdf',
      buffer: pdfBuf,
    });

    expect(result.sourceType).toBe('pdf');
    expect(result.pageCount).toBe(2);
    expect(result.originalText).toContain('Show the Minto bottle');
    expect(result.originalText).toContain('Keep the ad under 45 seconds.');
    expect(result.paragraphs.some((p) => p.pageNumber === 1 && p.id.startsWith('p_1_'))).toBe(true);
    expect(result.paragraphs.some((p) => p.pageNumber === 2 && p.id.startsWith('p_2_'))).toBe(true);
  });

  it('rejects scanned/image-only PDF with BRIEF_NO_TEXT', async () => {
    const emptyPdf = await createScannedEmptyPdfBuffer();

    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'scanned.pdf',
        mimeType: 'application/pdf',
        buffer: emptyPdf,
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_NO_TEXT',
      statusCode: 422,
    });
  });

  it('rejects encrypted PDF with BRIEF_PDF_ENCRYPTED', async () => {
    const encryptedPdf = createEncryptedPdfBuffer();

    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'locked.pdf',
        mimeType: 'application/pdf',
        buffer: encryptedPdf,
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_PDF_ENCRYPTED',
      statusCode: 422,
    });
  });

  it('rejects corrupt PDF with BRIEF_FILE_CORRUPT', async () => {
    const corruptPdf = Buffer.from('%PDF-1.7\n%%not-a-valid-pdf-body', 'ascii');

    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'corrupt.pdf',
        mimeType: 'application/pdf',
        buffer: corruptPdf,
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_FILE_CORRUPT',
      statusCode: 422,
    });
  });

  it('rejects PDFs exceeding the 50-page limit', async () => {
    const fiftyOnePages = Array.from({ length: 51 }, (_, i) => [`Page ${i + 1} brief text.`]);
    const pdfBuf = await createSearchablePdfBuffer(fiftyOnePages);

    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'too-many-pages.pdf',
        mimeType: 'application/pdf',
        buffer: pdfBuf,
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_TOO_MANY_PAGES',
      statusCode: 422,
    });
  });

  it('extracts raw text from DOCX without rendering HTML', async () => {
    const docxBuf = await createDocxBuffer([
      'Show the Minto bottle in the first three seconds.',
      '<script>alert("xss")</script> Say SAVE20 aloud.',
    ]);

    const result = await extractBriefFromUploadedFile({
      originalFilename: 'minto-brief.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: docxBuf,
    });

    expect(result.sourceType).toBe('docx');
    expect(result.pageCount).toBeNull();
    expect(result.paragraphs).toHaveLength(2);
    expect(result.paragraphs[0]?.id).toBe('p_1');
    expect(result.originalText).toContain('<script>alert("xss")</script> Say SAVE20 aloud.');
    expect(result.originalText).not.toContain('<p>');
  });

  it('rejects generic ZIP archives disguised as DOCX', async () => {
    const zipBuf = await createGenericZipBuffer();

    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'not-really.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: zipBuf,
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_UNSUPPORTED_TYPE',
      statusCode: 415,
    });
  });

  it('rejects DOCX archives exceeding decompression limits', async () => {
    const bigText = 'A'.repeat(20_000);
    const docxBuf = await createDocxWithXml(
      `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${bigText}</w:t></w:r></w:p></w:body></w:document>`
    );

    await expect(
      parseDocxBuffer(docxBuf, { maxEntryBytes: 1024, maxTotalBytes: 1024 })
    ).rejects.toMatchObject({
      code: 'BRIEF_FILE_CORRUPT',
      statusCode: 422,
    });
  });

  it('rejects DOCX XML containing DOCTYPE or ENTITY declarations', async () => {
    const xxeDocx = await createDocxWithXml(
      '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><w:document><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>'
    );

    await expect(parseDocxBuffer(xxeDocx)).rejects.toMatchObject({
      code: 'BRIEF_FILE_CORRUPT',
      statusCode: 422,
    });
  });

  it('rejects extracted briefs over 60,000 characters', async () => {
    const hugeTxt = Buffer.from('x'.repeat(60_001), 'utf8');
    await expect(
      extractBriefFromUploadedFile({
        originalFilename: 'huge.txt',
        mimeType: 'text/plain',
        buffer: hugeTxt,
      })
    ).rejects.toMatchObject({
      code: 'BRIEF_TOO_LONG',
      statusCode: 422,
    });
  });

  it('enforces parse timeout cleanly', async () => {
    jest.useFakeTimers();
    try {
      const slow = withParseTimeout(
        () => new Promise<string>(() => undefined),
        500
      );
      jest.advanceTimersByTime(600);
      await expect(slow).rejects.toBeInstanceOf(AppError);
      await expect(slow).rejects.toMatchObject({
        code: 'BRIEF_PARSE_TIMEOUT',
        retryable: true,
      });
    } finally {
      jest.useRealTimers();
    }
  });
});
