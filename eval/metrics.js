/**
 * Scoring primitives for the eval harness.
 *
 * Kept dependency-free and pure so every number in the README is reproducible
 * from a test.
 */

/** Precision / recall / F1 from raw counts. Returns null for undefined ratios. */
export function precisionRecallF1(tp, fp, fn) {
  const precision = tp + fp === 0 ? null : tp / (tp + fp);
  const recall = tp + fn === 0 ? null : tp / (tp + fn);
  const f1 = precision === null || recall === null || precision + recall === 0
    ? null
    : (2 * precision * recall) / (precision + recall);
  return { precision, recall, f1 };
}

/**
 * Cohen's kappa for two equal-length label lists.
 *
 * Used for oracle agreement: our engine's rule outcome vs a reference
 * implementation's outcome on the same paper.
 */
export function cohenKappa(a, b) {
  if (a.length !== b.length) {
    throw new Error(`cohenKappa needs equal-length lists (got ${a.length} and ${b.length})`);
  }
  const n = a.length;
  if (n === 0) return { kappa: null, n, observedAgreement: null, expectedAgreement: null };

  const countA = new Map();
  const countB = new Map();
  let agree = 0;

  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) agree++;
    countA.set(a[i], (countA.get(a[i]) ?? 0) + 1);
    countB.set(b[i], (countB.get(b[i]) ?? 0) + 1);
  }

  const observed = agree / n;
  let expected = 0;
  for (const label of new Set([...countA.keys(), ...countB.keys()])) {
    expected += ((countA.get(label) ?? 0) / n) * ((countB.get(label) ?? 0) / n);
  }

  // Degenerate case: both sides used a single identical label.
  const kappa = expected === 1 ? (observed === 1 ? 1 : 0) : (observed - expected) / (1 - expected);

  return { kappa, n, observedAgreement: observed, expectedAgreement: expected };
}

/**
 * Build a confusion table from paired categorical observations.
 * Rows are reference labels, columns are predicted labels.
 */
export function confusionMatrix(reference, predicted) {
  if (reference.length !== predicted.length) {
    throw new Error('confusionMatrix needs equal-length lists');
  }
  const labels = [...new Set([...reference, ...predicted])].sort();
  const table = {};
  for (const row of labels) {
    table[row] = Object.fromEntries(labels.map(col => [col, 0]));
  }
  for (let i = 0; i < reference.length; i++) {
    table[reference[i]][predicted[i]]++;
  }
  return { labels, table };
}

/** Render a fixed-width metrics table for the CLI. */
export function formatTable(rows, columns) {
  const widths = columns.map(c => Math.max(
    c.header.length,
    ...rows.map(r => String(r[c.key] ?? '').length)
  ));

  const line = cells => cells
    .map((cell, i) => String(cell).padEnd(widths[i]))
    .join('  ');

  const out = [line(columns.map(c => c.header))];
  out.push(widths.map(w => '-'.repeat(w)).join('  '));
  for (const row of rows) out.push(line(columns.map(c => row[c.key] ?? '')));
  return out.join('\n');
}
