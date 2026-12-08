import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { pack } from 'tar-stream';
import {
  normalizeArxivId,
  extractSource,
  untar,
  chooseMainTex,
  flattenInputs,
  buildPaper,
  loadArxivPaper,
} from '../src/ingest/arxiv.js';

const MAIN_TEX = String.raw`\documentclass{article}
\title{Tar Test Paper}
\begin{document}
\section{Introduction}
\input{sections/intro}
\section{Results}
We found $t(28) = 1.05$, $p = .03$.
\begin{thebibliography}{9}
\bibitem{key1} Author (2020). A title. doi:10.1234/abcd
\end{thebibliography}
\end{document}
`;

const INTRO_TEX = 'This is the introduction body.';

async function tar(entries) {
  const archive = pack();
  const chunks = [];
  archive.on('data', chunk => chunks.push(chunk));
  const finished = new Promise((resolve, reject) => {
    archive.on('end', resolve);
    archive.on('error', reject);
  });

  for (const [name, content] of Object.entries(entries)) {
    await new Promise((resolve, reject) => {
      archive.entry({ name }, content, err => (err ? reject(err) : resolve()));
    });
  }
  archive.finalize();
  await finished;
  return Buffer.concat(chunks);
}

const arxivBundle = () => tar({
  'main.tex': MAIN_TEX,
  'sections/intro.tex': INTRO_TEX,
});

test('normalizeArxivId accepts the forms people paste', () => {
  assert.equal(normalizeArxivId('1706.03762'), '1706.03762');
  assert.equal(normalizeArxivId('1706.03762v5'), '1706.03762v5');
  assert.equal(normalizeArxivId('arXiv:1706.03762'), '1706.03762');
  assert.equal(normalizeArxivId('https://arxiv.org/abs/1706.03762'), '1706.03762');
  assert.equal(normalizeArxivId('hep-th/9901001'), 'hep-th/9901001');
  assert.throws(() => normalizeArxivId('not an id'), /Not an arXiv/);
});

test('detects a PDF payload', async () => {
  const { kind } = await extractSource(Buffer.from('%PDF-1.7 rest of file'));
  assert.equal(kind, 'pdf');
});

test('treats a bare .tex payload as a single file', async () => {
  const { kind, files } = await extractSource(Buffer.from(MAIN_TEX));
  assert.equal(kind, 'tex');
  assert.ok(files.has('main.tex'));
});

test('unwraps a gzipped single .tex', async () => {
  const { kind, files } = await extractSource(gzipSync(Buffer.from(MAIN_TEX)));
  assert.equal(kind, 'tex');
  assert.match(files.get('main.tex').toString('utf8'), /Tar Test Paper/);
});

test('unwraps a gzipped tar into named files', async () => {
  const { kind, files } = await extractSource(gzipSync(await arxivBundle()));
  assert.equal(kind, 'tar');
  assert.ok(files.has('main.tex'));
  assert.ok(files.has('sections/intro.tex'));
});

test('untar preserves file contents byte for byte', async () => {
  const files = await untar(await arxivBundle());
  assert.equal(files.get('sections/intro.tex').toString('utf8'), INTRO_TEX);
});

test('chooseMainTex prefers the file with a documentclass', async () => {
  const files = await untar(await arxivBundle());
  files.set('notes.tex', Buffer.from('just some notes without a class'));
  assert.equal(chooseMainTex(files), 'main.tex');
});

test('chooseMainTex returns null when there is no tex at all', () => {
  assert.equal(chooseMainTex(new Map([['figure.png', Buffer.from('x')]])), null);
});

test('flattenInputs inlines relative includes', async () => {
  const files = await untar(await arxivBundle());
  const flat = flattenInputs('main.tex', files);
  assert.match(flat, /This is the introduction body\./);
  assert.doesNotMatch(flat, /\\input\{sections\/intro\}/);
});

test('flattenInputs tolerates a missing include', async () => {
  const files = await untar(await arxivBundle());
  const flat = flattenInputs('main.tex', new Map([...files, ['main.tex', Buffer.from('A \\input{gone} B')]]));
  assert.match(flat, /A\s+B/);
});

test('buildPaper produces a complete record from raw source', async () => {
  const paper = await buildPaper('2401.00001', gzipSync(await arxivBundle()));
  assert.equal(paper.title, 'Tar Test Paper');
  assert.equal(paper.source, 'arxiv');
  assert.equal(paper.sourceRef, 'arxiv:2401.00001');
  assert.match(paper.text, /This is the introduction body\./);
  assert.match(paper.text, /t\(28\) = 1\.05/);
  assert.deepEqual(paper.sections.map(s => s.title), ['Introduction', 'Results', 'References']);
  assert.equal(paper.references.length, 1);
  assert.equal(paper.references[0].doi, '10.1234/abcd');
});

test('buildPaper refuses a PDF payload with an explicit message', async () => {
  await assert.rejects(
    () => buildPaper('2401.00002', Buffer.from('%PDF-1.7')),
    /serves a PDF/
  );
});

test('loadArxivPaper fetches, caches, then reads from cache', async () => {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'proofcritic-'));
  const payload = gzipSync(await arxivBundle());
  let calls = 0;

  const fetchImpl = async () => {
    calls++;
    return { ok: true, status: 200, arrayBuffer: async () => payload };
  };

  const first = await loadArxivPaper('2401.00003', { cacheDir, fetchImpl });
  assert.equal(first.cached, false);
  assert.equal(calls, 1);

  const second = await loadArxivPaper('2401.00003', { cacheDir, fetchImpl });
  assert.equal(second.cached, true);
  assert.equal(calls, 1, 'second load must not hit the network');

  await fs.rm(cacheDir, { recursive: true, force: true });
});

test('loadArxivPaper surfaces a non-200 response', async () => {
  const fetchImpl = async () => ({ ok: false, status: 404 });
  await assert.rejects(() => loadArxivPaper('2401.00004', { fetchImpl }), /404/);
});
