/**
 * PDF ingestion (v1).
 *
 * This is an extraction layer, not a new rule set. It turns a text-based PDF
 * into the same canonical `Paper` shape that LaTeX and Markdown produce, so the
 * existing checks run unchanged. Offsets refer to the extracted text.
 *
 * Scope is deliberately narrow, and unsupported inputs fail loudly:
 *   - scanned / image-only PDFs           -> E_PDF_SCANNED
 *   - no text layer at all                -> E_PDF_NO_TEXT
 *   - unverifiable two-column reading order -> E_PDF_LAYOUT
 *   - encrypted PDFs                      -> E_PDF_ENCRYPTED
 *
 * Two-column pages are accepted only when the producer's text order can be
 * verified as column-major and top-to-bottom. A PDF carries no semantic reading
 * order, so accepting one without that check can splice the bottom of the left
 * column into the top of the right one and manufacture a statistic. When the
 * order cannot be verified, the page is rejected rather than guessed at.
 * Tables, footnotes and running headers are likewise not reconstructed.
 */

import {
  getDocumentProxy,
  extractText,
  extractTextItems,
  inspectPages,
} from 'unpdf';
import { deriveSections } from './text.js';

export class PdfIngestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PdfIngestError';
    this.code = code;
  }
}

const MIN_TEXT_CHARS = 100;
const MAX_HEADING_LENGTH = 80;
const MAX_TITLE_LINES = 3;
const MAX_TITLE_CHARS = 200;
const MIN_COLUMN_GUTTER = 8;
const MIN_COLUMN_PROSE = 8;
const MIN_PROSE_CHARS = 15;
const MIN_PROSE_WIDTH = 30;
const COLUMN_BIN = 2;
const Y_TOLERANCE = 6;

function usableItems(items) {
  return (items ?? []).filter(item => item && item.str.trim() && item.width > 0);
}

function wider(a, b) {
  if (!a) return b;
  return (b.end - b.start) > (a.end - a.start) ? b : a;
}

/**
 * Find the vertical whitespace gutter between two columns.
 *
 * The gutter is a run of low-coverage x-bins near the middle of the page. It
 * comes from the geometry, not from the producer's text order, so it can be
 * used to test that order rather than inherit it.
 */
export function findColumnGutter(items) {
  const usable = usableItems(items);
  if (usable.length < 30) return null;

  const min = Math.min(...usable.map(item => item.x));
  const max = Math.max(...usable.map(item => item.x + item.width));
  if (max - min < 200) return null;

  const bins = Math.ceil((max - min) / COLUMN_BIN) + 1;
  const coverage = new Uint32Array(bins);
  for (const item of usable) {
    const from = Math.max(0, Math.floor((item.x - min) / COLUMN_BIN));
    const to = Math.min(bins - 1, Math.floor((item.x + item.width - min) / COLUMN_BIN));
    for (let i = from; i <= to; i++) coverage[i] += 1;
  }

  const low = Math.floor(bins * 0.30);
  const high = Math.ceil(bins * 0.70);
  const threshold = Math.max(2, Math.round(usable.length * 0.02));
  let best = null;
  let start = -1;

  for (let i = low; i <= high; i++) {
    if (coverage[i] > threshold) {
      if (start !== -1) {
        best = wider(best, { start, end: i });
        start = -1;
      }
    } else if (start === -1) {
      start = i;
    }
  }
  if (start !== -1) best = wider(best, { start, end: high + 1 });
  if (!best) return null;

  const gutter = {
    start: min + best.start * COLUMN_BIN,
    end: min + best.end * COLUMN_BIN,
  };
  return gutter.end - gutter.start >= MIN_COLUMN_GUTTER ? gutter : null;
}

function columnOf(item, gutter) {
  if (item.x + item.width <= gutter.start + 1) return 'left';
  if (item.x >= gutter.end - 1) return 'right';
  return 'full';
}

/** A page where a substantial share of text sits on both sides of the gutter. */
export function looksTwoColumn(items, gutter = findColumnGutter(items)) {
  if (!gutter) return false;
  const usable = usableItems(items);
  if (usable.length === 0) return false;

  let left = 0;
  let right = 0;
  for (const item of usable) {
    if (item.x + item.width <= gutter.start + 1) left += 1;
    else if (item.x >= gutter.end - 1) right += 1;
  }
  const straddling = usable.length - left - right;

  return left / usable.length >= 0.25
    && right / usable.length >= 0.25
    && straddling / usable.length <= 0.25;
}

