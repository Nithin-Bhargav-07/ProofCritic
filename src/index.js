#!/usr/bin/env node

import 'dotenv/config';
import fs from 'fs-extra';
import path from 'path';
import chalk from 'chalk';
import { fileURLToPath } from 'url';
import { ORCHESTRATOR, PANEL, agentDir, skillPath, fallbackBriefs } from './panel.js';
import { loadAgent } from './loader.js';
import { runReviewer } from './reviewer.js';
import { synthesizeReport } from './synthesizer.js';
import { updateMemory } from './memory.js';
import { findPaper, extractTitle } from './utils.js';
import { chat, getProviderInfo, checkApiKey } from './llm.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function main() {
  const provider = getProviderInfo();
  const { ok, keyName } = checkApiKey();

  console.log(chalk.bold('\n  ScholarMind v1.0.0'));
  console.log(chalk.bold('  AI Peer Review Panel\n'));

  console.log(
    chalk.dim('  Provider : ') + chalk.cyan(provider.name) +
    (provider.free ? chalk.green(' (free)') : chalk.yellow(' (paid)')) +
    (provider.note ? chalk.dim(`  ·  ${provider.note}`) : '')
  );
  console.log(chalk.dim('  Model    : ') + chalk.cyan(provider.model) + '\n');

  if (!ok) {
    console.error(chalk.red(`x  ${keyName} is not set.\n`));
    console.error('  Copy .env.example to .env and fill in your key:\n');
    console.error(chalk.cyan(`  ${keyName}=your-key-here\n`));
    if (keyName === 'GEMINI_API_KEY') {
      console.error('  Get a free key at: ' + chalk.underline('https://aistudio.google.com/app/apikey'));
    } else if (keyName === 'GROQ_API_KEY') {
      console.error('  Get a free key at: ' + chalk.underline('https://console.groq.com'));
    }
    console.error('\n  Change provider: add  SCHOLAR_PROVIDER=gemini  to your .env\n');
    process.exit(1);
  }

  const paperPath = await findPaper(ROOT);
  if (!paperPath) {
    console.log(chalk.yellow('No paper found.\n'));
    console.log('  Add your manuscript as: ' + chalk.cyan('paper.md') + ' in the project root.');
    console.log('  Then run: ' + chalk.cyan('npm run review') + '\n');
    process.exit(0);
  }

  const paperContent = await fs.readFile(paperPath, 'utf8');
  const paperTitle = extractTitle(paperContent, paperPath);
  console.log(chalk.green('ok  Paper : ') + chalk.bold(paperTitle) + '\n');

  const [orchestrator, ...reviewerConfigs] = await Promise.all([
    loadAgent(agentDir(ROOT, ORCHESTRATOR)),
    ...PANEL.map(agent => loadAgent(agentDir(ROOT, agent))),
  ]);
  const configFor = Object.fromEntries(PANEL.map((agent, i) => [agent.id, reviewerConfigs[i]]));

  const memory = await fs.readFile(path.join(ROOT, 'memory', 'patterns.md'), 'utf8');
  const knowledge = await fs.readFile(path.join(ROOT, 'knowledge', 'review-standards.md'), 'utf8');

  console.log(chalk.bold('ScholarMind') + ' is briefing the panel...\n');
  const briefs = await writeBriefs(orchestrator, paperContent, paperTitle, memory);

  console.log('Dispatching reviewers in parallel:\n');

  const reports = await Promise.all(
    PANEL.map(agent => runReviewer({
      agent: configFor[agent.id],
      skillPath: skillPath(ROOT, agent.skill),
      paper: paperContent,
      brief: briefs[agent.briefKey] ?? agent.fallbackBrief,
      knowledge,
      label: agent.label,
      color: chalk[agent.color],
    }))
  );

  console.log('\n' + chalk.bold('ScholarMind') + ' is synthesizing the final report...');
  const synthSkill = await fs.readFile(
    skillPath(ROOT, ORCHESTRATOR.synthesizeSkill), 'utf8'
  );
  const { report, verdict } = await synthesizeReport({
    agent: orchestrator,
    skill: synthSkill,
    paperTitle,
    reviews: PANEL.map((agent, i) => ({ agent, report: reports[i] })),
  });

  await fs.ensureDir(path.join(ROOT, 'reviews'));
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const reportPath = path.join(ROOT, 'reviews', `review-${ts}.md`);
  await fs.writeFile(reportPath, report, 'utf8');

  await updateMemory(ROOT, paperTitle, verdict, reports);
  await fs.ensureDir(path.join(ROOT, 'memory', 'past-reviews'));
  await fs.copy(paperPath, path.join(ROOT, 'memory', 'past-reviews', `${ts}-paper.md`));

  const vc = { ACCEPT: chalk.green, 'MINOR REVISION': chalk.yellow, 'MAJOR REVISION': chalk.red, REJECT: chalk.bgRed.white }[verdict] || chalk.white;

  console.log(chalk.bold('\n  Review Complete'));
  console.log('  Paper   : ' + chalk.bold(paperTitle));
  console.log('  Verdict : ' + vc.bold(verdict));
  console.log('  Report  : ' + chalk.cyan(reportPath));
  console.log('\n  Panel signed off:');
  for (const agent of PANEL) {
    console.log('    ' + chalk.green('ok') + '  ' + agent.label);
  }
  console.log('');
}

async function writeBriefs(orchestrator, paper, title, memory) {
  const roster = PANEL
    .map(a => `- ${a.label} (${a.role}) -> JSON key "${a.briefKey}"`)
    .join('\n');
  const shape = JSON.stringify(Object.fromEntries(PANEL.map(a => [a.briefKey, '...'])));

  const system = `${orchestrator.soul}\n\nYou are briefing your reviewers before they begin. Be specific to what you see in this paper.`;
  const user = `Paper title: ${title}

Paper preview (first 2000 chars):
${paper.slice(0, 2000)}

Past review patterns:
${memory}

Reviewers and the JSON key each one must be assigned:
${roster}

Write a 2-sentence brief for each reviewer telling them what to specifically watch for in THIS paper.
Respond ONLY in this exact JSON, no other text:
${shape}`;

  try {
    const raw = await chat({ system, user, maxTokens: 350 });
    const json = raw.match(/\{[\s\S]*\}/)?.[0];
    const briefs = JSON.parse(json);
    for (const agent of PANEL) {
      console.log(chalk.dim(`  ${agent.label.padEnd(16)}: `) + (briefs[agent.briefKey] ?? ''));
    }
    console.log('');
    return { ...fallbackBriefs(), ...briefs };
  } catch {
    return fallbackBriefs();
  }
}

main().catch(err => {
  console.error(chalk.red('\n  Error: ') + err.message);
  process.exit(1);
});
