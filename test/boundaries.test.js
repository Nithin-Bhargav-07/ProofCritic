import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCases, runAll, EXPECTED_KINDS } from '../eval/boundaries.js';

test('boundary cases are well formed', async () => {
  const cases = await loadCases();
  assert.ok(cases.length >= 30, 'the boundary matrix should be substantial');
  assert.ok(cases.some(item => item.regression), 'at least one case must pin an existing bug');

  const ids = new Set();
  for (const item of cases) {
    assert.ok(item.id, 'every case needs an id');
    assert.ok(!ids.has(item.id), `duplicate boundary id: ${item.id}`);
    ids.add(item.id);

    assert.ok(item.check, `${item.id} needs a check`);
    assert.ok(item.note, `${item.id} needs a note explaining the boundary`);

    if (item.check === 'span') {
      assert.equal(typeof item.expectedFound, 'boolean', `${item.id} needs expectedFound`);
      assert.equal(typeof item.quote, 'string', `${item.id} needs a quote`);
    } else {
      assert.ok(EXPECTED_KINDS.includes(item.expected), `${item.id} has an invalid expected kind`);
    }
  }
});

test('every boundary case matches its stated outcome', async () => {
  const failures = (await runAll()).filter(result => !result.pass);
  assert.equal(
    failures.length,
    0,
    failures.map(f => `${f.id}: expected ${f.expected}, got ${f.actual}`).join('\n')
  );
});