/**
 * Verify that the producer's item order is a sensible two-column reading of the
 * page: left before right, each column top-to-bottom, with full-width elements
 * starting a new band when the following text sits below them.
 *
 * This is the guard that lets a two-column PDF through without trusting the
 * PDF. An interleaved or bottom-to-top stream fails and stays unsupported.
 */
export function verifyTwoColumnOrder(items, gutter = findColumnGutter(items)) {
  if (!gutter) return { ok: false, reason: 'no column gutter' };

  const prose = usableItems(items).filter(item =>
    item.str.trim().length >= MIN_PROSE_CHARS && item.width >= MIN_PROSE_WIDTH
  );

  let left = 0;
  let right = 0;
  for (const item of prose) {
    const column = columnOf(item, gutter);
    if (column === 'left') left += 1;
    if (column === 'right') right += 1;
  }
  if (left < MIN_COLUMN_PROSE || right < MIN_COLUMN_PROSE) {
    return { ok: false, reason: 'not enough prose on both sides of the gutter', left, right };
  }

  let seenLeft = false;
  let seenRight = false;
  let lastColumn = null;
  let lastY = null;
  let fullWidth = null;

  for (const item of prose) {
    const column = columnOf(item, gutter);
    if (column === 'full') {
      fullWidth = item;
      continue;
    }

    if (fullWidth) {
      // A full-width heading or figure starts a new band when the next text is
      // below it. Reset the expected order for that band.
      if (item.y < fullWidth.y - Y_TOLERANCE) {
        seenLeft = false;
        seenRight = false;
        lastColumn = null;
        lastY = null;
      }
      fullWidth = null;
    }

    if (column === 'left') {
      if (seenRight) {
        return { ok: false, reason: 'left column resumes after right column' };
      }
      if (lastColumn === 'left' && item.y > lastY + Y_TOLERANCE) {
        return { ok: false, reason: 'left column does not read top-to-bottom' };
      }
      seenLeft = true;
      lastColumn = 'left';
      lastY = item.y;
    } else {
      if (!seenLeft) {
        return { ok: false, reason: 'right column appears before left column' };
      }
      if (lastColumn === 'right' && item.y > lastY + Y_TOLERANCE) {
        return { ok: false, reason: 'right column does not read top-to-bottom' };
      }
      seenRight = true;
      lastColumn = 'right';
      lastY = item.y;
    }
  }

  return { ok: true, left, right };
}

