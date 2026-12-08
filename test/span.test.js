import test from 'node:test';
import assert from 'node:assert/strict';
import { locateSpan, normalize, verifyFinding } from '../src/verify/span.js';

const SOURCE = [
  'We surveyed 120 students.',
  '',
  'Participants reporting more than six hours had lower grades,',
  't(28) = 1.05, p = .03, which we interpret as causal.',
  '',
  'The adjusted difference was 0.31 points, 95% CI [0.02, 0.61], p = .11.',
].join('\n');

test('finds an exact quote and returns real offsets', () => {
  const loc = locateSpan(SOURCE, 'p = .03');
  assert.equal(loc.found, true);
  assert.equal(SOURCE.slice(loc.start, loc.end), 'p = .03');
});

test('ignores whitespace and line-break differences', () => {
  const loc = locateSpan(SOURCE, 'lower grades,   t(28) = 1.05');
  assert.equal(loc.found, true);
  assert.match(SOURCE.slice(loc.start, loc.end), /^lower grades,/);
});

test('treats typographic quotes and dashes as ASCII equivalents', () => {
  const curly = 'The author\u2019s claim \u2014 that screen time causes harm \u2014 is strong.';
  assert.equal(normalize(curly), "the author's claim - that screen time causes harm - is strong.");
  const loc = locateSpan(curly, "author's claim - that");
  assert.equal(loc.found, true);
});

test('collapses non-breaking spaces', () => {
  const loc = locateSpan('mean\u00a0score was 2.37', 'mean score was');
  assert.equal(loc.found, true);
});

test('reports a miss rather than guessing', () => {
  const loc = locateSpan(SOURCE, 't(30) = 4.00, p = .001');
  assert.equal(loc.found, false);
  assert.equal(loc.occurrences, 0);
  assert.match(loc.reason, /not present/);
});

test('counts multiple occurrences', () => {
  const loc = locateSpan('p = .03 and later p = .03', 'p = .03');
  assert.equal(loc.found, true);
  assert.equal(loc.occurrences, 2);
});

test('rejects quotes too short to be meaningful', () => {
  const loc = locateSpan(SOURCE, 'p');
  assert.equal(loc.found, false);
  assert.match(loc.reason, /shorter than/);
});

test('prefers the occurrence inside the given section range', () => {
  const text = 'Alpha p = .03 here. Beta p = .03 there.';
  const secondStart = text.indexOf('Beta');
  const loc = locateSpan(text, 'p = .03', { preferredRange: [secondStart, text.length] });
  assert.equal(loc.found, true);
  assert.ok(loc.start > secondStart, 'should pick the occurrence after Beta');
});

test('verifyFinding promotes unverified to verified when the span exists', () => {
  const finding = {
    id: 'f1',
    paperId: 'p1',
    version: 1,
    ruleId: 'STATCHECK',
    layer: 'deterministic',
    category: 'statistics',
    severity: 'major',
    status: 'unverified',
    span: { quote: 'p = .03' },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const paper = { id: 'p1', version: 1, text: SOURCE, sections: [] };
  const { finding: verified, verified: ok, applicable } = verifyFinding(finding, paper);
  assert.equal(ok, true);
  assert.equal(applicable, true);
  assert.equal(verified.status, 'verified');
  assert.equal(typeof verified.span.start, 'number');
  assert.equal(SOURCE.slice(verified.span.start, verified.span.end), 'p = .03');
});

test('verifyFinding marks a hallucinated quote as unverified', () => {
  const finding = {
    id: 'f2',
    paperId: 'p1',
    version: 1,
    ruleId: 'STATCHECK',
    layer: 'agent',
    category: 'statistics',
    severity: 'major',
    status: 'unverified',
    span: { quote: 'the authors report a sample of 4,000 participants' },
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const paper = { id: 'p1', version: 1, text: SOURCE, sections: [] };
  const { finding: verified, verified: ok } = verifyFinding(finding, paper);
  assert.equal(ok, false);
  assert.equal(verified.status, 'unverified');
  assert.equal(verified.span.start, undefined);
});

test('verifyFinding passes absence findings through untouched', () => {
  const finding = {
    id: 'f3',
    paperId: 'p1',
    version: 1,
    ruleId: 'NO_DATA_AVAILABILITY',
    layer: 'deterministic',
    category: 'compliance',
    severity: 'minor',
    status: 'verified',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const paper = { id: 'p1', version: 1, text: SOURCE, sections: [] };
  const { verified: ok, applicable } = verifyFinding(finding, paper);
  assert.equal(ok, false);
  assert.equal(applicable, false);
});

test('normalisation is idempotent', () => {
  const once = normalize(SOURCE);
  assert.equal(normalize(once), once);
});

test('falls back to space-insensitive matching when spacing differs', () => {
  const paper = 'We report p<.05 in the text, and later p = .03.';
  const loc = locateSpan(paper, 'p < .05');
  assert.equal(loc.found, true);
  assert.equal(loc.method, 'space-insensitive');
  assert.equal(paper.slice(loc.start, loc.end), 'p<.05');
});

test('prefers strict normalised matching when it succeeds', () => {
  const loc = locateSpan('We report p < .05 here', 'p < .05');
  assert.equal(loc.method, 'normalized');
});

test('folds unicode comparisons into ASCII in loose mode', () => {
  const loc = locateSpan('the effect was p \u2264 .05 in all cases', 'p <= .05');
  assert.equal(loc.found, true);
});

test('loose matching still refuses a genuinely absent quote', () => {
  const loc = locateSpan('We report p<.05.', 't(99) = 8.00');
  assert.equal(loc.found, false);
});
