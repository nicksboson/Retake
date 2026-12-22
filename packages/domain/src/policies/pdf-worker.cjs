'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { parentPort, workerData } = require('node:worker_threads');

function normalizeBriefText(raw) {
  const withoutBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return withoutBom.replace(/\r\n?/g, '\n').trim();
}

function isPdfPasswordError(err) {
  if (!err || typeof err !== 'object') return false;
  const name = typeof err.name === 'string' ? err.name : '';
  const message = typeof err.message === 'string' ? err.message.toLowerCase() : '';
  return (
    name === 'PasswordException' ||
    message.includes('password') ||
    message.includes('encrypted')
  );
}

function extractPageParagraphs(items, pageNumber) {
  const lines = [];
  let currentParts = [];
  let currentY = null;
  let currentXEnd = null;
  let currentHeight = 12;

  const flushLine = () => {
    const joined = currentParts.join('').replace(/[ \t]+/g, ' ').trim();
    if (joined.length > 0) {
      lines.push({
        text: joined,
        y: currentY,
        height: currentHeight,
      });
    }
    currentParts = [];
    currentXEnd = null;
  };

  for (const rawItem of items) {
    if (!rawItem || typeof rawItem.str !== 'string') {
      continue;
    }

    const transform = Array.isArray(rawItem.transform) ? rawItem.transform : null;
    const x = transform && typeof transform[4] === 'number' ? transform[4] : null;
    const y = transform && typeof transform[5] === 'number' ? transform[5] : null;
    const height =
      typeof rawItem.height === 'number' && rawItem.height > 0 ? rawItem.height : currentHeight;

    if (currentY !== null && y !== null && Math.abs(currentY - y) > Math.max(4, height * 0.45)) {
      flushLine();
    }

    if (
      currentParts.length > 0 &&
      rawItem.str.length > 0 &&
      !rawItem.str.startsWith(' ') &&
      !currentParts[currentParts.length - 1].endsWith(' ')
    ) {
      if (currentXEnd !== null && x !== null && x - currentXEnd > 1.5) {
        currentParts.push(' ');
      }
    }

    if (rawItem.str.length > 0) {
      currentParts.push(rawItem.str);
    }

    if (y !== null) {
      currentY = y;
    }
    currentHeight = height;

    if (x !== null) {
      const width = typeof rawItem.width === 'number' ? rawItem.width : 0;
      currentXEnd = x + width;
    }

    if (rawItem.hasEOL) {
      flushLine();
      currentY = null;
    }
  }

  flushLine();

  if (lines.length === 0) {
    return [];
  }

  const paragraphBlocks = [];
  let activeParagraphLines = [];
  let previousLine = null;

  for (const line of lines) {
    if (
      previousLine &&
      previousLine.y !== null &&
      line.y !== null &&
      Math.abs(previousLine.y - line.y) > Math.max(18, previousLine.height * 1.65)
    ) {
      if (activeParagraphLines.length > 0) {
        paragraphBlocks.push(activeParagraphLines.join(' '));
        activeParagraphLines = [];
      }
    }

    activeParagraphLines.push(line.text);
    previousLine = line;
  }

  if (activeParagraphLines.length > 0) {
    paragraphBlocks.push(activeParagraphLines.join(' '));
  }

  return paragraphBlocks
    .map((block) => block.trim())
    .filter((block) => block.length > 0)
    .map((text, index) => ({
      id: `p_${pageNumber}_${index + 1}`,
      text,
      pageNumber,
    }));
}

async function run() {
  const { bytes, maxPages, maxChars } = workerData;
  const pdfjs = require('pdfjs-dist/legacy/build/pdf.mjs');

  if (pdfjs.GlobalWorkerOptions) {
    try {
      const resolvedWorker = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(resolvedWorker).href;
    } catch {
      // ignore if worker path cannot be resolved
    }
  }

  let standardFontDataUrl;
  try {
    const pkgDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
    const fontsDirUrl = pathToFileURL(path.join(pkgDir, 'standard_fonts')).href;
    standardFontDataUrl = fontsDirUrl.endsWith('/') ? fontsDirUrl : `${fontsDirUrl}/`;
  } catch {
    standardFontDataUrl = undefined;
  }

  let doc = null;
  try {
    const loadingTask = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      useSystemFonts: false,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
      ...(standardFontDataUrl ? { standardFontDataUrl } : {}),
    });
    doc = await loadingTask.promise;
  } catch (err) {
    if (isPdfPasswordError(err)) {
      return {
        ok: false,
        error: {
          code: 'BRIEF_PDF_ENCRYPTED',
          statusCode: 422,
          message:
            'This PDF is password-protected or encrypted. Export an unencrypted PDF or switch to Paste text.',
        },
      };
    }
    return {
      ok: false,
      error: {
        code: 'BRIEF_FILE_CORRUPT',
        statusCode: 422,
        message:
          'We could not open this PDF because it appears corrupted or malformed. Re-export the PDF or paste the brief text.',
      },
    };
  }

  try {
    const pageCount = doc.numPages;

    if (pageCount > maxPages) {
      return {
        ok: false,
        error: {
          code: 'BRIEF_TOO_MANY_PAGES',
          statusCode: 422,
          message: `This PDF has ${pageCount} pages, exceeding the ${maxPages}-page limit. Trim appendices or paste the brief text directly.`,
          details: { maxPages, actualPages: pageCount },
        },
      };
    }

    const paragraphs = [];
    let runningLength = 0;

    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      const page = await doc.getPage(pageNumber);
      try {
        const textContent = await page.getTextContent();
        const pageParagraphs = extractPageParagraphs(textContent.items, pageNumber);

        for (const para of pageParagraphs) {
          runningLength += para.text.length + 2;
          paragraphs.push(para);
        }

        if (runningLength > maxChars + 5000) {
          return {
            ok: false,
            error: {
              code: 'BRIEF_TOO_LONG',
              statusCode: 422,
              message: `Extracted brief text exceeds the ${maxChars.toLocaleString()}-character limit. Shorten the document or paste the relevant brief section.`,
              details: { maxChars },
            },
          };
        }
      } finally {
        if (typeof page.cleanup === 'function') {
          page.cleanup();
        }
      }
    }

    const originalText = normalizeBriefText(paragraphs.map((p) => p.text).join('\n\n'));

    if (originalText.length === 0) {
      return {
        ok: false,
        error: {
          code: 'BRIEF_NO_TEXT',
          statusCode: 422,
          message:
            'We could not read text from this file. Paste the brief or upload a searchable PDF.',
        },
      };
    }

    if (originalText.length > maxChars) {
      return {
        ok: false,
        error: {
          code: 'BRIEF_TOO_LONG',
          statusCode: 422,
          message: `Extracted brief text has ${originalText.length.toLocaleString()} characters, exceeding the ${maxChars.toLocaleString()}-character limit.`,
          details: { maxChars, actualChars: originalText.length },
        },
      };
    }

    return {
      ok: true,
      result: {
        originalText,
        paragraphs,
        pageCount,
        characterCount: originalText.length,
      },
    };
  } finally {
    await doc.destroy().catch(() => undefined);
  }
}

run()
  .then((outcome) => {
    parentPort.postMessage(outcome);
  })
  .catch(() => {
    parentPort.postMessage({
      ok: false,
      error: {
        code: 'BRIEF_FILE_CORRUPT',
        statusCode: 422,
        message:
          'We could not open this PDF because it appears corrupted or malformed. Re-export the PDF or paste the brief text.',
      },
    });
  });
