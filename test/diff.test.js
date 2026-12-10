import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { findingIdentity, diffFindings } from '../src/diff.js';
import { openStore } from '../src/store.js';

function finding(overrides = {}) {
  return {
    id: overrides.id ?? 'f1',
    paperId: 'p',
    version: 1,
    ruleId: 'STATCHECK',
    layer: 'deterministic',
    category: 'statistics',
    severity: 'major',
    status: 'verified',
    reported: 't(28) = 1.05, p = .03',
    span: { quote: 't(28) = 1.05, p = .03', start: 10, end: 32 },
    evidence: [{ source: 'deterministic', outcome: 'inconsistent' }],
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

test('identity uses rule and normalised reported evidence', () => {
  const a = finding({ reported: 't(28)  =  1.05,  p = .03', span: { quote: 'x', start: 99, end: 100 } });
  const b = finding({ reported: 'T(28) = 1.05, P = .03', span: { quote: 'y', start: 1, end: 2 } });
  assert.equal(findingIdentity(a), findingIdentity(b));
});

test('offset shifts do not create a new finding', () => {
  const before = [finding({ id: 'f1', span: { quote: 'q', start: 10, end: 20 } })];
  const after = [finding({ id: 'f2', span: { quote: 'q', start: 110, end: 120 } })];
  const diff = diffFindings(before, after);

  assert.equal(diff.summary.persisting, 1);
  assert.equal(diff.summary.resolved, 0);
  assert.equal(diff.summary.introduced, 0);
});

test('removed and added findings are resolved and introduced', () => {
  const before = [finding({ id: 'old', reported: 't(28) = 1.05, p = .03' })];
  const after = [finding({ id: 'new', reported: 'F(1, 28) = 9.10, p = .005' })];
  const diff = diffFindings(before, after);

  assert.equal(diff.resolved.length, 1);
  assert.equal(diff.introduced.length, 1);
  assert.equal(diff.resolved[0].id, 'old');
  assert.equal(diff.introduced[0].id, 'new');
});

test('duplicate evidence is compared as a multiset', () => {
  const before = [finding({ id: 'a' }), finding({ id: 'b' })];
  const after = [finding({ id: 'c' })];
  const diff = diffFindings(before, after);

  assert.equal(diff.summary.persisting, 1);
  assert.equal(diff.summary.resolved, 1);
  assert.equal(diff.summary.introduced, 0);
});

test('reworded evidence is reported honestly, not fuzzy-matched', () => {
  const before = [finding({ id: 'a', reported: 'the effect was significant' })];
  const after = [finding({ id: 'b', reported: 'the effect reached significance' })];
  const diff = diffFindings(before, after);

  assert.equal(diff.summary.resolved, 1);
  assert.equal(diff.summary.introduced, 1);
  assert.equal(diff.summary.persisting, 0);
});

test('diff CLI reads two stored versions from SQLite', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'proofcritic-diff-'));
  const dbFile = path.join(dir, 'audit.db');
  const store = openStore(dbFile);
  const paper = version => ({
    id: 'paper-x',
    version,
    source: 'text',
    sourceRef: `paper-v${version}.md`,
    title: 'A Paper',
    text: 'The effect was t(28) = 1.05, p = .03.',
    sections: [],
    references: [],
    ingestedAt: '2026-01-01T00:00:00.000Z',
  });

  store.upsertPaper(paper(1));
  store.upsertPaper(paper(2));
  store.insertFinding(finding({ id: 'v1-old', paperId: 'paper-x', version: 1, reported: 't(28) = 1.05, p = .03' }));
  store.insertFinding(finding({ id: 'v2-new', paperId: 'paper-x', version: 2, reported: 'F(1, 28) = 9.10, p = .005' }));
  store.close();

  const output = execFileSync(
    process.execPath,
    ['src/cli/diff.js', dbFile, 'paper-x', '1', '2', '--json'],
    { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8' }
  );
  const body = JSON.parse(output);

  assert.equal(body.summary.before, 1);
  assert.equal(body.summary.after, 1);
  assert.equal(body.summary.resolved, 1);
  assert.equal(body.summary.introduced, 1);
  assert.equal(body.resolved[0].ruleId, 'STATCHECK');

  fs.rmSync(dir, { recursive: true, force: true });
});
