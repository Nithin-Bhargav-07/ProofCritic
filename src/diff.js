/**
 * Revision diffs.
 *
 * Findings are stored against `(paperId, version)`. Comparing two versions by
 * raw span offsets would be wrong: editing an earlier paragraph shifts every
 * offset after it, so every unchanged finding would look new.
 *
 * Identity is therefore `ruleId + normalised evidence`, where evidence prefers
 * the structured `reported` summary and falls back to the quoted span. The
 * normalisation folds whitespace and typography but does not fuzzy-match:
 * a reworded sentence is honestly reported as one resolved and one introduced
 * finding rather than silently paired.
 *
 * Counts are treated as multisets, so the same statistic appearing twice in a
 * paper stays two findings.
 */

import { normalizeLoose } from './verify/span.js';

/** Stable identity for a finding across revisions. */
export function findingIdentity(finding) {
  const evidence = finding.reported ?? finding.span?.quote ?? finding.recomputed ?? '';
  return `${finding.ruleId}\u0000${normalizeLoose(evidence)}`;
}

/** Human-readable label for reports. */
export function describeFinding(finding) {
  return finding.reported ?? finding.span?.quote ?? finding.recomputed ?? finding.ruleId;
}

function group(findings) {
  const map = new Map();
  for (const finding of findings) {
    const key = findingIdentity(finding);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(finding);
  }
  return map;
}

/**
 * Compare two finding lists.
 *
 * Returns:
 *   resolved   — present before, absent after
 *   introduced — absent before, present after
 *   persisting — present in both, paired by identity
 */
export function diffFindings(before = [], after = []) {
  const left = group(before);
  const right = group(after);
  const keys = [...new Set([...left.keys(), ...right.keys()])].sort();

  const resolved = [];
  const introduced = [];
  const persisting = [];

  for (const key of keys) {
    const oldList = left.get(key) ?? [];
    const newList = right.get(key) ?? [];
    const shared = Math.min(oldList.length, newList.length);

    for (let i = 0; i < shared; i++) {
      persisting.push({ identity: key, before: oldList[i], after: newList[i] });
    }
    for (let i = shared; i < oldList.length; i++) resolved.push(oldList[i]);
    for (let i = shared; i < newList.length; i++) introduced.push(newList[i]);
  }

  return {
    resolved,
    introduced,
    persisting,
    summary: {
      before: before.length,
      after: after.length,
      resolved: resolved.length,
      introduced: introduced.length,
      persisting: persisting.length,
    },
  };
}
