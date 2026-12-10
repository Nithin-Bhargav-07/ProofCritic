#!/usr/bin/env node

/**
 * Boundary specification runner.
 *
 * `boundaries.json` is the contract, not a bag of examples. Each case states
 * whether the expected result is a finding, no finding, or undecidable, and the
 * runner reports any case that disagrees with its stated outcome.
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deriveSections } from '../src/ingest/text.js';
import { statcheck } from '../src/checks/statcheck.js';
import { grim } from '../src/checks/grim.js';
import { nConsistency, percentSum, ciPConflict, fTIdentity } from '../src/checks/consistency.js';
import { duplicateReferences, makeDoiIdentity } from '../src/checks/citations.js';
import { locateSpan } from '../src/verify/span.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES_PATH = path.join(HERE, 'boundaries.json');

export const EXPECTED_KINDS = ['finding', 'no_finding', 'undecidable'];

export async function loadCases() {
  const body = JSON.parse(await fs.readFile(CASES_PATH, 'utf8'));
  return body.cases;
}

function makePaper(caseSpec) {
  const text = caseSpec.text ?? '';
  const { sections } = deriveSections(text);

  return {
    id: caseSpec.id,
    source: 'text',
    sourceRef: 'eval/boundaries.json',
    version: 1,
    title: caseSpec.id,
    text,
    sections,
    references: caseSpec.references ?? [],
    ingestedAt: new Date(0).toISOString(),
  };
}

async function runCheck(caseSpec, paper) {
  switch (caseSpec.check) {
    case 'statcheck': return statcheck(paper);
    case 'grim': return grim(paper);
    case 'nConsistency': return nConsistency(paper);
    case 'percentSum': return percentSum(paper);
    case 'fTIdentity': return fTIdentity(paper);
    case 'ciPConflict': return ciPConflict(paper);
    case 'duplicateReferences': return duplicateReferences(paper);
    case 'doiIdentity': {
      const resolver = async () => {
        if (caseSpec.resolverThrows) throw new Error('simulated network failure');
        return caseSpec.resolved ?? null;
      };
      return makeDoiIdentity({ resolver })(paper);
    }
    default:
      throw new Error(`Unknown boundary check "${caseSpec.check}"`);
  }
}

export async function runCase(caseSpec) {
  if (caseSpec.check === 'span') {
    const location = locateSpan(caseSpec.text, caseSpec.quote);
    const pass = location.found === caseSpec.expectedFound;
    return {
      id: caseSpec.id,
      check: caseSpec.check,
      expected: caseSpec.expectedFound ? 'found' : 'not_found',
      actual: location.found ? 'found' : 'not_found',
      pass,
      note: caseSpec.note,
    };
  }

  const paper = makePaper(caseSpec);
  const findings = await runCheck(caseSpec, paper);
  const expected = caseSpec.expected;
  let pass = false;

  if (expected === 'no_finding') {
    pass = findings.length === 0;
  } else if (expected === 'undecidable') {
    pass = findings.length === (caseSpec.count ?? 1)
      && findings.some(f => f.outcome === 'undecidable'
        && (!caseSpec.ruleId || f.ruleId === caseSpec.ruleId));
  } else if (expected === 'finding') {
    pass = findings.length === (caseSpec.count ?? 1)
      && findings.some(f => f.outcome === 'inconsistent'
        && (!caseSpec.ruleId || f.ruleId === caseSpec.ruleId)
        && (caseSpec.decisionError === undefined
          || Boolean(f.payload?.decisionError) === caseSpec.decisionError));
  }

  const actual = findings.length === 0
    ? 'no finding'
    : findings.map(f => `${f.ruleId}:${f.outcome}`).join(', ');

  return {
    id: caseSpec.id,
    check: caseSpec.check,
    expected,
    actual,
    pass,
    note: caseSpec.note,
    findings,
  };
}

export async function runAll(cases = null) {
  const list = cases ?? await loadCases();
  return Promise.all(list.map(runCase));
}

function fmt(value) {
  return String(value).padEnd(15);
}

async function main() {
  const asJson = process.argv.includes('--json');
  const cases = await loadCases();
  const results = await runAll(cases);
  const failures = results.filter(r => !r.pass);

  if (asJson) {
    console.log(JSON.stringify({
      cases: results.length,
      passed: results.length - failures.length,
      failed: failures.length,
      results,
    }, null, 2));
    if (failures.length) process.exitCode = 1;
    return;
  }

  console.log('\nProofCritic boundary specification');
  console.log(`  cases : ${results.length}`);
  console.log(`  pass  : ${results.length - failures.length}`);
  console.log(`  fail  : ${failures.length}`);
  console.log('');

  for (const result of results) {
    const mark = result.pass ? 'ok  ' : 'FAIL';
    console.log(`  ${mark}  ${result.id.padEnd(36)} ${fmt(result.expected)} ${result.actual}`);
  }

  if (failures.length) {
    console.log('\n  failures:');
    for (const failure of failures) {
      console.log(`    ${failure.id}: expected ${failure.expected}, got ${failure.actual}`);
      if (failure.note) console.log(`      ${failure.note}`);
    }
    console.log('');
    process.exitCode = 1;
  } else {
    console.log('\n  every case matched its stated outcome.\n');
  }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  main().catch(err => {
    console.error(`\n  boundary eval failed: ${err.message}\n`);
    process.exit(1);
  });
}
