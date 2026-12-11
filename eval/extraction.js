#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanStatistics } from '../src/checks/scan.js';
import { deriveSections } from '../src/ingest/text.js';
import { latexToDocument } from '../src/ingest/latex.js';
import { pdfToPaper } from '../src/ingest/pdf.js';
import { locateSpan } from '../src/verify/span.js';
import { formatTable } from './metrics.js';

/**
 * Extraction coverage.
 *
 * One fixture is written in Markdown, LaTeX, a single-column PDF and a verified
 * two-column PDF. This harness measures how many expected statistics survive
 * each ingestion path *with their p-value still attached*, and how many of
 * those recovered spans can be located exactly. It is a format measurement, not
 * a detection score: a statistic that never reaches the scanner must not be
 * counted against recall.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.join(HERE, 'extraction.json');

async function loadSource(source, now) {
  const file = path.resolve(HERE, source.file);
  const id = `extraction-${source.id}`;

  if (source.format === 'markdown') {
    const text = await fs.readFile(file, 'utf8');
    const { title, sections } = deriveSections(text);
    return { id, source: 'text', sourceRef: source.file, version: 1, title, text, sections, references: [], ingestedAt: now };
  }

  if (source.format === 'latex') {
    const raw = await fs.readFile(file, 'utf8');
    const doc = latexToDocument(raw);
    return {
      id,
      source: 'text',
      sourceRef: source.file,
      version: 1,
      title: doc.title,
      text: doc.text,
      sections: doc.sections,
      references: doc.references,
      ingestedAt: now,
    };
  }

  if (source.format === 'pdf') {
    const buffer = await fs.readFile(file);
    return pdfToPaper(buffer, { id, sourceRef: source.file, now: () => now });
  }

  throw new Error(`Unsupported extraction format "${source.format}"`);
}

function matchesExpected(stat, expected) {
  return stat.type === expected.type && Math.abs(stat.value - expected.value) < 1e-9;
}

function paired(stat, expected) {
  return matchesExpected(stat, expected)
    && stat.p !== null
    && Math.abs(stat.p.value - expected.p) < 1e-9;
}

async function main() {
  const asJson = process.argv.includes('--json');
  const config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  const now = new Date(0).toISOString();

  const results = [];
  let failed = false;

  for (const source of config.sources) {
    const paper = await loadSource(source, now);
    const stats = scanStatistics(paper.text);

    const rows = config.expected.map(expected => {
      const found = stats.find(stat => matchesExpected(stat, expected));
      const attached = found && paired(found, expected);

      let spanLocated = false;
      if (attached) {
        const end = found.p ? found.p.end : found.index + found.raw.length;
        spanLocated = locateSpan(paper.text, paper.text.slice(found.index, end)).found;
      }

      return { expected, found: Boolean(found), paired: Boolean(attached), spanLocated };
    });

    const recovered = rows.filter(r => r.found).length;
    const pairedCount = rows.filter(r => r.paired).length;
    const locatable = rows.filter(r => r.spanLocated).length;
    const coverage = pairedCount / config.expected.length;

    if (coverage < source.minCoverage) failed = true;

    results.push({
      id: source.id,
      format: source.format,
      file: source.file,
      characters: paper.text.length,
      sections: paper.sections.length,
      expected: config.expected.length,
      recovered,
      paired: pairedCount,
      locatable,
      coverage,
      minCoverage: source.minCoverage,
      missing: rows.filter(r => !r.paired).map(r => r.expected.id),
    });
  }

  if (asJson) {
    console.log(JSON.stringify({ config: path.relative(process.cwd(), CONFIG_PATH), results }, null, 2));
    if (failed) process.exitCode = 1;
    return;
  }

  console.log('\nProofCritic extraction coverage');
  console.log('  measure: expected statistics recovered with their p-value attached');
  console.log('');

  console.log(formatTable(
    results.map(r => ({ ...r, coverage: r.coverage.toFixed(2) })),
    [
      { key: 'id', header: 'source' },
      { key: 'characters', header: 'chars' },
      { key: 'sections', header: 'sect' },
      { key: 'expected', header: 'expected' },
      { key: 'recovered', header: 'recovered' },
      { key: 'paired', header: 'paired' },
      { key: 'locatable', header: 'span ok' },
      { key: 'coverage', header: 'coverage' },
    ]
  ));
  console.log('');

  for (const result of results) {
    const status = result.coverage >= result.minCoverage ? 'ok' : 'FAIL';
    console.log(`  ${status.padEnd(4)}  ${result.id.padEnd(15)} ${result.paired}/${result.expected}` +
      `  coverage=${result.coverage.toFixed(2)}  spans=${result.locatable}`);
    if (result.missing.length) console.log(`        missing: ${result.missing.join(', ')}`);
  }

  console.log('\n  Coverage is reported per format and is not part of precision or recall.\n');
  if (failed) process.exitCode = 1;
}

main().catch(err => {
  console.error(`\n  extraction eval failed: ${err.message}\n`);
  process.exit(1);
});
