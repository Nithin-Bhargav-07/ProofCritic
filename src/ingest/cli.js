#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { loadArxivPaper } from './arxiv.js';

/**
 * Ingestion inspector.
 *
 *   node src/ingest/cli.js 1706.03762
 *   node src/ingest/cli.js 1706.03762 --json --out data/paper.json
 *
 * Prints the parsed structure so the converter can be checked against real
 * papers without running the whole review pipeline.
 */

async function main() {
  const args = process.argv.slice(2);
  const VALUE_FLAGS = new Set(['--out', '--preview']);

  let id;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (VALUE_FLAGS.has(arg)) { i++; continue; }
    if (arg.startsWith('--')) continue;
    id = arg;
    break;
  }

  if (!id) {
    console.error('usage: node src/ingest/cli.js <arxiv-id> [--json] [--out file] [--preview n]');
    process.exit(1);
  }

  const asJson = args.includes('--json');
  const outIndex = args.indexOf('--out');
  const outFile = outIndex !== -1 ? args[outIndex + 1] : null;
  const previewIndex = args.indexOf('--preview');
  const previewLines = previewIndex !== -1 ? Number(args[previewIndex + 1] ?? 60) : 60;

  const root = path.resolve(process.cwd());
  const paper = await loadArxivPaper(id, { cacheDir: path.join(root, 'data', 'cache') });

  if (outFile) {
    await fs.mkdir(path.dirname(path.resolve(outFile)), { recursive: true });
    await fs.writeFile(path.resolve(outFile), JSON.stringify(paper, null, 2), 'utf8');
  }

  if (asJson) {
    console.log(JSON.stringify(paper, null, 2));
    return;
  }

  console.log('');
  console.log(`  id        : ${paper.id}${paper.cached ? '  (cached)' : ''}`);
  console.log(`  title     : ${paper.title ?? '(none found)'}`);
  console.log(`  characters: ${paper.text.length}`);
  console.log(`  sections  : ${paper.sections.length}`);
  console.log(`  references: ${paper.references.length}`);
  console.log('');

  console.log('  sections');
  for (const section of paper.sections) {
    const length = section.end - section.start;
    console.log(`    ${String(length).padStart(6)} chars  ${section.id}`);
  }

  console.log('\n  references');
  for (const ref of paper.references.slice(0, 10)) {
    const doi = ref.doi ? `  doi:${ref.doi}` : '';
    const year = ref.year ? `  ${ref.year}` : '';
    console.log(`    ${ref.key}${year}${doi}`);
  }
  if (paper.references.length > 10) {
    console.log(`    ... and ${paper.references.length - 10} more`);
  }

  console.log('\n  preview');
  const lines = paper.text.split('\n').filter(l => l.trim()).slice(0, previewLines);
  for (const line of lines) console.log(`    ${line.slice(0, 110)}`);
  console.log('');
}

main().catch(err => {
  console.error(`\n  ingest failed: ${err.message}\n`);
  process.exit(1);
});
