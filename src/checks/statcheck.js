import { scanStatistics, describeStatistic } from './scan.js';
import {
  tTwoSidedP, fUpperP, chiSquareUpperP, correlationTwoSidedP, normalTwoSidedP,
  decimalPlaces, roundingTolerance,
} from './stats.js';

/**
 * STATCHECK — does the reported p-value follow from the reported test statistic?
 *
 * The important subtlety: both the statistic and the p-value are rounded in the
 * manuscript, so the honest question is not "is p exactly equal to f(statistic)"
 * but "do the two rounding intervals overlap". Propagating the statistic's own
 * rounding is what separates this from a naive recomputation, and it is why the
 * false-positive rate stays low on real papers.
 *
 * Emits a finding only when the intervals are disjoint. Overlapping intervals
 * are not evidence of an error.
 */
export function statcheck(paper) {
  const results = [];

  for (const stat of scanStatistics(paper.text)) {
    if (!stat.p) continue;

    const range = pValueRange(stat);
    if (!range) {
      results.push(undecidable(paper, stat, 'the reported statistic does not define a p-value (missing or degenerate degrees of freedom)'));
      continue;
    }

    const verdict = compareInterval(stat.p, range);
    if (verdict.outcome === 'consistent') continue;

    if (verdict.outcome === 'undecidable') {
      results.push(undecidable(paper, stat, verdict.reason));
      continue;
    }

    results.push({
      ruleId: 'STATCHECK',
      outcome: 'inconsistent',
      category: 'statistics',
      severity: verdict.decisionError ? 'fatal' : 'major',
      reported: describeStatistic(stat),
      recomputed: `p = ${formatP(range[0])} to ${formatP(range[1])}`,
      message: verdict.decisionError
        ? 'The reported p-value is on the opposite side of .05 from the value implied by the test statistic — this changes the inferential conclusion.'
        : 'The reported p-value is not compatible with the test statistic and degrees of freedom, even allowing for rounding.',
      span: { quote: paper.text.slice(stat.index, stat.p.end) },
      payload: {
        test: stat.type,
        statistic: stat.value,
        df1: stat.df1,
        df2: stat.df2,
        reportedP: stat.p.value,
        recomputedMin: range[0],
        recomputedMax: range[1],
        decisionError: Boolean(verdict.decisionError),
      },
    });
  }

  return results;
}

function undecidable(paper, stat, reason) {
  return {
    ruleId: 'STATCHECK',
    outcome: 'undecidable',
    category: 'statistics',
    severity: 'note',
    reported: describeStatistic(stat),
    message: reason,
    span: { quote: paper.text.slice(stat.index, stat.p.end) },
    payload: { test: stat.type, statistic: stat.value, df1: stat.df1, df2: stat.df2 },
  };
}

/** Smallest possible p for a given statistic magnitude. */
function pAt(stat, magnitude) {
  switch (stat.type) {
    case 't': return tTwoSidedP(magnitude, stat.df1);
    case 'F': return fUpperP(magnitude, stat.df1, stat.df2);
    case 'r': return correlationTwoSidedP(Math.min(magnitude, 0.999999), stat.df1);
    case 'chi2': return chiSquareUpperP(magnitude, stat.df1);
    case 'z': return normalTwoSidedP(magnitude);
    default: return NaN;
  }
}

/**
 * Interval of p-values consistent with the reported (rounded) statistic.
 * Returns `[pMin, pMax]`, or null when the statistic cannot be evaluated.
 */
export function pValueRange(stat) {
  const delta = roundingTolerance(decimalPlaces(stat.rawValue));
  const magnitude = Math.abs(stat.value);

  if (stat.type === 'F' && (stat.df1 === null || stat.df2 === null)) return null;
  if (stat.type === 'chi2' && stat.df1 === null) return null;
  if ((stat.type === 't' || stat.type === 'r') && stat.df1 === null) return null;

  const low = Math.max(0, magnitude - delta);
  const high = magnitude + delta;

  const pAtLow = pAt(stat, low);
  const pAtHigh = pAt(stat, high);

  if (!Number.isFinite(pAtLow) || !Number.isFinite(pAtHigh)) return null;

  return [Math.min(pAtLow, pAtHigh), Math.max(pAtLow, pAtHigh)];
}

/**
 * Compare a reported p-value (which is itself rounded) with a recomputed
 * interval. Overlap means "cannot be shown to be wrong".
 */
export function compareInterval(reported, range) {
  const tolerance = roundingTolerance(decimalPlaces(reported.raw));
  const [pMin, pMax] = range;

  if (reported.op === '=') {
    const reportedLow = reported.value - tolerance;
    const reportedHigh = reported.value + tolerance;
    const overlaps = reportedLow <= pMax && reportedHigh >= pMin;

    if (overlaps) return { outcome: 'consistent' };

    const decisionError = (reported.value < 0.05) !== (pMax < 0.05);
    return { outcome: 'inconsistent', decisionError };
  }

  const wantsBelow = reported.op === '<' || reported.op === '<=';
  const bound = reported.value;

  // A claim like `p < .05` is a threshold, not a rounded measurement. If the
  // recomputed interval straddles the bound we cannot adjudicate it.
  const straddles = pMin <= bound && pMax >= bound;
  if (straddles) {
    return { outcome: 'undecidable', reason: `the recomputed p-value interval (${formatP(pMin)} to ${formatP(pMax)}) straddles the reported bound` };
  }

  const passes = wantsBelow ? pMax < bound : pMin > bound;
  return {
    outcome: passes ? 'consistent' : 'inconsistent',
    decisionError: (wantsBelow && bound <= 0.05 && pMin >= 0.05) || (!wantsBelow && bound >= 0.05 && pMax < 0.05),
  };
}

export function formatP(p) {
  if (p < 0.001) return '< .001';
  return p.toFixed(3).replace(/^0/, '');
}
