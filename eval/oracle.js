import { normalize } from '../src/verify/span.js';
import { precisionRecallF1, cohenKappa } from './metrics.js';

/**
 * Matching between produced findings and expected findings.
 *
 * A produced finding matches an expectation when the ruleId agrees and, if the
 * expectation names a `spanContains` fragment, the finding's quote contains it
 * under normalisation. Each produced finding can satisfy at most one
 * expectation, so duplicates count as false positives.
 */
export function scoreFindings(expected, actual) {
  const used = new Set();
  const matched = [];
  const missed = [];

  for (const exp of expected) {
    const idx = actual.findIndex((f, i) => !used.has(i) && matches(exp, f));
    if (idx === -1) {
      missed.push(exp);
    } else {
      used.add(idx);
      matched.push({ expected: exp, actual: actual[idx] });
    }
  }

  const spurious = actual.filter((f, i) => !used.has(i) && !isUndecidable(f));
  // `undecidable` is a deliberate, honest outcome, not a defect. Counting it
  // as a false positive would push the engine toward guessing.
  const undecided = actual.filter((f, i) => !used.has(i) && isUndecidable(f));
  const { precision, recall, f1 } = precisionRecallF1(matched.length, spurious.length, missed.length);

  return {
    tp: matched.length,
    fp: spurious.length,
    fn: missed.length,
    precision,
    recall,
    f1,
    matched,
    missed,
    spurious,
    undecided,
  };
}

function isUndecidable(finding) {
  return finding.evidence?.some(e => e.outcome === 'undecidable') ?? false;
}

function matches(expected, finding) {
  if (expected.ruleId !== finding.ruleId) return false;
  if (expected.spanContains) {
    const quote = normalize(finding.span?.quote ?? '');
    if (!quote.includes(normalize(expected.spanContains))) return false;
  }
  if (expected.outcome && finding.evidence?.[0]?.outcome !== expected.outcome) return false;
  return true;
}

/**
 * Oracle agreement: compare our per-rule outcomes with a reference
 * implementation's outcomes on the same set of items.
 *
 * `ours` and `reference` are arrays of { key, outcome } where `key` identifies
 * the individual statistic (e.g. "paper42:t(28)=2.31"). Items missing on one
 * side are reported as coverage gaps, not silently ignored.
 */
export function oracleAgreement(ours, reference) {
  const byKey = new Map(reference.map(r => [r.key, r.outcome]));
  const pairs = [];
  const missingInReference = [];

  for (const item of ours) {
    if (!byKey.has(item.key)) {
      missingInReference.push(item.key);
      continue;
    }
    pairs.push([item.outcome, byKey.get(item.key)]);
  }

  const kappa = cohenKappa(pairs.map(p => p[0]), pairs.map(p => p[1]));

  return {
    ...kappa,
    compared: pairs.length,
    missingInReference,
    missingInOurs: reference
      .filter(r => !ours.some(o => o.key === r.key))
      .map(r => r.key),
  };
}
