#!/usr/bin/env node

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { fileURLToPath } from 'url';
import { ORCHESTRATOR, PANEL, agentDir, skillPath } from './panel.js';
import { getProviderInfo, checkApiKey } from './llm.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const REQUIRED = [
  ['SOUL.md', 'Orchestrator identity'],
  ['RULES.md', 'Orchestrator rules'],
  ...PANEL.flatMap(agent => [
    [`agents/${agent.id}/SOUL.md`, `${agent.label} identity`],
    [`agents/${agent.id}/RULES.md`, `${agent.label} rules`],
    [`skills/${agent.skill}/SKILL.md`, `${agent.label} skill`],
  ]),
  [`skills/${ORCHESTRATOR.synthesizeSkill}/SKILL.md`, 'Synthesis skill'],
  ['knowledge/review-standards.md', 'Shared knowledge base'],
  ['memory/patterns.md', 'Pattern ledger'],
  ['src/index.js', 'CLI entry point'],
  ['src/panel.js', 'Panel registry'],
  ['src/schema.js', 'Record schemas'],
  ['src/store.js', 'Findings store'],
  ['src/pipeline.js', 'Check pipeline'],
  ['src/verify/span.js', 'Span verifier'],
  ['src/checks/stats.js', 'Distribution functions'],
  ['src/checks/scan.js', 'Statistic scanner'],
  ['src/checks/statcheck.js', 'STATCHECK rule'],
  ['src/checks/grim.js', 'GRIM rule'],
  ['src/checks/consistency.js', 'Consistency rules'],
  ['src/checks/index.js', 'Rule set'],
  ['src/ingest/latex.js', 'LaTeX converter'],
  ['src/ingest/arxiv.js', 'arXiv ingestion'],
  ['src/ingest/text.js', 'Text sectioning'],
  ['src/ingest/cli.js', 'Ingestion inspector'],
  ['src/cli/review.js', 'Deterministic audit CLI'],
  ['eval/run.js', 'Eval harness'],
  ['eval/set.json', 'Eval set'],
  ['eval/fixtures/apa-planted.md', 'Planted-defect fixture'],
  ['eval/fixtures/apa-clean.md', 'Clean control fixture'],
  ['src/llm.js', 'Provider client'],
  ['src/loader.js', 'Agent loader'],
  ['src/reviewer.js', 'Reviewer runtime'],
  ['src/synthesizer.js', 'Synthesizer runtime'],
  ['src/memory.js', 'Memory runtime'],
  ['src/utils.js', 'Utilities'],
  ['package.json', 'Node.js manifest'],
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

  const provider = getProviderInfo();
  console.log(chalk.dim('  ...  Provider: ') + chalk.cyan(provider.name) + chalk.dim(' / ') + provider.model);

  const { ok: hasKey, keyName } = checkApiKey();
  console.log((hasKey ? chalk.green('  ok  ') : chalk.yellow('  !   ')) +
    (keyName ?? 'No API key required') +
    (hasKey ? ' is set' : ' not set - copy .env.example to .env'));

  const hasPaper = await Promise.any(
    ['paper.md', 'paper.txt', 'manuscript.md', 'manuscript.txt']
      .map(f => fs.pathExists(path.join(ROOT, f)).then(exists => {
        if (!exists) throw new Error('missing');
        return f;
      }))
  ).catch(() => null);
  console.log((hasPaper ? chalk.green('  ok  ') : chalk.yellow('  !   ')) +
    (hasPaper ? `Paper: ${hasPaper}` : 'No paper found - add paper.md before running'));

  console.log('\n  ' + '-'.repeat(44));
  const failed = missing.length > 0 || !nodeOk;
  if (!failed) {
    console.log(chalk.green.bold(`  All ${passed} file checks passed.`));
    if (!hasKey) {
      console.log(chalk.yellow('  Set your API key in .env before running the panel.'));
    } else if (!hasPaper) {
      console.log(chalk.yellow('  Add paper.md, then run: ') + chalk.cyan('npm run review'));
    } else {
      console.log('  Run: ' + chalk.cyan('npm run review'));
    }
    console.log('');
  } else {
    console.log(chalk.red(`  ${missing.length} file(s) missing or Node too old.`));
    console.log('');
    process.exit(1);
  }
}

validate().catch(err => {
  console.error(chalk.red('Error: ') + err.message);
  process.exit(1);
});
