import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pdfToPaper,
  looksTwoColumn,
  looksLikeHeading,
  PdfIngestError,
  sectionsFromText,
} from '../src/ingest/pdf.js';
import { locateSpan } from '../src/verify/span.js';
import { scanStatistics } from '../src/checks/scan.js';
import { buildPdf, EXTRACTION_LINES } from '../eval/fixtures/extraction/build-pdf.js';

const NOW = () => '2026-01-01T00:00:00.000Z';

test('PDF ingestion produces text and a title from a text PDF', async () => {
  const paper = await pdfToPaper(buildPdf({ lines: EXTRACTION_LINES }), {
    id: 'fixture',
    sourceRef: 'manuscript.pdf',
    now: NOW,
  });

  assert.equal(paper.source, 'pdf');
  assert.equal(paper.version, 1);
  assert.equal(paper.title, 'Screen Time and Academic Performance');
  assert.match(paper.text, /t\(28\) = 1\.05, p = \.30/);
  assert.equal(paper.ingestedAt, NOW());
});

test('PDF sections carry offsets that slice the canonical text', async () => {
  const paper = await pdfToPaper(buildPdf({ lines: EXTRACTION_LINES }), { now: NOW });
  assert.deepEqual(paper.sections.map(s => s.id), ['abstract', 'results']);

  for (const section of paper.sections) {
    assert.equal(paper.text.slice(section.start, section.end), section.text);
  }
});

test('PDF span offsets point at the extracted statistic', async () => {
  const paper = await pdfToPaper(buildPdf({ lines: EXTRACTION_LINES }), { now: NOW });
  const stats = scanStatistics(paper.text);
  assert.equal(stats.length, 6);

  const first = stats[0];
  const end = first.p ? first.p.end : first.index + first.raw.length;
  const quote = paper.text.slice(first.index, end);
  const location = locateSpan(paper.text, quote);

  assert.equal(location.found, true);
  assert.equal(paper.text.slice(location.start, location.end), quote);
  assert.equal(location.start, first.index);
});

test('two-column PDFs are rejected explicitly', async () => {
  const pdf = buildPdf({
    lines: Array.from({ length: 48 }, (_, i) => `Column line ${i + 1} with ordinary prose text.`),
    twoColumn: true,
  });

  await assert.rejects(pdfToPaper(pdf, { now: NOW }), err => {
    assert.ok(err instanceof PdfIngestError);
    assert.equal(err.code, 'E_PDF_LAYOUT');
    assert.match(err.message, /two-column/);
    return true;
  });
});

test('scanned PDFs are rejected explicitly', async () => {
  await assert.rejects(pdfToPaper(buildPdf({ image: true }), { now: NOW }), err => {
    assert.ok(err instanceof PdfIngestError);
    assert.equal(err.code, 'E_PDF_SCANNED');
    assert.match(err.message, /scanned/);
    return true;
  });
});

test('PDFs with no text layer are rejected', async () => {
  await assert.rejects(pdfToPaper(buildPdf({ lines: [] }), { now: NOW }), err => {
    assert.ok(err instanceof PdfIngestError);
    assert.equal(err.code, 'E_PDF_NO_TEXT');
    return true;
  });
});

test('invalid PDF input is rejected with a typed error', async () => {
  await assert.rejects(pdfToPaper(Buffer.from('this is not a pdf'), { now: NOW }), err => {
    assert.ok(err instanceof PdfIngestError);
    assert.equal(err.code, 'E_PDF_INVALID');
    return true;
  });
});

test('looksTwoColumn distinguishes columns from a single margin', () => {
  const single = Array.from({ length: 40 }, (_, i) => ({
    str: `line ${i}`, x: 50 + (i % 2 === 0 ? 0 : 5), width: 300,
  }));
  assert.equal(looksTwoColumn(single), false);

  const two = Array.from({ length: 40 }, (_, i) => ({
    str: `line ${i}`, x: i % 2 === 0 ? 50 : 330, width: 240,
  }));
  assert.equal(looksTwoColumn(two), true);
});

test('looksLikeHeading accepts section names and rejects prose', () => {
  assert.equal(looksLikeHeading('Abstract'), true);
  assert.equal(looksLikeHeading('2. Methods'), true);
  assert.equal(looksLikeHeading('RESULTS AND DISCUSSION'), true);
  assert.equal(looksLikeHeading('The results show that the effect was significant.'), false);
  assert.equal(looksLikeHeading('We analyzed 120 students in total.'), false);
});

test('sectionsFromText keeps the title when a heading follows it', () => {
  const text = 'A Paper Title\n\nAbstract\nBody.\n\nResults\nMore body.';
  const { title, sections } = sectionsFromText(text);
  assert.equal(title, 'A Paper Title');
  assert.deepEqual(sections.map(s => s.id), ['abstract', 'results']);
});
