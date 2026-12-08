import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  normalTwoSidedP, tTwoSidedP, fUpperP, chiSquareUpperP, correlationTwoSidedP,
} from '../src/checks/stats.js';
import { scanStatistics, describeStatistic } from '../src/checks/scan.js';
import { statcheck, pValueRange, compareInterval } from '../src/checks/statcheck.js';
import { grim } from '../src/checks/grim.js';
import { nConsistency, percentSum, ciPConflict, fTIdentity } from '../src/checks/consistency.js';
import { deriveSections } from '../src/ingest/text.js';
import { runPipeline } from '../src/pipeline.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const paperOf = (text, sections = []) => ({
  id: 'p1',
  source: 'text',
  sourceRef: 'test',
  version: 1,
  text,
  sections,
  references: [],
  ingestedAt: '2026-01-01T00:00:00.000Z',
});

const markdownPaper = text => {
  const { sections, title } = deriveSections(text);
  return { ...paperOf(text, sections), title };
};

// ---------------------------------------------------------------------------
// distribution functions
// ---------------------------------------------------------------------------

test('normal tail is calibrated at 1.96', () => {
  assert.ok(Math.abs(normalTwoSidedP(1.96) - 0.05) < 1e-4);
});

test('t tail matches the textbook value at t=2, df=10', () => {
  assert.ok(Math.abs(tTwoSidedP(2, 10) - 0.0734) < 1e-4);
});

test('F with one numerator df equals t squared', () => {
  assert.ok(Math.abs(fUpperP(4, 1, 10) - tTwoSidedP(2, 10)) < 1e-9);
});

test('chi-square upper tail is calibrated at the 5% critical value', () => {
  assert.ok(Math.abs(chiSquareUpperP(3.841, 1) - 0.05) < 1e-4);
});

test('correlation p-value matches the t transform', () => {
  assert.ok(Math.abs(correlationTwoSidedP(0.5, 10) - 0.0979) < 1e-4);
});

test('degenerate inputs return NaN rather than a wrong number', () => {
  assert.ok(Number.isNaN(tTwoSidedP(2, 0)));
  assert.ok(Number.isNaN(correlationTwoSidedP(1, 10)));
  assert.ok(Number.isNaN(chiSquareUpperP(-1, 1)));
});

// ---------------------------------------------------------------------------
// scanning
// ---------------------------------------------------------------------------

test('scans the five statistic families with their degrees of freedom', () => {
  const stats = scanStatistics(
    't(28) = 1.05, p = .03; F(1, 28) = 1.10, p = .30; r(28) = .31, p = .09; '
    + 'chi^2(1) = 5.2, p = .02; z = 2.31, p = .02.'
  );
  assert.deepEqual(stats.map(s => s.type), ['t', 'F', 'r', 'chi2', 'z']);
  assert.equal(stats[0].df1, 28);
  assert.equal(stats[1].df1, 1);
  assert.equal(stats[1].df2, 28);
  assert.equal(stats[3].value, 5.2);
  assert.equal(stats[4].p.value, 0.02);
});

test('scans a signed statistic with a space after the minus sign', () => {
  const [stat] = scanStatistics('The test failed to reject (t(2) = - 0.617, p=0.600).');
  assert.equal(stat.value, -0.617);
  assert.equal(stat.p.value, 0.6);
  assert.equal(stat.df1, 2);
});

test('a statistic with no p-value is still scanned', () => {
  const [stat] = scanStatistics('The test was t(28) = 1.05 in the pilot.');
  assert.equal(stat.p, null);
  assert.equal(describeStatistic(stat), 't(28) = 1.05');
});

test('does not mistake prose numbers for statistics', () => {
  assert.deepEqual(scanStatistics('We ran 3 trials and measured 28 participants in 2020.'), []);
});

// ---------------------------------------------------------------------------
// STATCHECK
// ---------------------------------------------------------------------------

test('STATCHECK stays silent when the p-value is compatible', () => {
  assert.deepEqual(statcheck(paperOf('The effect was t(28) = 1.42, p = .17.')), []);
});

test('STATCHECK fires when the p-value cannot follow from the statistic', () => {
  const [finding] = statcheck(paperOf('We found t(28) = 1.05, p = .03 in the sample.'));
  assert.equal(finding.ruleId, 'STATCHECK');
  assert.equal(finding.outcome, 'inconsistent');
  assert.match(finding.recomputed, /\.30/);
  assert.equal(finding.span.quote, 't(28) = 1.05, p = .03');
});

test('STATCHECK flags a decision error when significance flips', () => {
  const [finding] = statcheck(paperOf('A strong effect emerged, t(100) = 0.10, p = .001.'));
  assert.equal(finding.payload.decisionError, true);
  assert.equal(finding.severity, 'fatal');
  assert.match(finding.message, /opposite side of .05/);
});

