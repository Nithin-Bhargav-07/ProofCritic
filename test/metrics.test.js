import test from 'node:test';
import assert from 'node:assert/strict';
import { precisionRecallF1, cohenKappa, confusionMatrix, formatTable } from '../eval/metrics.js';
import { scoreFindings, oracleAgreement } from '../eval/oracle.js';

test('precisionRecallF1 computes exact values', () => {
  assert.deepEqual(precisionRecallF1(5, 5, 5), { precision: 0.5, recall: 0.5, f1: 0.5 });
  assert.deepEqual(precisionRecallF1(2, 0, 0), { precision: 1, recall: 1, f1: 1 });
});

test('precisionRecallF1 returns null rather than NaN when a ratio is undefined', () => {
  assert.deepEqual(precisionRecallF1(0, 0, 0), { precision: null, recall: null, f1: null });
});

test('cohenKappa is 1 for perfect agreement', () => {
  const { kappa } = cohenKappa(['a', 'b', 'a', 'b'], ['a', 'b', 'a', 'b']);
  assert.equal(kappa, 1);
});

test('cohenKappa matches a hand-computed example', () => {
  const reference = [1, 1, 1, 1, 0, 0, 0, 0, 0, 0];
  const predicted = [1, 1, 1, 0, 0, 0, 1, 1, 0, 0];
  const { kappa, observedAgreement, expectedAgreement } = cohenKappa(reference, predicted);
  assert.equal(observedAgreement, 0.7);
  assert.equal(expectedAgreement, 0.5);
  assert.ok(Math.abs(kappa - 0.4) < 1e-9, `kappa should be 0.4, got ${kappa}`);
});

test('cohenKappa handles the degenerate single-label case', () => {
  assert.equal(cohenKappa(['x', 'x'], ['x', 'x']).kappa, 1);
});

test('cohenKappa rejects mismatched lengths', () => {
  assert.throws(() => cohenKappa(['a'], ['a', 'b']), /equal-length/);
});

test('confusionMatrix counts correctly', () => {
  const { labels, table } = confusionMatrix(['a', 'a', 'b'], ['a', 'b', 'b']);
  assert.deepEqual(labels, ['a', 'b']);
  assert.equal(table.a.a, 1);
  assert.equal(table.a.b, 1);
  assert.equal(table.b.b, 1);
  assert.equal(table.b.a, 0);
});

test('scoreFindings matches on ruleId and span fragment', () => {
  const expected = [{ ruleId: 'STATCHECK', spanContains: 't(28) = 1.05' }];
  const actual = [{
    ruleId: 'STATCHECK',
    span: { quote: 'lower grades, t(28) = 1.05, p = .03' },
    evidence: [{ outcome: 'inconsistent' }],
  }];
  const score = scoreFindings(expected, actual);
  assert.equal(score.tp, 1);
  assert.equal(score.fp, 0);
  assert.equal(score.fn, 0);
  assert.equal(score.precision, 1);
});

test('scoreFindings counts a duplicate finding as a false positive', () => {
  const expected = [{ ruleId: 'STATCHECK' }];
  const actual = [
    { ruleId: 'STATCHECK', span: { quote: 'a' } },
    { ruleId: 'STATCHECK', span: { quote: 'b' } },
  ];
  const score = scoreFindings(expected, actual);
  assert.equal(score.tp, 1);
  assert.equal(score.fp, 1);
});

test('scoreFindings records misses', () => {
  const score = scoreFindings([{ ruleId: 'GRIM' }], []);
  assert.equal(score.fn, 1);
  assert.equal(score.recall, 0);
  assert.deepEqual(score.missed.map(m => m.ruleId), ['GRIM']);
});

test('scoreFindings ignores a wrong ruleId', () => {
  const score = scoreFindings([{ ruleId: 'GRIM' }], [{ ruleId: 'STATCHECK' }]);
  assert.equal(score.tp, 0);
  assert.equal(score.fp, 1);
  assert.equal(score.fn, 1);
});

test('scoreFindings reports undecidable findings separately, not as false positives', () => {
  const actual = [{
    ruleId: 'STATCHECK',
    span: { quote: 'F(1) = 1.10, p = .30' },
    evidence: [{ outcome: 'undecidable' }],
  }];
  const score = scoreFindings([], actual);
  assert.equal(score.fp, 0);
  assert.equal(score.undecided.length, 1);
  assert.equal(score.precision, null);
});

test('oracleAgreement compares per-item outcomes and reports gaps', () => {
  const ours = [
    { key: 'a', outcome: 'inconsistent' },
    { key: 'b', outcome: 'consistent' },
    { key: 'c', outcome: 'undecidable' },
  ];
  const reference = [
    { key: 'a', outcome: 'inconsistent' },
    { key: 'b', outcome: 'consistent' },
    { key: 'd', outcome: 'inconsistent' },
  ];
  const result = oracleAgreement(ours, reference);
  assert.equal(result.compared, 2);
  assert.equal(result.kappa, 1);
  assert.deepEqual(result.missingInReference, ['c']);
  assert.deepEqual(result.missingInOurs, ['d']);
});

test('formatTable renders a header and rows', () => {
  const out = formatTable([{ a: 1, b: 'x' }], [{ key: 'a', header: 'A' }, { key: 'b', header: 'B' }]);
  assert.match(out, /A\s+B/);
  assert.match(out, /1\s+x/);
});
