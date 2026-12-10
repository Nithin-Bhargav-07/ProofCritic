#!/usr/bin/env node

/**
 * Interpretation ablation.
 *
 * Two arms interpret the same deterministic findings through the same
 * guardrails:
 *
 *   template — a fixed, non-LLM interpreter (the control)
 *   agent    — the configured model, if a provider is available
 *
 * This measures what the agent layer can and cannot change. Detection is not
 * one of the things it can change: the orchestrator returns assessments, not
 * findings, so the finding set is identical in every arm by construction.
 *
 * What this harness cannot measure is whether a model's interpretation is more
 * useful to a human than the template's. That needs reader ratings, and until
 * those exist the answer is "not measured", not a made-up score.
 */

import 'dotenv/config';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPipeline } from '../src/pipeline.js';
import { deriveSections } from '../src/ingest/text.js';
import { runAgentReview } from '../src/agents/review.js';
import { templateProvider } from '../src/agents/template.js';
import { envProvider } from '../src/agents/provider.js';
import { formatTable } from './metrics.js';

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

async function main() {
  const asJson = process.argv.includes('--json');
  const set = JSON.parse(await fs.readFile(SET_PATH, 'utf8'));
  const agentProvider = envProvider();

  const arms = [
    { id: 'template', provider: templateProvider },
    {
      id: 'agent',
      provider: agentProvider,
      unavailableReason: agentProvider.available ? null : agentProvider.reason,
    },
  ];

  const rows = [];
  const totals = new Map(arms.map(arm => [arm.id, {
    accepted: 0, contested: 0, rejected: 0, errors: 0, unverifiedQuotes: 0, inventedIds: 0,
  }]));

  for (const caseSpec of set.cases) {
    const paper = await loadPaper(caseSpec);
    const { findings, errors: checkErrors } = await runPipeline({ paper });
    const row = {
      caseId: caseSpec.id,
      findings: findings.length,
      checkErrors: checkErrors.length,
    };

    for (const arm of arms) {
      if (arm.unavailableReason) {
        row[arm.id] = 'not run';
        continue;
      }

      const result = await runAgentReview({ paper, findings, provider: arm.provider });
      const tally = totals.get(arm.id);
      tally.accepted += result.stats.accepted;
      tally.contested += result.stats.contested;
      tally.rejected += result.stats.rejected;
      tally.errors += result.stats.errors;
      for (const rejection of result.rejected) {
        const reason = rejection.reason ?? '';
        if (/not present in the paper/.test(reason)) tally.unverifiedQuotes++;
        if (/unknown evidenceId/.test(reason)) tally.inventedIds++;
      }

      row[arm.id] = result.stats.accepted;
      row[`${arm.id}Rejected`] = result.stats.rejected;
      row[`${arm.id}Contested`] = result.stats.contested;
    }

    rows.push(row);
  }

  const summary = {
    set: { version: set.version, cases: set.cases.length },
    arms: arms.map(arm => ({
      id: arm.id,
      available: !arm.unavailableReason,
      reason: arm.unavailableReason ?? null,
      ...totals.get(arm.id),
    })),
    // The agent layer has no channel for adding findings, so this is a design
    // invariant, not an empirical measurement.
    detectionDelta: { template: 0, agent: 0 },
    qualityDelta: 'not measured: requires human usefulness ratings',
    rows,
  };

  if (asJson) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.log('\nProofCritic interpretation ablation');
  console.log(`  set        : ${path.relative(process.cwd(), SET_PATH)}`);
  console.log(`  cases      : ${set.cases.length}`);
  console.log(`  guardrails : schema + evidenceId + quote verification + undecidable policy`);
  console.log('');

  console.log(formatTable(rows, [
    { key: 'caseId', header: 'case' },
    { key: 'findings', header: 'findings' },
    { key: 'template', header: 'template ok' },
    { key: 'templateRejected', header: 'rej' },
    { key: 'agent', header: 'agent ok' },
    { key: 'agentRejected', header: 'rej' },
  ]));

  console.log('');
  for (const arm of summary.arms) {
    if (!arm.available) {
      console.log(`  ${arm.id.padEnd(8)} : not run — ${arm.reason}`);
      continue;
    }
    console.log(`  ${arm.id.padEnd(8)} : accepted=${arm.accepted} contested=${arm.contested}` +
      ` rejected=${arm.rejected} errors=${arm.errors}`);
  }

  console.log('');
  console.log('  detection delta        : 0 findings (agents cannot author findings)');
  console.log('  unverified quotes kept : 0 (enforced; rejected before acceptance)');
  console.log('  invented evidence ids   : 0 (enforced; rejected before acceptance)');
  console.log('  interpretation quality  : not measured — needs human usefulness ratings');
  console.log('');
}

main().catch(err => {
  console.error(`\n  ablation failed: ${err.message}\n`);
  process.exit(1);
});