const KNOWN_HEADING = /^(?:\d+(?:\.\d+)*\.?\s+)?(abstract|introduction|related work|background|methods?|materials and methods|results?|discussion|conclusions?|limitations?|references|acknowledg(?:e)?ments?)\b[.:]?\s*$/i;
const ALL_CAPS_HEADING = /^[A-Z][A-Z0-9 &,'-]{3,60}$/;
const NUMBERED_HEADING = /^\d+(?:\.\d+)*\.?\s+[A-Z][A-Za-z].{0,60}$/;

/** Conservative line-level heading detector. Only used for section-scoped checks. */
export function looksLikeHeading(line) {
  const value = line.trim();
  if (!value || value.length > MAX_HEADING_LENGTH) return false;
  if (KNOWN_HEADING.test(value)) return true;
  if (ALL_CAPS_HEADING.test(value) && value.split(/\s+/).length <= 8) return true;
  if (NUMBERED_HEADING.test(value) && value.split(/\s+/).length <= 8 && !/[.!?]$/.test(value)) return true;
  return false;
}

function slug(title) {
  return title
    .toLowerCase()
    .replace(/^[\d.\s]+/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'section';
}

/**
 * The title is the first non-empty block before the first heading. In a PDF the
 * front matter also contains authors and affiliations, so taking everything up
 * to the first heading would turn half the first page into the title.
 */
function titleFromFrontMatter(text) {
  const block = text.split(/\n\s*\n/, 1)[0].trim();
  if (!block) return undefined;

  const lines = block.split('\n').map(line => line.trim()).filter(Boolean);
  return lines.slice(0, MAX_TITLE_LINES).join(' ').slice(0, MAX_TITLE_CHARS).trim() || undefined;
}

/**
 * Derive sections from line structure without altering the text. The first
 * heading is treated as the title only when no earlier non-empty line exists.
 */
export function sectionsFromText(text) {
  const headings = [];
  const lineRe = /[^\n]+/g;
  let match;

  while ((match = lineRe.exec(text)) !== null) {
    if (looksLikeHeading(match[0])) {
      headings.push({ title: match[0].trim(), start: match.index });
    }
  }

  if (headings.length === 0) return { title: undefined, sections: [] };

  const frontMatter = text.slice(0, headings[0].start).trim();
  const title = titleFromFrontMatter(frontMatter) ?? headings[0].title;
  const sectionHeadings = frontMatter ? headings : headings.slice(1);

  const sections = sectionHeadings.map((heading, i) => {
    const start = heading.start;
    const end = i + 1 < sectionHeadings.length ? sectionHeadings[i + 1].start : text.length;
    return {
      id: slug(heading.title),
      title: heading.title,
      start,
      end,
      text: text.slice(start, end),
    };
  });

  return { title, sections };
}

function normalizePage(raw) {
  return raw
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    // Join words hyphenated across a line break. Only lowercase continuations
    // are joined; "well-\nBeing" stays hyphenated rather than being guessed at.
    .replace(/([A-Za-z])-\n(?=[a-z])/g, '$1')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function classifyNoText(doc) {
  try {
    const inspection = await inspectPages(doc);
    const imageOnly = inspection.pages.length > 0
      && inspection.pages.every(page => page.textLength === 0 && page.imageCoverage >= 0.2);
    if (imageOnly) {
      throw new PdfIngestError(
        'E_PDF_SCANNED',
        'PDF appears to be a scanned/image-only document with no text layer. OCR is not supported.'
      );
    }
  } catch (err) {
    if (err instanceof PdfIngestError) throw err;
    // If inspection itself fails, fall through to the plain no-text error.
  }

  throw new PdfIngestError(
    'E_PDF_NO_TEXT',
    'PDF contains no extractable text. Scanned documents need OCR before auditing.'
  );
}

/**
 * Convert a PDF buffer into a `Paper`.
 *
 * The returned text is the canonical string: every span offset refers to it.
 */
export async function pdfToPaper(buffer, {
  id = 'pdf',
  sourceRef = '(pdf)',
  version = 1,
  now = () => new Date().toISOString(),
} = {}) {
  let doc;
  try {
    doc = await getDocumentProxy(new Uint8Array(buffer));
  } catch (err) {
    const name = err?.name ?? '';
    if (/password/i.test(name) || /password/i.test(err?.message ?? '')) {
      throw new PdfIngestError('E_PDF_ENCRYPTED', 'PDF is password-protected; remove the password before auditing.');
    }
    throw new PdfIngestError('E_PDF_INVALID', `Could not read PDF: ${err.message}`);
  }

  if (!doc.numPages) {
    throw new PdfIngestError('E_PDF_EMPTY', 'PDF has no pages.');
  }

  const { items } = await extractTextItems(doc);
  for (let page = 0; page < items.length; page++) {
    const gutter = findColumnGutter(items[page]);
    if (!looksTwoColumn(items[page], gutter)) continue;

    const verdict = verifyTwoColumnOrder(items[page], gutter);
    if (!verdict.ok) {
      throw new PdfIngestError(
        'E_PDF_LAYOUT',
        `PDF page ${page + 1} is two-column but its reading order could not be verified `
        + `(${verdict.reason}). Use the LaTeX source or a single-column PDF.`
      );
    }
  }

  const extracted = await extractText(doc, { mergePages: false });
  const pages = Array.isArray(extracted.text) ? extracted.text.map(normalizePage) : [normalizePage(extracted.text)];
  const text = pages.filter(Boolean).join('\n\n');

  if (text.replace(/\s/g, '').length < MIN_TEXT_CHARS) {
    await classifyNoText(doc);
  }

  const { title, sections } = sectionsFromText(text);

  return {
    id,
    source: 'pdf',
    sourceRef,
    version,
    title,
    text,
    sections,
    references: [],
    ingestedAt: now(),
  };
}
