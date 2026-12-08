import path from 'path';

/**
 * Single source of truth for the review panel.
 *
 * Adding a reviewer means adding one entry here plus its `agents/<id>/`
 * definition and `skills/<skill>/` file. Nothing else in the codebase
 * enumerates the panel.
 */

export const ORCHESTRATOR = {
  id: 'scholar-mind',
  label: 'ScholarMind',
  role: 'Editorial synthesis',
  dir: '.',
  synthesizeSkill: 'synthesize-report',
};

export const PANEL = [
  {
    id: 'dr-rigor',
    label: 'Dr. Rigor',
    role: 'Statistical and methodological review',
    color: 'red',
    skill: 'statistical-review',
    briefKey: 'drRigor',
    fallbackBrief:
      'Focus on sample size, statistical tests, effect sizes, and confidence intervals.',
  },
  {
    id: 'prof-factcheck',
    label: 'Prof. Factcheck',
    role: 'Domain and citation review',
    color: 'blue',
    skill: 'fact-check',
    briefKey: 'profFactcheck',
    fallbackBrief:
      'Focus on citation accuracy, missing literature, and logical gaps.',
  },
  {
    id: 'ms-clarity',
    label: 'Ms. Clarity',
    role: 'Writing and structure review',
    color: 'magenta',
    skill: 'writing-review',
    briefKey: 'msClarity',
    fallbackBrief:
      'Focus on abstract completeness, structure, paragraph discipline, and figure captions.',
  },
];

/** Directory holding a panel member's SOUL.md and RULES.md. */
export function agentDir(root, agent) {
  return agent.dir ? path.join(root, agent.dir) : path.join(root, 'agents', agent.id);
}

/** Path to a skill definition. */
export function skillPath(root, skill) {
  return path.join(root, 'skills', skill, 'SKILL.md');
}

/** Default briefs keyed by JSON field, used when the orchestrator call fails. */
export function fallbackBriefs() {
  return Object.fromEntries(PANEL.map(a => [a.briefKey, a.fallbackBrief]));
}
