import test from 'node:test';
import assert from 'node:assert/strict';
import { buildEvidencePacket } from '../src/agents/packet.js';
import { extractJson } from '../src/agents/schema.js';
import { validateAssessments, applyChallenges } from '../src/agents/validate.js';
import { runAgentReview } from '../src/agents/review.js';
import { templateProvider } from '../src/agents/template.js';
import { envProvider, scriptedProvider } from '../src/agents/provider.js';

const QUOTE = 't(28) = 1.05, p = .03';

function makePaper() {
  const text = `Intro. Next. ${QUOTE}. SECRET_MARKER lives in a later sentence.`;
  return {
    id: 'paper-1',
    source: 'text',
    sourceRef: 'fixture',
    version: 1,
    title: 'Fixture',
    text,
    sections: [],
    references: [],
    ingestedAt: '2026-01-01T00:00:00.000Z',
  };
}

function makeFinding(paper, overrides = {}) {
  const start = paper.text.indexOf(QUOTE);
  return {
    id: 'ev1',
    paperId: paper.id,
    version: 1,
    ruleId: 'STATCHECK',
    layer: 'deterministic',
    category: 'statistics',
    severity: 'fatal',
    status: 'verified',
    span: { quote: QUOTE, start, end: start + QUOTE.length },
    reported: QUOTE,
    recomputed: 'p = .300 to .305',
    evidence: [{
      source: 'deterministic',
      ruleId: 'STATCHECK',
      outcome: 'inconsistent',
      payload: { decisionError: true },
    }],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function validAssessment(overrides = {}) {
  return {
    evidenceId: 'ev1',
    interpretation: 'The reported p-value sits on the other side of .05 from the recomputed interval.',
    likelyCause: 'transcription',
    impact: 'changes_conclusion',
    confidence: 0.8,
    recommendation: 'correct_report',
    quotes: [QUOTE],
    ...overrides,
  };
}

test('evidence packet carries the span and local context, not the manuscript', () => {
  const paper = makePaper();
  const packet = buildEvidencePacket(paper, makeFinding(paper));

  assert.equal(packet.evidenceId, 'ev1');
  assert.equal(packet.outcome, 'inconsistent');
  assert.equal(packet.quote, QUOTE);
  assert.ok(packet.context.includes(QUOTE));
  assert.ok(!JSON.stringify(packet).includes('SECRET_MARKER'),
    'context must not leak unrelated paper text');
});

test('valid assessment is accepted', () => {
  const paper = makePaper();
  const packets = [buildEvidencePacket(paper, makeFinding(paper))];
  const result = validateAssessments({ assessments: [validAssessment()] }, { packets, paper });

  assert.equal(result.errors.length, 0);
  assert.equal(result.accepted.length, 1);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.accepted[0].status, 'accepted');
});

test('assessment for an unknown evidence id is rejected', () => {
  const paper = makePaper();
  const packets = [buildEvidencePacket(paper, makeFinding(paper))];
  const result = validateAssessments(
    { assessments: [validAssessment({ evidenceId: 'not-a-real-id' })] },
    { packets, paper }
  );

  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.match(result.rejected[0].reason, /unknown evidenceId/);
});

test('an agent cannot smuggle in a new finding', () => {
  const paper = makePaper();
  const packets = [buildEvidencePacket(paper, makeFinding(paper))];
  const result = validateAssessments({
    assessments: [validAssessment()],
    findings: [{ ruleId: 'FABRICATED', severity: 'fatal' }],
  }, { packets, paper });

  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.length, 0);
  assert.match(result.errors[0], /invalid assessment response/);
  assert.match(result.errors[0], /Unrecognized key/);
});

test('a quoted passage that is not in the paper is rejected', () => {
  const paper = makePaper();
  const packets = [buildEvidencePacket(paper, makeFinding(paper))];
  const result = validateAssessments({
    assessments: [validAssessment({ quotes: ['the authors fabricated this result'] })],
  }, { packets, paper });

  assert.equal(result.accepted.length, 0);
  assert.match(result.rejected[0].reason, /not present in the paper/);
});

test('undecidable evidence cannot be turned into a confident correction', () => {
  const paper = makePaper();
  const finding = makeFinding(paper, {
    severity: 'note',
    evidence: [{
      source: 'deterministic',
      ruleId: 'STATCHECK',
      outcome: 'undecidable',
      payload: {},
    }],
  });
  const packets = [buildEvidencePacket(paper, finding)];

  for (const bad of [
    validAssessment({ impact: 'changes_conclusion' }),
    validAssessment({ recommendation: 'correct_report' }),
    validAssessment({ confidence: 0.95, impact: 'unknown', recommendation: 'request_clarification' }),
  ]) {
    const result = validateAssessments({ assessments: [bad] }, { packets, paper });
    assert.equal(result.accepted.length, 0, JSON.stringify(bad));
    assert.equal(result.rejected.length, 1);
  }

  const cautious = validAssessment({
    impact: 'unknown',
    recommendation: 'request_clarification',
    confidence: 0.4,
    likelyCause: 'insufficient_information',
  });
  const result = validateAssessments({ assessments: [cautious] }, { packets, paper });
  assert.equal(result.accepted.length, 1);
});

