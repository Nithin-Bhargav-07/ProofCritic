#!/usr/bin/env node

import fs from 'node:fs/promises';
import path from 'node:path';
import chalk from 'chalk';
import { runPipeline, CHECKS } from '../pipeline.js';
import { networkChecks } from '../checks/citations.js';
import { deriveSections } from '../ingest/text.js';
import { loadArxivPaper } from '../ingest/arxiv.js';
import { openStore } from '../store.js';

/**
 * Deterministic audit CLI.
 *
 *   node src/cli/review.js 1706.03762
 *   node src/cli/review.js paper.md --json
 *   node src/cli/review.js paper.md --db data/proofcritic.db
 *
 * This is the Layer 1 surface: no model is called, every finding is a rule with
 * a computed number and a quoted span. It exists so the engine can be exercised
 * without an API key, which also makes it the honest baseline in the ablation.
 */

const SEVERITY_ORDER = ['fatal', 'major', 'minor', 'note'];
const SEVERITY_COLOUR = {
  fatal: chalk.bgRed.white.bold,
  major: chalk.red,
  minor: chalk.yellow,
  note: chalk.dim,
};

async function loadInput(input, { cacheDir }) {
  const asFile = path.resolve(input);
  const isFile = await fs.stat(asFile).then(s => s.isFile()).catch(() => false);

  if (isFile) {
    const text = await fs.readFile(asFile, 'utf8');
    const { title, sections } = deriveSections(text);
    return {
      id: path.basename(input, path.extname(input)),
      source: 'text',
      sourceRef: input,
      version: 1,
      title,
      text,
      sections,
      references: [],
      ingestedAt: new Date().toISOString(),
    };
  }

  return loadArxivPaper(input, { cacheDir });
}

function quote(text, width = 120) {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > width ? `${flat.slice(0, width - 1)}…` : flat;
}

function printReport({ paper, findings, errors, elapsed, ruleCount, network }) {
  console.log('');
  console.log(chalk.bold('  ProofCritic  ') + chalk.dim('deterministic audit'));
  console.log(`  paper  : ${paper.title ?? paper.id}`);
  console.log(`  source : ${paper.sourceRef}`);
  console.log(`  text   : ${paper.text.length.toLocaleString()} characters, ${paper.sections.length} sections`);
  console.log(`  rules  : ${ruleCount}${network ? '  (includes network)' : ''}    elapsed: ${elapsed} ms`);
  console.log('');

  if (findings.length === 0) {
    console.log(chalk.green('  No findings.'));
    console.log(chalk.dim('  This is not a certificate of correctness: it means these rules found nothing.'));
    console.log('');
    return;
  }

  const sorted = [...findings].sort(
    (a, b) => SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity)
  );

  console.log(`  ${findings.length} finding${findings.length === 1 ? '' : 's'}`);
  console.log('');

  for (const finding of sorted) {
    const tag = SEVERITY_COLOUR[finding.severity](` ${finding.severity.toUpperCase()} `);
    const status = finding.status === 'verified' ? chalk.green('verified') : chalk.yellow(finding.status);
    console.log(`  ${tag} ${chalk.bold(finding.ruleId)}  ${status}`);
    if (finding.reported) console.log(`      reported   : ${quote(finding.reported)}`);
    if (finding.recomputed) console.log(`      recomputed : ${quote(finding.recomputed)}`);
    if (finding.span) console.log(`      span       : ${chalk.dim(`"${quote(finding.span.quote)}"`)}`);
    if (finding.explanation) console.log(`      note       : ${quote(finding.explanation, 160)}`);
    console.log('');
  }

  if (errors.length) {
    console.log(chalk.yellow(`  ${errors.length} check error(s):`));
    for (const error of errors) console.log(`    ${error.check}: ${error.error}`);
    console.log('');
  }
}

async function main() {
  const args = process.argv.slice(2);
  const VALUE_FLAGS = new Set(['--db', '--cache']);

  let input;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (VALUE_FLAGS.has(arg)) { i++; continue; }
    if (arg.startsWith('--')) continue;
    input = arg;
    break;
  }

  if (!input) {
    console.error('usage: node src/cli/review.js <arxiv-id|file> [--json] [--citations] [--db file] [--cache dir]');
    process.exit(1);
  }

  const asJson = args.includes('--json');
  const citations = args.includes('--citations');
  const checks = citations ? [...CHECKS, ...networkChecks] : CHECKS;
  const dbIndex = args.indexOf('--db');
  const dbFile = dbIndex !== -1 ? args[dbIndex + 1] : null;
  const cacheIndex = args.indexOf('--cache');
  const cacheDir = cacheIndex !== -1 ? args[cacheIndex + 1] : path.join('data', 'cache');

  const startedAt = new Date();
  const paper = await loadInput(input, { cacheDir });
  const { findings, errors } = await runPipeline({ paper, checks });
  const finishedAt = new Date();

  if (dbFile) {
    const store = openStore(dbFile);
    store.upsertPaper(paper);
    store.insertFindings(findings);
    store.insertRun({
      id: `run_${startedAt.getTime()}`,
      paperId: paper.id,
      phase: 'deterministic',
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      findingCount: findings.length,
      status: errors.length ? 'failed' : 'ok',
    });
    store.close();
  }

  if (asJson) {
    console.log(JSON.stringify({
      paper: {
        id: paper.id,
        title: paper.title,
        source: paper.source,
        sourceRef: paper.sourceRef,
        characters: paper.text.length,
        sections: paper.sections.length,
      },
      rules: checks.length,
      elapsedMs: finishedAt - startedAt,
      findings,
      errors,
      ...(dbFile ? { db: dbFile } : {}),
    }, null, 2));
    return;
  }

  printReport({ paper, findings, errors, elapsed: finishedAt - startedAt, ruleCount: checks.length, network: citations });
  if (dbFile) console.log(chalk.dim(`  stored: ${dbFile}\n`));
}

main().catch(err => {
  console.error(chalk.red(`\n  audit failed: ${err.message}\n`));
  process.exit(1);
});
