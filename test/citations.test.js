import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { duplicateReferences, makeDoiIdentity } from '../src/checks/citations.js';
import { resolveDoi } from '../src/citations/resolve.js';

function makePaper(references) {
  return {
    id: 'paper-1',
    source: 'arxiv',
    sourceRef: '2401.00001',
    version: 1,
    title: 'Fixture',
    text: references.map(r => r.raw).join('\n\n'),
    sections: [],
    references,
    ingestedAt: '2026-01-01T00:00:00.000Z',
  };
}

function jsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    async json() { return body; },
  };
}

test('duplicate DOI in the bibliography is reported once', () => {
  const paper = makePaper([
    { key: 'a', raw: 'Smith 2020. doi:10.1000/xyz', doi: '10.1000/xyz' },
    { key: 'b', raw: 'Smith 2020 again. doi:10.1000/XYZ', doi: '10.1000/XYZ' },
    { key: 'c', raw: 'Jones 2021. doi:10.1000/other', doi: '10.1000/other' },
  ]);

  const findings = duplicateReferences(paper);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, 'DUPLICATE_REFERENCE');
  assert.equal(findings[0].category, 'citations');
  assert.deepEqual(findings[0].payload.keys, ['a', 'b']);
  assert.equal(findings[0].span.quote, paper.references[1].raw);
});

test('unique DOIs produce no duplicate finding', () => {
  const paper = makePaper([
    { key: 'a', raw: 'Smith 2020. doi:10.1000/a', doi: '10.1000/a' },
    { key: 'b', raw: 'Jones 2021. doi:10.1000/b', doi: '10.1000/b' },
  ]);
  assert.deepEqual(duplicateReferences(paper), []);
});

test('a duplicate without quotable reference text is skipped, not emitted unverified', () => {
  const paper = makePaper([
    { key: 'a', raw: 'Smith 2020. doi:10.1000/a', doi: '10.1000/a' },
    { key: 'b', raw: '', doi: '10.1000/a' },
  ]);
  assert.deepEqual(duplicateReferences(paper), []);
});

test('DOI identity passes when the resolved title is in the reference', async () => {
  const reference = {
    key: 'vaswani',
    raw: 'Vaswani et al. Attention is all you need. 2017. doi:10.1/attn',
    doi: '10.1/attn',
  };
  const check = makeDoiIdentity({
    resolver: async () => ({
      found: true,
      source: 'crossref',
      title: 'Attention Is All You Need',
      year: 2017,
    }),
  });

  assert.deepEqual(await check(makePaper([reference])), []);
});

test('DOI identity fires when the DOI points at an unrelated work', async () => {
  const reference = {
    key: 'smith',
    raw: 'Smith et al. A study of thing. 2020. doi:10.1/wrong',
    doi: '10.1/wrong',
  };
  const check = makeDoiIdentity({
    resolver: async () => ({
      found: true,
      source: 'crossref',
      title: 'Quantum Entanglement in Photosynthetic Complexes',
      year: 2019,
    }),
  });

  const findings = await check(makePaper([reference]));
  assert.equal(findings.length, 1);
  assert.equal(findings[0].ruleId, 'DOI_IDENTITY');
  assert.equal(findings[0].span.quote, reference.raw);
  assert.equal(findings[0].payload.resolvedTitle, 'Quantum Entanglement in Photosynthetic Complexes');
});

test('unresolved, failed and too-short lookups are not findings', async () => {
  const reference = { key: 'x', raw: 'X. 2020. doi:10.1/x', doi: '10.1/x' };

  for (const resolver of [
    async () => null,
    async () => { throw new Error('offline'); },
    async () => ({ found: true, title: 'Short Title' }),
  ]) {
    const check = makeDoiIdentity({ resolver });
    assert.deepEqual(await check(makePaper([reference])), []);
  }
});

test('resolveDoi reads CrossRef metadata', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return jsonResponse({
      message: {
        title: ['Attention Is All You Need'],
        issued: { 'date-parts': [[2017]] },
      },
    });
  };

  const result = await resolveDoi('10.1/attn', { fetchImpl, cacheDir: await tempDir() });
  assert.equal(result.title, 'Attention Is All You Need');
  assert.equal(result.year, 2017);
  assert.equal(result.source, 'crossref');
  assert.match(calls[0], /api\.crossref\.org/);
});

test('resolveDoi falls back to OpenAlex when CrossRef misses', async () => {
  const fetchImpl = async (url) => {
    if (url.includes('crossref')) return jsonResponse({}, { ok: false, status: 404 });
    return jsonResponse({ title: 'Attention Is All You Need', publication_year: 2017 });
  };

  const result = await resolveDoi('10.1/attn', { fetchImpl, cacheDir: await tempDir() });
  assert.equal(result.source, 'openalex');
  assert.equal(result.year, 2017);
});

test('resolveDoi returns null on a network failure and caches successful lookups', async () => {
  const offline = await resolveDoi('10.1/x', {
    fetchImpl: async () => { throw new Error('no network'); },
    cacheDir: await tempDir(),
  });
  assert.equal(offline, null);

  const dir = await tempDir();
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    return jsonResponse({ message: { title: ['A Real Paper'], issued: { 'date-parts': [[2020]] } } });
  };

  const first = await resolveDoi('10.1/cached', { fetchImpl, cacheDir: dir });
  const second = await resolveDoi('10.1/cached', { fetchImpl, cacheDir: dir });
  assert.equal(calls, 1);
  assert.deepEqual(second, first);
});

const tempDirs = [];

async function tempDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'proofcritic-doi-'));
  tempDirs.push(dir);
  return dir;
}

after(async () => {
  await Promise.all(tempDirs.map(dir => fs.rm(dir, { recursive: true, force: true })));
});
