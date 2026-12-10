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
 *   - two-column body pages               -> E_PDF_LAYOUT
 *   - encrypted PDFs                      -> E_PDF_ENCRYPTED
 *
 * Two-column layouts are rejected rather than guessed at: reading order is the
 * difference between a correct statistic and a spliced one, and a wrong splice
 * is worse than "not supported". Tables, footnotes and running headers are
 * likewise not reconstructed.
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

/** A page where a substantial share of text starts on both sides of the middle. */
export function looksTwoColumn(items) {
  const usable = (items ?? []).filter(item => item && item.str.trim() && item.width > 0);
  if (usable.length < 30) return false;

  const xs = usable.map(item => item.x);
  const min = Math.min(...xs);
  const max = Math.max(...xs);
  if (max - min < 200) return false;

  const mid = (min + max) / 2;
  const gutter = (max - min) * 0.04;
  const left = usable.filter(item => item.x < mid - gutter).length;
  const right = usable.filter(item => item.x > mid + gutter).length;
  const straddling = usable.length - left - right;

  return left / usable.length >= 0.25
    && right / usable.length >= 0.25
    && straddling / usable.length <= 0.25;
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

  const firstLine = text.slice(0, headings[0].start).trim();
  const title = firstLine || headings[0].title;
  const sectionHeadings = firstLine ? headings : headings.slice(1);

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
  const columnPage = items.findIndex(looksTwoColumn);
  if (columnPage !== -1) {
    throw new PdfIngestError(
      'E_PDF_LAYOUT',
      `PDF page ${columnPage + 1} looks two-column. Two-column reading order is not supported in PDF v1; `
      + 'use the LaTeX source or a single-column PDF.'
    );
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
