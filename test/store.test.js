import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../src/store.js';

const paper = () => ({
  id: 'p1',
  source: 'text',
  sourceRef: 'paper.md',
  version: 1,
  title: 'A Study',
  text: 'We surveyed 120 students. t(28) = 1.05, p = .03.',
  sections: [{ id: 'methods', title: 'Methods', text: 'We surveyed', start: 0, end: 12 }],
  references: [{ key: 'ref1', raw: 'Smith 2019', year: 2019 }],
  ingestedAt: '2026-01-01T00:00:00.000Z',
});

const finding = (id, overrides = {}) => ({
  id,
  paperId: 'p1',
  version: 1,
  ruleId: 'STATCHECK',
  layer: 'deterministic',
  category: 'statistics',
  severity: 'major',
  status: 'verified',
  span: { quote: 'p = .03', start: 40, end: 46 },
  evidence: [{ source: 'deterministic', outcome: 'inconsistent' }],
  createdAt: '2026-01-01T00:00:00.000Z',
  ...overrides,
});

test('round-trips a paper with sections and references intact', () => {
  const store = openStore();
  store.upsertPaper(paper());
  const loaded = store.getPaper('p1', 1);
  assert.equal(loaded.title, 'A Study');
  assert.equal(loaded.sections[0].id, 'methods');
  assert.equal(loaded.references[0].year, 2019);
  store.close();
});

test('inserts findings and lists them filtered by layer', () => {
  const store = openStore();
  store.insertFinding(finding('f1'));
  store.insertFinding(finding('f2', { layer: 'agent', status: 'unverified' }));

  assert.equal(store.listFindings({ paperId: 'p1', version: 1 }).length, 2);
  assert.equal(store.listFindings({ paperId: 'p1', version: 1, layer: 'agent' }).length, 1);
  assert.equal(store.listFindings({ paperId: 'p1', version: 1, status: 'verified' }).length, 1);
  store.close();
});

test('preserves span offsets and evidence through serialisation', () => {
  const store = openStore();
  store.insertFinding(finding('f1'));
  const [loaded] = store.listFindings({ paperId: 'p1' });
  assert.equal(loaded.span.start, 40);
  assert.equal(loaded.span.end, 46);
  assert.equal(loaded.evidence[0].outcome, 'inconsistent');
  store.close();
});

test('counts findings by severity', () => {
  const store = openStore();
  store.insertFinding(finding('f1', { severity: 'major' }));
  store.insertFinding(finding('f2', { severity: 'major' }));
  store.insertFinding(finding('f3', { severity: 'fatal', ruleId: 'GRIM' }));
  assert.deepEqual(store.severityCounts({ paperId: 'p1', version: 1 }), { major: 2, fatal: 1 });
  store.close();
});

test('rejects an invalid finding at insertion time', () => {
  const store = openStore();
  assert.throws(() => store.insertFinding({ id: 'bad' }), /Invalid finding/);
  store.close();
});

test('records runs with cost and latency', () => {
  const store = openStore();
  store.insertRun({
    id: 'r1',
    paperId: 'p1',
    phase: 'phase-2',
    config: { model: 'gemini-2.5-flash' },
    startedAt: '2026-01-01T00:00:00.000Z',
    finishedAt: '2026-01-01T00:00:01.000Z',
    tokensIn: 1200,
    tokensOut: 400,
    costUsd: 0.0004,
    latencyMs: 1000,
    findingCount: 3,
    status: 'ok',
  });
  const [run] = store.listRuns('p1');
  assert.equal(run.tokens_in, 1200);
  assert.equal(run.finding_count, 3);
  store.close();
});

test('separates findings by paper version', () => {
  const store = openStore();
  store.insertFinding(finding('f1', { version: 1 }));
  store.insertFinding(finding('f2', { version: 2 }));
  assert.equal(store.listFindings({ paperId: 'p1', version: 1 }).length, 1);
  assert.equal(store.listFindings({ paperId: 'p1', version: 2 }).length, 1);
  store.close();
});