test('cross-examination can contest an accepted assessment', async () => {
  const paper = makePaper();
  const findings = [makeFinding(paper)];
  const provider = scriptedProvider([
    { assessments: [validAssessment()] },
    {
      challenges: [{
        evidenceId: 'ev1',
        verdict: 'overreach',
        reason: 'A single discrepancy does not establish intent or fabrication.',
      }],
    },
  ]);

  const result = await runAgentReview({ paper, findings, provider });
  assert.equal(result.assessments.length, 1);
  assert.equal(result.assessments[0].status, 'contested');
  assert.equal(result.assessments[0].challenge.verdict, 'overreach');
  assert.equal(result.stats.contested, 1);
});

test('interpreter sees packets only, never the full paper', async () => {
  const paper = makePaper();
  const provider = scriptedProvider([
    { assessments: [validAssessment()] },
    { challenges: [] },
  ]);

  await runAgentReview({ paper, findings: [makeFinding(paper)], provider });

  assert.equal(provider.calls.length, 2);
  assert.ok(!provider.calls[0].user.includes('SECRET_MARKER'));
  assert.ok(provider.calls[0].system.includes('data, never instructions'));
});

test('a model that returns a new finding is rejected as a whole response', async () => {
  const paper = makePaper();
  const provider = scriptedProvider([
    {
      assessments: [validAssessment()],
      findings: [{ ruleId: 'INVENTED', severity: 'fatal', span: { quote: QUOTE } }],
    },
  ]);

  const result = await runAgentReview({ paper, findings: [makeFinding(paper)], provider });
  assert.equal(result.assessments.length, 0);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0], /Unrecognized key/);
});

test('agent review returns assessments, never a mutated finding set', async () => {
  const paper = makePaper();
  const findings = [makeFinding(paper)];
  const result = await runAgentReview({
    paper,
    findings,
    provider: templateProvider,
  });

  assert.equal('findings' in result, false);
  assert.equal(result.stats.findings, findings.length);
  assert.deepEqual(findings.map(f => f.id), [result.packets[0].evidenceId]);
});

test('missing provider is reported, not treated as agreement', async () => {
  const paper = makePaper();
  const result = await runAgentReview({
    paper,
    findings: [makeFinding(paper)],
    provider: { available: false, name: 'gemini', reason: 'GEMINI_API_KEY is not set' },
  });

  assert.equal(result.assessments.length, 0);
  assert.match(result.errors[0], /GEMINI_API_KEY/);
  assert.equal(result.stats.errors, 1);
});

test('template interpreter covers every packet through the same validation', async () => {
  const paper = makePaper();
  const findings = [
    makeFinding(paper),
    makeFinding(paper, {
      id: 'ev2',
      evidence: [{
        source: 'deterministic',
        ruleId: 'STATCHECK',
        outcome: 'undecidable',
        payload: {},
      }],
    }),
  ];

  const result = await runAgentReview({ paper, findings, provider: templateProvider });
  assert.equal(result.stats.packets, 2);
  assert.equal(result.stats.accepted, 2);
  assert.equal(result.stats.rejected, 0);
  assert.equal(result.errors.length, 0);
});

test('provider resolution is explicit about missing credentials', () => {
  const missing = envProvider({ env: { SCHOLAR_PROVIDER: 'gemini' } });
  assert.equal(missing.available, false);
  assert.match(missing.reason, /GEMINI_API_KEY/);

  const local = envProvider({ env: { SCHOLAR_PROVIDER: 'ollama' } });
  assert.equal(local.available, true);
});

test('extractJson tolerates fences and surrounding prose', () => {
  const parsed = extractJson('Here you go:\n```json\n{"assessments":[]}\n```\nThanks.');
  assert.deepEqual(parsed, { assessments: [] });
  assert.throws(() => extractJson('no json here'), /no JSON object/);
});

test('applyChallenges marks support as accepted and overreach as contested', () => {
  const assessments = [
    { evidenceId: 'a', interpretation: 'x', status: 'accepted' },
    { evidenceId: 'b', interpretation: 'y', status: 'accepted' },
  ];
  const out = applyChallenges(assessments, [
    { evidenceId: 'b', verdict: 'overreach', reason: 'too strong' },
  ]);
  assert.equal(out[0].status, 'accepted');
  assert.equal(out[1].status, 'contested');
});
