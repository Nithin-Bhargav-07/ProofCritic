import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pdfToPaper,
  findColumnGutter,
  looksTwoColumn,
  verifyTwoColumnOrder,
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

test('two-column PDFs with column-major order are accepted', async () => {
  const lines = Array.from({ length: 48 }, (_, i) => `Column line ${i + 1} with ordinary prose text.`);
  const paper = await pdfToPaper(buildPdf({ lines, twoColumn: true }), { now: NOW });

  assert.match(paper.text, /Column line 1 with ordinary prose text\./);
  assert.ok(paper.text.indexOf('Column line 24 ') < paper.text.indexOf('Column line 25 '));
});

test('interleaved two-column PDFs are rejected explicitly', async () => {
  const pdf = buildPdf({
    lines: Array.from({ length: 48 }, (_, i) => `Column line ${i + 1} with ordinary prose text.`),
    twoColumn: true,
    interleaved: true,
  });

  await assert.rejects(pdfToPaper(pdf, { now: NOW }), err => {
    assert.ok(err instanceof PdfIngestError);
    assert.equal(err.code, 'E_PDF_LAYOUT');
    assert.match(err.message, /two-column/);
    assert.match(err.message, /reading order/);
    return true;
  });
});

test('two-column PDFs preserve statistics and span offsets', async () => {
  const lines = [
    'Screen Time and Academic Performance',
    '',
    'Abstract',
    'We surveyed 120 students and measured daily screen time.',
    '',
    'Results',
    'Main effect: t(28) = 1.05, p = .30.',
    'Omnibus: F(1, 28) = 1.10, p = .30.',
    'Association: r(28) = .31, p = .09.',
    'Difference: z = 2.31, p = .02.',
  ];
  const paper = await pdfToPaper(buildPdf({ lines, twoColumn: true }), { now: NOW });
  const stats = scanStatistics(paper.text);

  assert.equal(stats.length, 4);
  const first = stats[0];
  const quote = paper.text.slice(first.index, first.p.end);
  assert.equal(locateSpan(paper.text, quote).found, true);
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

test('findColumnGutter locates the whitespace between two columns', () => {
  const items = [
    ...Array.from({ length: 20 }, (_, i) => ({
      str: 'left column prose', x: 50, y: 700 - i * 12, width: 200,
    })),
    ...Array.from({ length: 20 }, (_, i) => ({
      str: 'right column prose', x: 300, y: 700 - i * 12, width: 200,
    })),
  ];

  const gutter = findColumnGutter(items);
  assert.ok(gutter);
  assert.ok(gutter.start >= 250 && gutter.end <= 300, `gutter ${gutter.start}-${gutter.end}`);
});

test('verifyTwoColumnOrder rejects interleaved and bottom-to-top streams', () => {
  const gutter = { start: 260, end: 300 };
  const left = y => ({ str: 'left column prose', x: 50, y, width: 200 });
  const right = y => ({ str: 'right column prose', x: 310, y, width: 200 });

  const ordered = [
    ...Array.from({ length: 10 }, (_, i) => left(800 - i * 20)),
    ...Array.from({ length: 10 }, (_, i) => right(800 - i * 20)),
  ];
  assert.equal(verifyTwoColumnOrder(ordered, gutter).ok, true);

  const interleaved = [];
  for (let i = 0; i < 10; i++) interleaved.push(left(800 - i * 20), right(800 - i * 20));
  assert.equal(verifyTwoColumnOrder(interleaved, gutter).ok, false);

  const bottomToTop = [
    ...Array.from({ length: 10 }, (_, i) => left(620 + i * 20)),
    ...Array.from({ length: 10 }, (_, i) => right(800 - i * 20)),
  ];
  assert.equal(verifyTwoColumnOrder(bottomToTop, gutter).ok, false);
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

test('sectionsFromText stops the title at the first front-matter block', () => {
  const text = 'A Paper Title\nSecond Title Line\n\nAda Lovelace\nUniversity\n\nAbstract\nBody.\n\nResults\nMore.';
  const { title, sections } = sectionsFromText(text);
  assert.equal(title, 'A Paper Title Second Title Line');
  assert.deepEqual(sections.map(s => s.id), ['abstract', 'results']);
});
