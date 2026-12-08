import { scanStatistics } from './scan.js';
import { decimalPlaces, roundingTolerance } from './stats.js';
import { sentencesWithOffsets, sentenceAround } from './grim.js';

/**
 * Consistency checks that need two numbers to agree.
 *
 * Each check is deliberately narrow: it fires only on a pattern where the two
 * values are *supposed* to be related. Narrow and right beats broad and noisy.
 */

// ---------------------------------------------------------------------------
// N_CONSISTENCY
// ---------------------------------------------------------------------------

const COUNT_WITH_NOUN = /\b(\d{1,5})\s+(?:undergraduate\s+|graduate\s+|adult\s+|child\s+)?(?:students?|participants?|subjects?|respondents?|adults?|children|patients?|cases?)\b/gi;
const COUNT_AS_N = /\bn\s*=\s*(\d{1,5})\b/gi;

function findSection(paper, pattern) {
  return paper.sections.find(section => pattern.test(section.id) || pattern.test(section.title));
}

/** Sample sizes mentioned inside a section, with absolute offsets. */
export function sampleSizesIn(text, section) {
  const slice = text.slice(section.start, section.end);
  const found = [];

  for (const [re, valueGroup] of [[COUNT_WITH_NOUN, 1], [COUNT_AS_N, 1]]) {
    re.lastIndex = 0;
    let match;
    while ((match = re.exec(slice)) !== null) {
      found.push({ value: Number(match[valueGroup]), index: section.start + match.index });
    }
  }

  return found.sort((a, b) => a.index - b.index);
}

/**
 * The headline sample size in the abstract should exist in the methods.
 * Fires only when the two sets are completely disjoint, so "120 recruited,
 * 112 analysed" does not trip it.
 */
export function nConsistency(paper) {
  const abstract = findSection(paper, /abstract/i);
  const methods = findSection(paper, /method/i) ?? findSection(paper, /materials/i);
  if (!abstract || !methods) return [];

  const abstractCounts = new Set(sampleSizesIn(paper.text, abstract).map(c => c.value));
  const methodCounts = sampleSizesIn(paper.text, methods);
  if (abstractCounts.size === 0 || methodCounts.length === 0) return [];

  const methodValues = new Set(methodCounts.map(c => c.value));
  const disjoint = [...abstractCounts].every(v => !methodValues.has(v))
    && [...methodValues].every(v => !abstractCounts.has(v));
  if (!disjoint) return [];

  const reported = methodCounts[0];
  const sentence = sentenceAround(paper.text, reported.index);

  return [{
    ruleId: 'N_CONSISTENCY',
    outcome: 'inconsistent',
    category: 'numbers',
    severity: 'major',
    reported: `${reported.value} in Methods vs ${[...abstractCounts].join('/')} in Abstract`,
    message: 'The abstract and the methods never report the same sample size. Reconcile the numbers explicitly (attrition, exclusions, or a reporting error).',
    span: { quote: sentence.text.trim() },
    payload: {
      abstractCounts: [...abstractCounts],
      methodCounts: [...methodValues],
    },
  }];
}

// ---------------------------------------------------------------------------
// PERCENT_SUM
// ---------------------------------------------------------------------------

const PERCENT = /(\d+(?:\.\d+)?)\s*%/g;

/**
 * Cues that the percentages are shares of one whole. Deliberately narrow: the
 * broad words ("distribution", "reported") appear in ordinary ML prose about
 * accuracy changes and produce false positives on real papers.
 */
const PARTITION_CUE = /\b(categor(?:y|ies)|proportions?|breakdown|divided\s+(?:into|as)|split\s+(?:into|as|among)|mutually exclusive)\b/i;

/** Change language means the percentages are deltas, not shares. */
const DELTA_CUE = /\b(?:increas\w*|decreas\w*|improv\w*|reduc\w*|higher|lower|compar\w*|relative|baseline|gains?|drop\w*|rise|rose|fall|fell|points?)\b/i;

/**
 * Percentages presented as a partition should sum to 100.
 *
 * Two guards keep this quiet on real papers: a narrow partition cue, and
 * rejection of any sentence that talks about change. Without them, "accuracy
 * rose from 9.2% to 85.4%" reads as a partition summing to 94.6.
 */
