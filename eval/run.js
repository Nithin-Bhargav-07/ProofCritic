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
 *   node eval/run.js            human-readable tables
 *   node eval/run.js --json     machine-readable results
 *
 * Cases are split into two measurement tracks and are never merged into a
 * single accuracy number:
 *
 *   recall    — planted inconsistencies; how many were found
 *   precision — clean controls and adjudicated real-input findings; how many
 *               emitted inconsistencies were wrong
 *
 * Undecidable findings are counted separately. They are a deliberate outcome,
 * not a false positive and not a detection success.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SET_PATH = path.join(HERE, 'set.json');

async function loadPaper(caseSpec) {
  if (caseSpec.kind !== 'fixture' && caseSpec.kind !== 'file') {
    throw new Error(`Unsupported case kind "${caseSpec.kind}"`);
  }

  const file = path.resolve(HERE, caseSpec.paper);
  const text = await fs.readFile(file, 'utf8');
  const { title, sections } = deriveSections(text);
  return {
    id: caseSpec.id,
    source: 'text',
    sourceRef: path.relative(process.cwd(), file),
    version: 1,
    title: caseSpec.title ?? title,
    text,
    sections,
    references: [],
    ingestedAt: new Date().toISOString(),
  };
}

function outcomeOf(finding) {
  return finding.evidence?.[0]?.outcome ?? 'unknown';
}

function emptyTrack() {
  return {
    cases: 0,
    expected: 0,
    findings: 0,
    inconsistent: 0,
    undecidable: 0,
    tp: 0,
    fp: 0,
    fn: 0,
    adjudicatedUndecidable: 0,
    unadjudicatedUndecidable: 0,
  };
}

function ratio(numerator, denominator) {
  return denominator === 0 ? null : numerator / denominator;
}

function fmt(value) {
  return value === null || value === undefined ? '-' : value.toFixed(2);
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
  const tracks = { recall: emptyTrack(), precision: emptyTrack() };
  const errors = [];

  for (const caseSpec of set.cases) {
    const trackName = caseSpec.track;
    if (!tracks[trackName]) throw new Error(`Case ${caseSpec.id} has unknown track "${trackName}"`);

    const paper = await loadPaper(caseSpec);
    const run = await runPipeline({ paper });
    errors.push(...run.errors.map(e => ({ caseId: caseSpec.id, ...e })));

    const score = scoreFindings(caseSpec.expected ?? [], run.findings);
    const inconsistent = run.findings.filter(f => outcomeOf(f) === 'inconsistent');
    const undecidable = run.findings.filter(f => outcomeOf(f) === 'undecidable');
    const track = tracks[trackName];

    const matchedInconsistent = score.matched.filter(m => m.expected.outcome === 'inconsistent').length;
    const matchedUndecidable = score.matched.filter(m => m.expected.outcome === 'undecidable').length;

    track.cases++;
    track.expected += (caseSpec.expected ?? []).length;
    track.findings += run.findings.length;
    track.inconsistent += inconsistent.length;
    track.undecidable += undecidable.length;

    // Precision is a claim about inconsistency findings only. Matching an
    // `undecidable` expectation is adjudication coverage, not precision.
    track.tp += matchedInconsistent;
    track.fp += score.spurious.length;
    if (trackName === 'recall') track.fn += score.fn;
    track.adjudicatedUndecidable += matchedUndecidable;
    track.unadjudicatedUndecidable += score.undecided.length;

    results.push({
      caseId: caseSpec.id,
      track: trackName,
      findings: run.findings.length,
      inconsistent: inconsistent.length,
      undecidable: undecidable.length,
      tp: matchedInconsistent,
      adjudicatedUndecidable: matchedUndecidable,
      fp: score.fp,
      fn: score.fn,
      missed: score.missed.map(m => m.ruleId),
      spurious: score.spurious.map(f => f.ruleId),
    });
  }

  const recallTrack = tracks.recall;
  recallTrack.recall = ratio(recallTrack.tp, recallTrack.tp + recallTrack.fn);

  const precisionTrack = tracks.precision;
  precisionTrack.precision = ratio(precisionTrack.tp, precisionTrack.tp + precisionTrack.fp);

  if (asJson) {
    console.log(JSON.stringify({
      set: { version: set.version, cases: set.cases.length },
      checks: CHECKS.length,
      results,
      tracks: {
        recall: {
          cases: recallTrack.cases,
          expected: recallTrack.expected,
          tp: recallTrack.tp,
          fp: recallTrack.fp,
          fn: recallTrack.fn,
          undecidable: recallTrack.undecidable,
          recall: recallTrack.recall,
        },
        precision: {
          cases: precisionTrack.cases,
          findings: precisionTrack.findings,
          inconsistent: precisionTrack.inconsistent,
          undecidable: precisionTrack.undecidable,
          tp: precisionTrack.tp,
          fp: precisionTrack.fp,
          precision: precisionTrack.precision,
          adjudicatedUndecidable: precisionTrack.adjudicatedUndecidable,
          unadjudicatedUndecidable: precisionTrack.unadjudicatedUndecidable,
        },
      },
      errors,
    }, null, 2));
    return;
  }

  console.log('  Recall track — curated / planted inconsistencies');
  console.log('');
  console.log(formatTable(
    results.filter(r => r.track === 'recall'),
    [
      { key: 'caseId', header: 'case' },
      { key: 'findings', header: 'found' },
      { key: 'tp', header: 'tp' },
      { key: 'fn', header: 'fn' },
      { key: 'fp', header: 'fp' },
      { key: 'undecidable', header: 'n/d' },
    ]
  ));
  console.log('');
  console.log(`  recall: ${recallTrack.tp}/${recallTrack.tp + recallTrack.fn}` +
    ` = ${fmt(recallTrack.recall)}` +
    `   (spurious findings on planted cases: ${recallTrack.fp})`);
  console.log('');

  console.log('  Precision track — clean controls and adjudicated real-input findings');
  console.log('');
  console.log(formatTable(
    results.filter(r => r.track === 'precision'),
    [
      { key: 'caseId', header: 'case' },
      { key: 'findings', header: 'found' },
      { key: 'inconsistent', header: 'incons' },
      { key: 'undecidable', header: 'n/d' },
      { key: 'adjudicatedUndecidable', header: 'n/d ok' },
      { key: 'tp', header: 'tp' },
      { key: 'fp', header: 'fp' },
    ]
  ));
  console.log('');
  console.log(`  inconsistent findings: ${precisionTrack.inconsistent}` +
    `   true positives: ${precisionTrack.tp}` +
    `   false positives: ${precisionTrack.fp}` +
    `   precision: ${fmt(precisionTrack.precision)}`);
  console.log(`  undecidable findings:  ${precisionTrack.undecidable}` +
    `   adjudicated: ${precisionTrack.adjudicatedUndecidable}` +
    `   unadjudicated: ${precisionTrack.unadjudicatedUndecidable}`);
  console.log('');

  console.log('  These tracks are reported separately; no combined accuracy score is computed.');
  console.log('  A precision of "-" means there were no inconsistency findings to judge, not perfection.');
  console.log('');

  if (errors.length) {
    console.log('  check errors:');
    for (const e of errors) console.log(`    ${e.caseId} / ${e.check}: ${e.error}`);
    console.log('');
  }

  if (CHECKS.length === 0) {
    console.log('  note: no deterministic checks are registered.');
    console.log('        Pass an explicit check list if you meant to run a subset.');
    console.log('');
  }
}

main().catch(err => {
  console.error(`\n  eval failed: ${err.message}\n`);
  process.exit(1);
});
