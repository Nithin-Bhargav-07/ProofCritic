#!/usr/bin/env node

/**
 * Revision diff CLI.
 *
 *   node src/cli/diff.js data/proofcritic.db paper-md 1 2
 *   node src/cli/diff.js data/proofcritic.db paper-md 1 2 --json
 *
 * Findings are compared by rule and normalised evidence, not by character
 * offsets. Run the auditor twice with the same `--id` and different
 * `--version` values to populate the store.
 */

import chalk from 'chalk';
import { openStore } from '../store.js';
import { diffFindings, describeFinding } from '../diff.js';

function printGroup(label, findings, colour) {
  console.log(`  ${colour(label)} (${findings.length})`);
  if (findings.length === 0) {
    console.log(chalk.dim('    none'));
    return;
  }
  for (const finding of findings) {
    const quote = describeFinding(finding).replace(/\s+/g, ' ').trim();
    const truncated = quote.length > 100 ? `${quote.slice(0, 99)}…` : quote;
    console.log(`    ${finding.ruleId.padEnd(18)} ${truncated}`);
  }
}

function main() {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const failOnNew = args.includes('--fail-on-new');
  const positional = args.filter(arg => !arg.startsWith('--'));

  if (positional.length !== 4) {
    console.error('usage: node src/cli/diff.js <db> <paperId> <beforeVersion> <afterVersion> [--json] [--fail-on-new]');
    process.exit(1);
  }

  const [dbFile, paperId, beforeRaw, afterRaw] = positional;
  const beforeVersion = Number(beforeRaw);
  const afterVersion = Number(afterRaw);
  if (!Number.isInteger(beforeVersion) || !Number.isInteger(afterVersion) || beforeVersion < 1 || afterVersion < 1) {
    console.error('versions must be positive integers');
    process.exit(1);
  }

  const store = openStore(dbFile);
  try {
    const beforePaper = store.getPaper(paperId, beforeVersion);
    const afterPaper = store.getPaper(paperId, afterVersion);
    if (!beforePaper) throw new Error(`no stored paper "${paperId}" at version ${beforeVersion}`);
    if (!afterPaper) throw new Error(`no stored paper "${paperId}" at version ${afterVersion}`);

    const before = store.listFindings({ paperId, version: beforeVersion });
    const after = store.listFindings({ paperId, version: afterVersion });
    const diff = diffFindings(before, after);

    if (asJson) {
      console.log(JSON.stringify({
        paperId,
        before: { version: beforeVersion, title: beforePaper.title, findings: before.length },
        after: { version: afterVersion, title: afterPaper.title, findings: after.length },
        resolved: diff.resolved.map(f => ({ ruleId: f.ruleId, evidence: describeFinding(f) })),
        introduced: diff.introduced.map(f => ({ ruleId: f.ruleId, evidence: describeFinding(f) })),
        persisting: diff.persisting.map(p => ({
          ruleId: p.after.ruleId,
          evidence: describeFinding(p.after),
        })),
        summary: diff.summary,
      }, null, 2));
    } else {
      console.log('');
      console.log(chalk.bold('  ProofCritic  ') + chalk.dim('revision diff'));
      console.log(`  paper  : ${paperId}${afterPaper.title ? ` — ${afterPaper.title}` : ''}`);
      console.log(`  before : v${beforeVersion} (${before.length} findings)`);
      console.log(`  after  : v${afterVersion} (${after.length} findings)`);
      console.log('');
      printGroup('resolved', diff.resolved, chalk.green);
      console.log('');
      printGroup('introduced', diff.introduced, chalk.red);
      console.log('');
      printGroup('persisting', diff.persisting.map(p => p.after), chalk.dim);
      console.log('');
      console.log(chalk.dim('  Matching is by ruleId and normalised reported evidence; span offsets are ignored.'));
      console.log('');
    }

    if (failOnNew && diff.introduced.length > 0) process.exitCode = 1;
  } finally {
    store.close();
  }
}

try {
  main();
} catch (err) {
  console.error(chalk.red(`\n  diff failed: ${err.message}\n`));
  process.exit(1);
}