test('STATCHECK applies statistic rounding before comparing', () => {
  // t=2.05 rounds to a p-interval that touches .05; not a clean reject.
  const range = pValueRange({ type: 't', value: 2.05, df1: 28, rawValue: '2.05' });
  assert.ok(range[0] < 0.05 && range[1] > 0.05, `expected a straddling interval, got ${range}`);
});

test('a threshold claim is undecidable when the interval straddles it', () => {
  const verdict = compareInterval({ op: '<', value: 0.05, raw: '.05' }, [0.04, 0.06]);
  assert.equal(verdict.outcome, 'undecidable');
});

test('a threshold claim is judged when the interval is clearly on one side', () => {
  assert.equal(compareInterval({ op: '<', value: 0.05, raw: '.05' }, [0.001, 0.004]).outcome, 'consistent');
  const bad = compareInterval({ op: '<', value: 0.05, raw: '.05' }, [0.30, 0.32]);
  assert.equal(bad.outcome, 'inconsistent');
  assert.equal(bad.decisionError, true);
});

test('STATCHECK reports an undecidable statistic instead of guessing', () => {
  const [finding] = statcheck(paperOf('The omnibus test was F(1) = 1.10, p = .30.'));
  assert.equal(finding.outcome, 'undecidable');
  assert.match(finding.message, /degrees of freedom/);
});

test('STATCHECK handles LaTeX-flattened chi-square text', () => {
  const findings = statcheck(paperOf('The association was chi^2(1) = 5.2, p = .02.'));
  assert.deepEqual(findings, []);
});

// ---------------------------------------------------------------------------
// GRIM
// ---------------------------------------------------------------------------

test('GRIM fires on a mean that no integer total can produce', () => {
  const text = 'Habits were measured on a five-point Likert item. The mean was M = 2.37 (n = 20).';
  const [finding] = grim(paperOf(text));
  assert.equal(finding.ruleId, 'GRIM');
  assert.equal(finding.payload.n, 20);
  assert.match(finding.span.quote, /M = 2\.37/);
});

test('GRIM accepts a mean that is reachable', () => {
  const text = 'Habits were measured on a five-point Likert item. The mean was M = 2.40 (n = 20).';
  assert.deepEqual(grim(paperOf(text)), []);
});

test('GRIM stays quiet when no integer-granularity scale is described', () => {
  assert.deepEqual(grim(paperOf('The mean latency was M = 2.37 (n = 20) seconds.')), []);
});

test('GRIM uses the reported precision', () => {
  // 2.4 * 20 = 48 exactly; one decimal place admits 47.8..48.2.
  assert.deepEqual(grim(paperOf('On a 5-point scale, M = 2.4 (n = 20).')), []);
});

// ---------------------------------------------------------------------------
// N_CONSISTENCY
// ---------------------------------------------------------------------------

const N_PAPER = markdownPaper(`
# A Study

## Abstract
We surveyed 120 undergraduate students.

## Methods
We recruited 112 students from introductory courses.

## Results
Nothing else to say.
`);

test('deriveSections recovers Markdown structure without moving text', () => {
  assert.equal(N_PAPER.title, 'A Study');
  assert.deepEqual(N_PAPER.sections.map(s => s.title), ['Abstract', 'Methods', 'Results']);
  for (const section of N_PAPER.sections) {
    assert.equal(N_PAPER.text.slice(section.start, section.end), section.text);
  }
});

test('N_CONSISTENCY fires when abstract and methods never share a count', () => {
  const [finding] = nConsistency(N_PAPER);
  assert.equal(finding.ruleId, 'N_CONSISTENCY');
  assert.match(finding.span.quote, /112 students/);
  assert.deepEqual(finding.payload.abstractCounts, [120]);
});

test('N_CONSISTENCY tolerates attrition when a number is shared', () => {
  const paper = markdownPaper(`
## Abstract
We surveyed 120 students, of whom 112 were analysed.

## Methods
We recruited 120 students and analysed 112.
`);
  assert.deepEqual(nConsistency(paper), []);
});

test('N_CONSISTENCY needs both sections to exist', () => {
  assert.deepEqual(nConsistency(paperOf('We surveyed 120 students.')), []);
});

// ---------------------------------------------------------------------------
// PERCENT_SUM
// ---------------------------------------------------------------------------

test('PERCENT_SUM fires on a partition that exceeds 100', () => {
  const [finding] = percentSum(paperOf(
    'Usage categories were reported as proportions: 45% high, 40% moderate, and 20% low.'
  ));
  assert.equal(finding.ruleId, 'PERCENT_SUM');
  assert.equal(finding.payload.total, 105);
});

test('PERCENT_SUM accepts an exact partition', () => {
  assert.deepEqual(percentSum(paperOf(
    'Usage categories were reported as proportions: 45% high, 40% moderate, and 15% low.'
  )), []);
});

test('PERCENT_SUM ignores unrelated percentages', () => {
  assert.deepEqual(percentSum(paperOf('Response times fell by 45% while accuracy rose 40%.')), []);
});