export function percentSum(paper) {
  const results = [];

  for (const sentence of sentencesWithOffsets(paper.text)) {
    // Table blobs merge into enormous pseudo-sentences; they are not prose.
    if (sentence.text.length > 400) continue;
    if (!PARTITION_CUE.test(sentence.text)) continue;
    if (DELTA_CUE.test(sentence.text)) continue;

    const shares = [];
    let looksLikeDelta = false;

    PERCENT.lastIndex = 0;
    for (const match of sentence.text.matchAll(PERCENT)) {
      const before = sentence.text.slice(Math.max(0, match.index - 8), match.index);
      if (/(?:\b(?:by|to|from)|\+)\s*$/.test(before)) { looksLikeDelta = true; break; }
      shares.push(Number(match[1]));
    }

    if (looksLikeDelta || shares.length < 2) continue;
    if (shares.some(v => v > 100)) continue;

    const total = shares.reduce((a, b) => a + b, 0);
    if (Math.abs(total - 100) <= 0.5) continue;
    // A partition of one group is near 100 by construction. A total outside
    // this band means these percentages were never shares of a single whole
    // (model scores, accuracy levels), so summing them is meaningless.
    if (total < 50 || total > 150) continue;

    results.push({
      ruleId: 'PERCENT_SUM',
      outcome: 'inconsistent',
      category: 'numbers',
      severity: 'major',
      reported: `${shares.join(' + ')} = ${total.toFixed(total % 1 === 0 ? 0 : 1)}%`,
      recomputed: '100%',
      message: 'Percentages presented as a partition of the same group do not sum to 100%.',
      span: { quote: sentence.text.trim() },
      payload: { values: shares, total },
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// CI_P_CONFLICT
// ---------------------------------------------------------------------------

const CONFIDENCE_INTERVAL = /\bCI\s*(?:=|:)?\s*\[?\s*(-?\d*\.?\d+)\s*(?:,\s*|\bto\b|\s[-\u2013\u2014]\s)(-?\d*\.?\d+)/i;
const P_VALUE = /\bp\s*(<=|>=|<|>|=)\s*(\d*\.?\d+)/i;
const RATIO_HINT = /\b(odds ratio|risk ratio|hazard ratio|OR|RR|HR|ratio)\b/i;

/**
 * A confidence interval and a p-value are two renderings of the same test.
 * If the interval excludes the null but p is above .05 (or vice versa), one of
 * them is wrong.
 */
export function ciPConflict(paper) {
  const results = [];

  for (const sentence of sentencesWithOffsets(paper.text)) {
    const ci = CONFIDENCE_INTERVAL.exec(sentence.text);
    if (!ci) continue;

    const p = P_VALUE.exec(sentence.text);
    if (!p) continue;

    const low = Number(ci[1]);
    const high = Number(ci[2]);
    const nullValue = RATIO_HINT.test(sentence.text) ? 1 : 0;

    const excludesNull = (low > nullValue && high > nullValue) || (low < nullValue && high < nullValue);

    const op = p[1];
    const pValue = Number(p[2]);
    const significant = op === '>' || op === '>='
      ? false
      : op === '<' || op === '<='
        ? pValue <= 0.05
        : pValue < 0.05;

    if (excludesNull === significant) continue;

    results.push({
      ruleId: 'CI_P_CONFLICT',
      outcome: 'inconsistent',
      category: 'statistics',
      severity: 'major',
      reported: `CI [${low}, ${high}], p ${op} ${p[2]}`,
      recomputed: excludesNull
        ? `interval excludes ${nullValue}, so p should be below .05`
        : `interval includes ${nullValue}, so p should be at least .05`,
      message: 'The confidence interval and the p-value disagree about whether the effect is distinguishable from the null.',
      span: { quote: sentence.text.trim() },
      payload: { low, high, nullValue, excludesNull, pValue, pOp: op, significant },
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// F_T_IDENTITY
// ---------------------------------------------------------------------------

/**
 * With one numerator degree of freedom, F is exactly t squared. Papers that
 * report the same contrast both ways must agree.
 *
 * Pairing is local (same passage, matching denominator df) because a paper can
 * contain many unrelated F and t statistics.
 */
export function fTIdentity(paper) {
  const stats = scanStatistics(paper.text);
  const fStats = stats.filter(s => s.type === 'F' && s.df1 === 1 && s.df2 !== null);
  const tStats = stats.filter(s => s.type === 't' && s.df1 !== null);

  const results = [];

  for (const f of fStats) {
    const neighbours = tStats
      .filter(t => Math.abs(t.df1 - f.df2) < 0.001 && Math.abs(t.index - f.index) < 600)
      .sort((a, b) => Math.abs(a.index - f.index) - Math.abs(b.index - f.index));

    if (neighbours.length === 0) continue;
    const t = neighbours[0];

    const expected = t.value * t.value;
    const tolerance = roundingTolerance(decimalPlaces(f.rawValue))
      + 2 * Math.abs(t.value) * roundingTolerance(decimalPlaces(t.rawValue));

    if (Math.abs(f.value - expected) <= tolerance) continue;

    results.push({
      ruleId: 'F_T_IDENTITY',
      outcome: 'inconsistent',
      category: 'statistics',
      severity: 'major',
      reported: `${f.raw} alongside ${t.raw}`,
      recomputed: `t^2 = ${expected.toFixed(3)}`,
      message: 'A one-degree-of-freedom F equals t squared, but the two reported values in this passage do not agree.',
      span: { quote: f.raw },
      payload: { f: f.value, t: t.value, expected, tolerance, df2: f.df2 },
    });
  }

  return results;
}
