/**
 * Minimal PDF writer for test and eval fixtures.
 *
 * The auditor only *reads* PDFs. This builder exists so the PDF fixtures are
 * reproducible from source instead of being opaque committed binaries. It
 * writes the simplest valid PDF that a real extractor will parse: one page,
 * Helvetica text, an xref table, and optional image coverage for the
 * scanned-page case.
 */

const PAGE_WIDTH = 595;
const PAGE_HEIGHT = 842;
const MARGIN = 50;
const LEADING = 16;

function escapeText(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function textLine(text, x, y) {
  return `BT /F1 11 Tf 1 0 0 1 ${x} ${y} Tm (${escapeText(text)}) Tj ET`;
}

/**
 * Build a single-page PDF.
 *
 * `lines` is drawn top-down in one column. Pass `twoColumn` to split the lines
 * evenly across two columns; by default the columns are written in reading
 * order (left, then right). Pass `interleaved` to write row by row instead,
 * which is the unverifiable-order fixture.
 */
export function buildPdf({ lines = [], twoColumn = false, interleaved = false, image = false, title = 'Fixture' } = {}) {
  const objects = [];
  const content = [];

  if (image) {
    // A full-page 1x1 grey image is enough for inspectPages() to report image
    // coverage, which is what distinguishes a scan from an empty page.
    content.push(`q ${PAGE_WIDTH} 0 0 ${PAGE_HEIGHT} 0 0 cm /Im1 Do Q`);
  }

  if (twoColumn) {
    const half = Math.ceil(lines.length / 2);
    const columns = [lines.slice(0, half), lines.slice(half)];

    if (interleaved) {
      const rows = Math.max(...columns.map(column => column.length));
      for (let row = 0; row < rows; row++) {
        columns.forEach((column, col) => {
          if (column[row] === undefined) return;
          content.push(textLine(column[row], MARGIN + col * 280, 790 - row * LEADING));
        });
      }
    } else {
      for (let col = 0; col < columns.length; col++) {
        const x = MARGIN + col * 280;
        columns[col].forEach((line, i) => content.push(textLine(line, x, 790 - i * LEADING)));
      }
    }
  } else {
    lines.forEach((line, i) => content.push(textLine(line, MARGIN, 790 - i * LEADING)));
  }

  if (!image && content.length === 0) {
    content.push('% intentionally blank');
  }

  const stream = content.join('\n');
  objects.push('<< /Type /Catalog /Pages 2 0 R >>');
  objects.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');

  const xobject = image ? ' /XObject << /Im1 6 0 R >>' : '';
  objects.push(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] ` +
    `/Resources << /Font << /F1 5 0 R >>${xobject} >> /Contents 4 0 R >>`
  );
  objects.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');

  if (image) {
    objects.push(
      '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray ' +
      '/BitsPerComponent 8 /Length 1 >>\nstream\n\u0000\nendstream'
    );
  }

  let pdf = '%PDF-1.4\n';
  const offsets = [0];

  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

/** Text used by the extraction-coverage fixture. One statistic per line. */
export const EXTRACTION_LINES = [
  'Screen Time and Academic Performance',
  '',
  'Abstract',
  'We surveyed 120 students and measured daily screen time.',
  '',
  'Results',
  'The main effect was t(28) = 1.05, p = .30.',
  'The omnibus test was F(1, 28) = 1.10, p = .30.',
  'The association was r(28) = .31, p = .09.',
  'The difference was z = 2.31, p = .02.',
  'The distribution differed, chi^2(1) = 5.20, p = .02.',
  'A second contrast was t(40) = 2.02, p = .05.',
];

if (import.meta.url === `file://${process.argv[1]}`) {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const here = path.dirname(fileURLToPath(import.meta.url));

  await fs.writeFile(path.join(here, 'manuscript.pdf'), buildPdf({ lines: EXTRACTION_LINES }));
  await fs.writeFile(path.join(here, 'manuscript-two-column.pdf'), buildPdf({
    lines: EXTRACTION_LINES,
    twoColumn: true,
  }));
  await fs.writeFile(path.join(here, 'two-column.pdf'), buildPdf({
    lines: Array.from({ length: 48 }, (_, i) => `Column line ${i + 1} with ordinary prose text.`),
    twoColumn: true,
  }));
  await fs.writeFile(path.join(here, 'two-column-interleaved.pdf'), buildPdf({
    lines: Array.from({ length: 48 }, (_, i) => `Column line ${i + 1} with ordinary prose text.`),
    twoColumn: true,
    interleaved: true,
  }));
  await fs.writeFile(path.join(here, 'scanned.pdf'), buildPdf({ image: true }));
  console.log('wrote manuscript.pdf, manuscript-two-column.pdf, two-column.pdf, two-column-interleaved.pdf, scanned.pdf');
}
