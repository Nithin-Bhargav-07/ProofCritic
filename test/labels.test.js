import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { classify } from '../eval/statcheck-eval.js';
import { scanStatistics } from '../src/checks/scan.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_PATH = path.join(HERE, '..', 'eval', 'labels', 'statcheck-curated.json');
const corpus = JSON.parse(fs.readFileSync(CORPUS_PATH, 'utf8'));

const OUTCOMES = new Set(['consistent', 'inconsistent', 'decision_error', 'undecidable']);

test('label corpus is well formed', () => {
  assert.ok(corpus.items.length >= 15, 'corpus should not silently shrink');

  const ids = corpus.items.map(i => i.id);
  assert.equal(new Set(ids).size, ids.length, 'item ids must be unique');

  for (const item of corpus.items) {
    assert.ok(item.raw && item.raw.trim(), `${item.id}: raw statement is required`);
    assert.ok(OUTCOMES.has(item.outcome), `${item.id}: unknown outcome "${item.outcome}"`);
    assert.ok(item.source === 'reference' || item.source === 'scipy',
      `${item.id}: source must be "reference" or "scipy"`);
  }
});

test('every label item is scanned into a statistic with a p-value', () => {
  for (const item of corpus.items) {
    const stats = scanStatistics(item.raw);
    assert.ok(stats.length > 0, `${item.id}: scanner found no statistic in "${item.raw}"`);
    assert.ok(stats[0].p, `${item.id}: scanner found no p-value in "${item.raw}"`);
  }
});

test('STATCHECK reproduces every curated outcome', () => {
  for (const item of corpus.items) {
    const { outcome } = classify(item);
    assert.equal(outcome, item.outcome,
      `${item.id}: expected ${item.outcome}, got ${outcome} for "${item.raw}"`);
  }
});

test('the corpus is not all one class', () => {
  const counts = new Map();
  for (const item of corpus.items) counts.set(item.outcome, (counts.get(item.outcome) ?? 0) + 1);
  assert.ok((counts.get('consistent') ?? 0) > 0, 'need consistent items to measure false positives');
  assert.ok((counts.get('inconsistent') ?? 0) > 0, 'need inconsistent items to measure recall');
  assert.ok((counts.get('undecidable') ?? 0) > 0, 'need an undecidable item to pin the policy');
});
