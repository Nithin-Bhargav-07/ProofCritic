#!/usr/bin/env node

import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { fileURLToPath } from 'url';
import { envProvider } from './agents/provider.js';

/**
 * File and environment checks for the deterministic engine.
 *
 * This gate is intentionally separate from the test suite: it answers "is this
 * checkout complete and runnable?" without executing checks, calling a model,
 * or touching the network.
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED = [
  ['package.json', 'Node.js manifest'],
  ['README.md', 'Project README'],
  ['LICENSE', 'Licence'],
  ['.env.example', 'Provider configuration template'],
  ['docs/project-guide.md', 'Project guide'],
  ['.github/workflows/ci.yml', 'CI workflow'],

  ['src/schema.js', 'Record schemas'],
  ['src/store.js', 'Findings store'],
  ['src/pipeline.js', 'Check pipeline'],
  ['src/diff.js', 'Revision diff'],
  ['src/verify/span.js', 'Span verifier'],

  ['src/checks/stats.js', 'Distribution functions'],
  ['src/checks/scan.js', 'Statistic scanner'],
  ['src/checks/statcheck.js', 'STATCHECK rule'],
  ['src/checks/grim.js', 'GRIM rule'],
  ['src/checks/consistency.js', 'Consistency rules'],
  ['src/checks/citations.js', 'Citation rules'],
  ['src/checks/index.js', 'Rule set'],
  ['src/citations/resolve.js', 'DOI resolver'],

  ['src/ingest/latex.js', 'LaTeX converter'],
  ['src/ingest/arxiv.js', 'arXiv ingestion'],
  ['src/ingest/text.js', 'Text sectioning'],
  ['src/ingest/pdf.js', 'PDF extraction layer'],
  ['src/ingest/cli.js', 'Ingestion inspector'],
  ['src/cli/review.js', 'Audit CLI'],
  ['src/cli/diff.js', 'Revision diff CLI'],

  ['src/agents/packet.js', 'Evidence packets'],
  ['src/agents/schema.js', 'Agent wire contracts'],
  ['src/agents/validate.js', 'Agent policy checks'],
  ['src/agents/prompts.js', 'Agent prompts'],
  ['src/agents/template.js', 'Template control'],
  ['src/agents/provider.js', 'Provider resolution'],
  ['src/agents/review.js', 'Agent orchestration'],
  ['src/llm.js', 'Provider client'],

  ['eval/run.js', 'Paper eval harness'],
  ['eval/set.json', 'Paper eval set'],
  ['eval/boundaries.js', 'Boundary specification runner'],
  ['eval/boundaries.json', 'Formal boundary cases'],
  ['eval/extraction.js', 'Extraction coverage harness'],
  ['eval/extraction.json', 'Extraction coverage config'],
  ['eval/statcheck-eval.js', 'Statement eval harness'],
  ['eval/ablation.js', 'Ablation harness'],
  ['eval/metrics.js', 'Metrics'],
  ['eval/oracle.js', 'Finding matcher'],
  ['eval/labels/statcheck-curated.json', 'Statement labels'],
  ['eval/labels/README.md', 'Statement label provenance'],
  ['eval/fixtures/apa-planted.md', 'Planted-defect fixture'],
  ['eval/fixtures/apa-clean.md', 'Clean control fixture'],
  ['eval/fixtures/extraction/manuscript.md', 'Markdown extraction fixture'],
  ['eval/fixtures/extraction/manuscript.tex', 'LaTeX extraction fixture'],
  ['eval/fixtures/extraction/manuscript.pdf', 'PDF extraction fixture'],
];

const MIN_NODE_MAJOR = 18;

async function validate() {
  console.log(chalk.bold('\nProofCritic - Validation\n'));
  let passed = 0;
  const missing = [];

  for (const [filePath, label] of REQUIRED) {
    if (await fs.pathExists(path.join(ROOT, filePath))) {
      console.log(chalk.green('  ok  ') + chalk.dim(filePath.padEnd(42)) + label);
      passed++;
    } else {
      console.log(chalk.red('  x   ') + filePath.padEnd(42) + chalk.red(label + ' - MISSING'));
      missing.push(filePath);
    }
  }

  console.log('\n' + chalk.bold('  Environment:'));

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeOk = nodeMajor >= MIN_NODE_MAJOR;
  console.log((nodeOk ? chalk.green('  ok  ') : chalk.red('  x   ')) +
    `Node ${process.versions.node}` + (nodeOk ? '' : chalk.red(` - need >= ${MIN_NODE_MAJOR}`)));

  const provider = envProvider();
  console.log((provider.available ? chalk.green('  ok  ') : chalk.yellow('  !   ')) +
    `Agent model: ${provider.available ? provider.name + ' configured' : 'not configured (optional)'}`);

  const hasPaper = await Promise.any(
    ['paper.md', 'paper.txt', 'manuscript.md', 'manuscript.txt']
      .map(f => fs.pathExists(path.join(ROOT, f)).then(exists => {
        if (!exists) throw new Error('missing');
        return f;
      }))
  ).catch(() => null);
  console.log((hasPaper ? chalk.green('  ok  ') : chalk.yellow('  !   ')) +
    (hasPaper ? `Sample paper: ${hasPaper}` : 'No sample paper - pass a file or arXiv id to audit'));

  console.log('\n  ' + '-'.repeat(44));
  const failed = missing.length > 0 || !nodeOk;
  if (failed) {
    console.log(chalk.red(`  ${missing.length} file(s) missing or Node too old.`));
    console.log('');
    process.exit(1);
  }

  console.log(chalk.green.bold(`  All ${passed} file checks passed.`));
  if (!provider.available) {
    console.log(chalk.dim('  The deterministic engine needs no model. Set a provider key only for'));
    console.log(chalk.dim('  the optional interpretation / cross-examination layer.'));
  }
  console.log('');
}

validate().catch(err => {
  console.error(chalk.red('Error: ') + err.message);
  process.exit(1);
});
