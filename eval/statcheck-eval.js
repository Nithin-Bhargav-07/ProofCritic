#!/usr/bin/env node

/**
 * Statement-level eval for the STATCHECK rule.
 *
 * Each item in `eval/labels/statcheck-curated.json` is one reported test
 * statistic taken verbatim from a published paper, paired with the outcome a
 * careful auditor should assign. Running the rule over these isolates the
 * arithmetic from ingestion: no PDF parsing, no section segmentation, no LLM.
 *
 * Usage:
 *   node eval/statcheck-eval.js            human-readable table
 *   node eval/statcheck-eval.js --json     machine-readable results
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { statcheck } from '../src/checks/statcheck.js';
import {
  precisionRecallF1, cohenKappa, confusionMatrix, formatTable,
} from './metrics.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LABELS_PATH = path.join(HERE, 'labels', 'statcheck-curated.json');

const OUTCOMES = ['consistent', 'inconsistent', 'decision_error', 'undecidable'];

/** Run one label item through STATCHECK and say what the engine concluded. */
export function classify(item) {
  const paper = {
    id: item.id,
    source: 'text',
    sourceRef: item.paper,
    version: 1,
    title: item.id,
    text: item.raw,
    sections: [],
    references: [],
    ingestedAt: new Date(0).toISOString(),
  };

  const findings = statcheck(paper);
  if (findings.length === 0) return { outcome: 'consistent', finding: null };

  const finding = findings[0];
  if (finding.outcome === 'undecidable') return { outcome: 'undecidable', finding };
  return {
    outcome: finding.payload?.decisionError ? 'decision_error' : 'inconsistent',
    finding,
  };
}

async function main() {
  const asJson = process.argv.includes('--json');
  const corpus = JSON.parse(await fs.readFile(LABELS_PATH, 'utf8'));

  const rows = corpus.items.map(item => {
    const { outcome, finding } = classify(item);
    return {
      id: item.id,
      expected: item.outcome,
      actual: outcome,
      agree: outcome === item.outcome,
      note: item.note ?? '',
      recomputed: finding?.recomputed ?? '',
    };
  });

  const disagreements = rows.filter(r => !r.agree);
  // A reported defect the engine missed is a false negative; flagging a
  // consistent statement is a false positive. Undecidable is neither: it is a
  // refusal to guess, and is reported in its own column.
  const tp = rows.filter(r => r.expected !== 'consistent' && r.actual === r.expected).length;
  const fp = rows.filter(r => r.expected === 'consistent' && r.actual !== 'consistent').length;
  const fn = rows.filter(r => r.expected !== 'consistent' && r.actual === 'consistent').length;
  const undecided = rows.filter(r => r.actual === 'undecidable' && r.expected !== 'undecidable').length;
  const { precision, recall } = precisionRecallF1(tp, fp, fn);

  const expected = rows.map(r => r.expected);
  const actual = rows.map(r => r.actual);
  const kappa = cohenKappa(expected, actual);
  const matrix = confusionMatrix(expected, actual).table;

  if (asJson) {
    console.log(JSON.stringify({
      corpus: {
        path: path.relative(process.cwd(), LABELS_PATH),
        items: rows.length,
        referenceItems: corpus.items.filter(i => i.source === 'reference').length,
        scipyItems: corpus.items.filter(i => i.source === 'scipy').length,
      },
      results: rows,
      totals: { tp, fp, fn, undecided, precision, recall },
      kappa,
      confusion: matrix,
    }, null, 2));
    return;
  }

  console.log('\nProofCritic STATCHECK statement eval');
  console.log(`  corpus     : ${path.relative(process.cwd(), LABELS_PATH)}`);
  console.log(`  items      : ${rows.length}` +
    `  (${corpus.items.filter(i => i.source === 'reference').length} reference labels,` +
    ` ${corpus.items.filter(i => i.source === 'scipy').length} SciPy-recomputed)`);
  console.log('');

  console.log(formatTable(rows, [
    { key: 'id', header: 'item' },
    { key: 'expected', header: 'expected' },
    { key: 'actual', header: 'engine' },
    { key: 'agree', header: 'ok' },
  ]));

  console.log('');
  console.log(`  tp=${tp} fp=${fp} fn=${fn} undecided-but-unexpected=${undecided}` +
    `  precision=${fmt(precision)}  recall=${fmt(recall)}`);
  console.log(`  Cohen's kappa (4-class) : ${kappa.kappa === null ? '-' : kappa.kappa.toFixed(3)}` +
    `  (observed ${fmt(kappa.observedAgreement)})`);

  console.log('\n  confusion matrix (rows = expected, cols = engine):');
  console.log(formatTable(
    OUTCOMES.map(label => ({
      expected: label,
      ...Object.fromEntries(OUTCOMES.map(o => [o, matrix[label]?.[o] ?? 0])),
    })),
    [{ key: 'expected', header: 'expected' }, ...OUTCOMES.map(o => ({ key: o, header: short(o) }))],
  ));

  if (disagreements.length) {
    console.log('\n  disagreements:');
    for (const d of disagreements) {
      console.log(`    ${d.id}: expected ${d.expected}, got ${d.actual}` +
        (d.recomputed ? `  (${d.recomputed})` : '') +
        (d.note ? `\n      ${d.note}` : ''));
    }
  }

  console.log('');
}

function short(label) {
  return label
    .replace('consistent', 'cons')
    .replace('inconsistent', 'inc')
    .replace('decision_error', 'd-err')
    .replace('undecidable', 'n/d');
}

function fmt(value) {
  return value === null || value === undefined ? '-' : value.toFixed(2);
}

const invokedDirectly = process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch(err => {
    console.error(`\n  statement eval failed: ${err.message}\n`);
    process.exit(1);
  });
}