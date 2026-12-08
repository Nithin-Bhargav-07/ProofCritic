import test from 'node:test';
import assert from 'node:assert/strict';
import { runPipeline } from '../src/pipeline.js';

const paper = () => ({
  id: 'p1',
  source: 'text',
  sourceRef: 'paper.md',
  version: 1,
  text: 'We surveyed 120 students. t(28) = 1.05, p = .03.',
  sections: [],
  references: [],
  ingestedAt: '2026-01-01T00:00:00.000Z',
});

const fixedNow = () => '2026-01-01T00:00:00.000Z';

test('maps a check result to a verified finding', async () => {
  const check = () => [{
    ruleId: 'STATCHECK',
    outcome: 'inconsistent',
    severity: 'major',
    reported: 't(28) = 1.05, p = .03',
    recomputed: 'p = .30',
    span: { quote: 't(28) = 1.05' },
  }];

  const { findings, errors } = await runPipeline({ paper: paper(), checks: [check], now: fixedNow });
  assert.deepEqual(errors, []);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].status, 'verified');
  assert.equal(findings[0].layer, 'deterministic');
  assert.equal(typeof findings[0].span.start, 'number');
});

test('a hallucinated span downgrades the finding to unverified', async () => {
  const check = () => [{ ruleId: 'STATCHECK', outcome: 'inconsistent', span: { quote: 'n = 4000 participants' } }];
  const { findings } = await runPipeline({ paper: paper(), checks: [check], now: fixedNow });
  assert.equal(findings[0].status, 'unverified');
  assert.match(findings[0].explanation, /span unverified/);
});

test('absence findings need no span and stay verified', async () => {
  const check = () => [{
    ruleId: 'NO_DATA_AVAILABILITY',
    outcome: 'inconsistent',
    category: 'compliance',
    severity: 'minor',
  }];
  const { findings } = await runPipeline({ paper: paper(), checks: [check], now: fixedNow });
  assert.equal(findings[0].span, undefined);
  assert.equal(findings[0].status, 'verified');
});

test('an invalid check result is reported, not silently dropped', async () => {
  const check = () => [{ ruleId: 'BROKEN', outcome: 'probably' }];
  const { findings, errors } = await runPipeline({ paper: paper(), checks: [check], now: fixedNow });
  assert.equal(findings.length, 0);
  assert.equal(errors.length, 1);
  assert.match(errors[0].error, /invalid CheckResult/);
});

test('a throwing check does not take down the run', async () => {
  const boom = () => { throw new Error('exploded'); };
  const ok = () => [{ ruleId: 'OK', outcome: 'consistent' }];
  const { findings, errors } = await runPipeline({ paper: paper(), checks: [boom, ok], now: fixedNow });
  assert.equal(findings.length, 1);
  assert.equal(errors[0].error, 'exploded');
});

test('runs with zero checks return empty results', async () => {
  const { findings, errors } = await runPipeline({ paper: paper(), checks: [] });
  assert.deepEqual(findings, []);
  assert.deepEqual(errors, []);
});
