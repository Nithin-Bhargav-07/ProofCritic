import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, tryParse } from '../src/schema.js';

const validFinding = () => ({
  id: 'f1',
  paperId: 'p1',
  version: 1,
  ruleId: 'STATCHECK',
  layer: 'deterministic',
  category: 'statistics',
  severity: 'major',
  status: 'verified',
  span: { quote: 'p = .03' },
  createdAt: '2026-01-01T00:00:00.000Z',
});

test('accepts a valid finding and applies defaults', () => {
  const parsed = parse('finding', validFinding());
  assert.deepEqual(parsed.evidence, []);
  assert.equal(parsed.version, 1);
});

test('allows findings without a span (absence-style findings)', () => {
  const f = validFinding();
  delete f.span;
  assert.doesNotThrow(() => parse('finding', f));
});

test('rejects an unknown severity and names the path', () => {
  const f = { ...validFinding(), severity: 'catastrophic' };
  assert.throws(() => parse('finding', f), /severity/);
});

test('rejects a missing ruleId', () => {
  const f = validFinding();
  delete f.ruleId;
  assert.throws(() => parse('finding', f), /ruleId/);
});

test('rejects an empty span quote', () => {
  const f = { ...validFinding(), span: { quote: '' } };
  assert.throws(() => parse('finding', f), /span\.quote/);
});

test('tryParse returns an error instead of throwing', () => {
  const result = tryParse('finding', { id: 'x' });
  assert.equal(result.ok, false);
  assert.match(result.error, /paperId/);
});

test('unknown schema kind is reported clearly', () => {
  assert.throws(() => parse('widget', {}), /Unknown schema/);
});

test('check results constrain outcome to the three known states', () => {
  assert.doesNotThrow(() => parse('checkResult', { ruleId: 'GRIM', outcome: 'undecidable' }));
  assert.throws(() => parse('checkResult', { ruleId: 'GRIM', outcome: 'maybe' }), /outcome/);
});

test('paper records default to empty sections and references', () => {
  const paper = parse('paper', {
    id: 'p1',
    source: 'text',
    sourceRef: 'paper.md',
    text: 'hello',
    ingestedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.deepEqual(paper.sections, []);
  assert.deepEqual(paper.references, []);
  assert.equal(paper.version, 1);
});
