#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline, CHECKS } from '../src/pipeline.js';
import { deriveSections } from '../src/ingest/text.js';
import { scoreFindings } from './oracle.js';
import { formatTable } from './metrics.js';

/**
 * Eval runner.
 *
 * Usage:
 *   node eval/run.js            human-readable table
 *   node eval/run.js --json     machine-readable results
 *
 * The runner is deliberately agnostic to how many checks exist. With zero
 * registered checks it reports recall 0 / precision null — which is the honest
 * state of the engine, not a harness failure.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SET_PATH = path.join(HERE, 'set.json');

async function loadPaper(caseSpec) {
  if (caseSpec.kind === 'fixture') {
    const file = path.join(HERE, caseSpec.paper);
    const text = await fs.readFile(file, 'utf8');
    const { title, sections } = deriveSections(text);
    return {
      id: caseSpec.id,
      source: 'text',
      sourceRef: caseSpec.paper,
      version: 1,
      title: caseSpec.title ?? title,
      text,
      sections,
      references: [],
      ingestedAt: new Date().toISOString(),
    };
  }
  throw new Error(`Unsupported case kind "${caseSpec.kind}"`);
}

async function main() {
  const asJson = process.argv.includes('--json');
  const set = JSON.parse(await fs.readFile(SET_PATH, 'utf8'));

  if (!asJson) {
    console.log('\nProofCritic eval');
    console.log(`  set        : ${path.relative(process.cwd(), SET_PATH)}`);
    console.log(`  cases      : ${set.cases.length}`);
    console.log(`  checks     : ${CHECKS.length}${CHECKS.length === 0 ? '  (none registered)' : ''}`);
    console.log('');
  }

  const results = [];
  let totals = { tp: 0, fp: 0, fn: 0, undecided: 0 };
  const errors = [];

  for (const caseSpec of set.cases) {
    const paper = await loadPaper(caseSpec);
    const run = await runPipeline({ paper });
    errors.push(...run.errors.map(e => ({ caseId: caseSpec.id, ...e })));

    const score = scoreFindings(caseSpec.expected ?? [], run.findings);
    totals = {
      tp: totals.tp + score.tp,
      fp: totals.fp + score.fp,
      fn: totals.fn + score.fn,
      undecided: totals.undecided + score.undecided.length,
    };

    results.push({
      caseId: caseSpec.id,
      findings: run.findings.length,
      tp: score.tp,
      fp: score.fp,
      fn: score.fn,
      undecided: score.undecided.length,
      precision: fmt(score.precision),
      recall: fmt(score.recall),
      missed: score.missed.map(m => m.ruleId),
      spurious: score.spurious.map(f => f.ruleId),
    });
  }

  const precision = totals.tp + totals.fp === 0 ? null : totals.tp / (totals.tp + totals.fp);
  const recall = totals.tp + totals.fn === 0 ? null : totals.tp / (totals.tp + totals.fn);

  if (asJson) {
    console.log(JSON.stringify({
      set: { version: set.version, cases: set.cases.length },
      checks: CHECKS.length,
      results,
      totals: {
        tp: totals.tp,
        fp: totals.fp,
        fn: totals.fn,
        undecided: totals.undecided,
        precision,
        recall,
      },
      errors,
    }, null, 2));
    return;
  }

  console.log(formatTable(results, [
    { key: 'caseId', header: 'case' },
    { key: 'findings', header: 'found' },
    { key: 'tp', header: 'tp' },
    { key: 'fp', header: 'fp' },
    { key: 'fn', header: 'fn' },
    { key: 'undecided', header: 'n/d' },
    { key: 'precision', header: 'precision' },
    { key: 'recall', header: 'recall' },
  ]));

  console.log('');
  console.log(`  totals: tp=${totals.tp} fp=${totals.fp} fn=${totals.fn} undecided=${totals.undecided}` +
    `  precision=${fmt(precision)}  recall=${fmt(recall)}`);

  if (errors.length) {
    console.log('\n  check errors:');
    for (const e of errors) console.log(`    ${e.caseId} / ${e.check}: ${e.error}`);
  }

  if (CHECKS.length === 0) {
    console.log('\n  note: no deterministic checks are registered.');
    console.log('        Pass an explicit check list if you meant to run a subset.');
  }

  console.log('');
}

function fmt(value) {
  return value === null || value === undefined ? '-' : value.toFixed(2);
}

main().catch(err => {
  console.error(`\n  eval failed: ${err.message}\n`);
  process.exit(1);
});