test('PERCENT_SUM ignores accuracy deltas phrased as categories', () => {
  assert.deepEqual(percentSum(paperOf(
    'Results are broken down by system: our model outperforms the baseline by +27.1% and the prior system by 8.3%.'
  )), []);
});

test('PERCENT_SUM ignores a change that spans two percentages', () => {
  assert.deepEqual(percentSum(paperOf(
    'Adapting the model to the distribution increases accuracy by 9.2% to 85.4% overall.'
  )), []);
});

test('PERCENT_SUM ignores a ranking of model scores', () => {
  assert.deepEqual(percentSum(paperOf(
    'The categories of comparison are clear: RoBERTa reaches 79%, T5 reaches 84.6%, and humans reach 94.0%.'
  )), []);
});

// ---------------------------------------------------------------------------
// CI_P_CONFLICT
// ---------------------------------------------------------------------------

test('CI_P_CONFLICT fires when the interval excludes zero but p is not significant', () => {
  const [finding] = ciPConflict(paperOf(
    'The mean difference was 0.31 points, 95% CI [0.02, 0.61], p = .11.'
  ));
  assert.equal(finding.ruleId, 'CI_P_CONFLICT');
  assert.equal(finding.payload.nullValue, 0);
});

test('CI_P_CONFLICT fires in the other direction too', () => {
  const [finding] = ciPConflict(paperOf(
    'The difference was 0.04 points, 95% CI [-0.20, 0.28], p = .01.'
  ));
  assert.equal(finding.ruleId, 'CI_P_CONFLICT');
});

test('CI_P_CONFLICT uses 1 as the null for ratio measures', () => {
  const [finding] = ciPConflict(paperOf(
    'The odds ratio was 1.50, 95% CI [1.10, 2.00], p = .30.'
  ));
  assert.equal(finding.payload.nullValue, 1);
});

test('CI_P_CONFLICT accepts an agreeing pair', () => {
  assert.deepEqual(ciPConflict(paperOf(
    'The difference was 0.31 points, 95% CI [0.02, 0.61], p = .03.'
  )), []);
});

// ---------------------------------------------------------------------------
// F_T_IDENTITY
// ---------------------------------------------------------------------------

test('F_T_IDENTITY fires when F and t disagree within a passage', () => {
  const [finding] = fTIdentity(paperOf(
    'The comparison produced F(1, 28) = 1.10, p = .30. The same contrast was t(28) = 1.42, p = .17.'
  ));
  assert.equal(finding.ruleId, 'F_T_IDENTITY');
  assert.match(finding.recomputed, /2\.016/);
});

test('F_T_IDENTITY accepts the exact identity', () => {
  assert.deepEqual(fTIdentity(paperOf(
    'The comparison produced F(1, 28) = 4.00, p = .05. The same contrast was t(28) = 2.00, p = .05.'
  )), []);
});

test('F_T_IDENTITY does not pair statistics far apart in the text', () => {
  const filler = 'Unrelated discussion of theory and method. '.repeat(40);
  const text = `F(1, 28) = 1.10, p = .30. ${filler} Later, t(28) = 9.00, p = .001.`;
  assert.deepEqual(fTIdentity(paperOf(text)), []);
});

// ---------------------------------------------------------------------------
// the eval fixture, end to end
// ---------------------------------------------------------------------------

test('the deterministic engine finds all six planted defects and nothing else', async () => {
  const text = await fs.readFile(path.join(HERE, '..', 'eval', 'fixtures', 'apa-planted.md'), 'utf8');
  const paper = markdownPaper(text);
  const { findings, errors } = await runPipeline({ paper });

  assert.deepEqual(errors, []);
  assert.equal(findings.length, 6, `expected 6 findings, got ${findings.map(f => f.ruleId).join(', ')}`);

  assert.deepEqual(
    findings.map(f => f.ruleId).sort(),
    ['CI_P_CONFLICT', 'F_T_IDENTITY', 'GRIM', 'N_CONSISTENCY', 'PERCENT_SUM', 'STATCHECK']
  );

  for (const finding of findings) {
    assert.equal(finding.status, 'verified', `${finding.ruleId} should have a verifiable span`);
    assert.equal(typeof finding.span.start, 'number');
    assert.equal(finding.layer, 'deterministic');
    assert.equal(finding.evidence[0].outcome, 'inconsistent');
  }
});

test('a clean rewrite of the fixture produces no findings', async () => {
  const clean = `
# A Study

## Abstract
We surveyed 120 students.

## Methods
We recruited 120 students. Habits were measured on a five-point Likert item,
M = 2.40 (n = 20). The effect was t(28) = 1.42, p = .17.

## Results
Categories were proportions: 45% high, 40% moderate, and 15% low.
The difference was 0.31 points, 95% CI [0.02, 0.61], p = .03.
`;
  const { findings, errors } = await runPipeline({ paper: markdownPaper(clean) });
  assert.deepEqual(errors, []);
  assert.deepEqual(findings, []);
});
