import path from 'node:path';
import fs from 'node:fs/promises';
import { gunzipSync } from 'node:zlib';
import { extract } from 'tar-stream';
import { latexToDocument, parseBibliography } from './latex.js';

/**
 * arXiv ingestion.
 *
 * arXiv serves LaTeX source from `/e-print/<id>`, which is the cleanest possible
 * input: real section structure, real tables, real bibliography. It arrives as
 * a gzipped tar (usual), a gzipped single .tex (occasionally) or a PDF (a few
 * old submissions, which are rejected with a clear message rather than parsed
 * badly).
 */

const USER_AGENT = 'proofcritic/0.1 (manuscript checker; contact via repository)';

/** Accept `1706.03762`, `1706.03762v5`, `arXiv:1706.03762`, or a full URL. */
export function normalizeArxivId(input) {
  const s = String(input).trim();

  const modern = s.match(/(\d{4}\.\d{4,5})(v\d+)?/);
  if (modern) return modern[1] + (modern[2] ?? '');

  const legacy = s.match(/([a-z-]+(?:\.[A-Z]{2})?\/\d{7})(v\d+)?/i);
  if (legacy) return legacy[1] + (legacy[2] ?? '');

  throw new Error(`Not an arXiv identifier: ${input}`);
}

const isGzip = buf => buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b;
const isTar = buf => buf.length > 262 && buf.subarray(257, 262).toString('latin1') === 'ustar';
const isPdf = buf => buf.subarray(0, 4).toString('latin1') === '%PDF';

/**
 * Fetch the raw e-print, caching it on disk so eval runs are reproducible and
 * offline-safe.
 */
export async function fetchSource(id, { cacheDir, fetchImpl = fetch } = {}) {
  const key = normalizeArxivId(id);
  const cacheFile = cacheDir
    ? path.join(cacheDir, `${key.replace(/[/]/g, '_')}.bin`)
    : null;

  if (cacheFile) {
    try {
      return { key, buffer: await fs.readFile(cacheFile), cached: true };
    } catch { /* not cached yet */ }
  }

  const url = `https://arxiv.org/e-print/${key}`;
  const response = await fetchImpl(url, {
    headers: { 'user-agent': USER_AGENT },
    redirect: 'follow',
  });
  if (!response.ok) {
    throw new Error(`arXiv e-print responded ${response.status} for ${key}`);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  if (cacheFile) {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, buffer);
  }

  return { key, buffer, cached: false };
}

/** Extract a tar archive held in memory. */
export function untar(buffer) {
  return new Promise((resolve, reject) => {
    const files = new Map();
    const archive = extract();

    archive.on('entry', (header, stream, next) => {
      const chunks = [];
      stream.on('data', chunk => chunks.push(chunk));
      stream.on('error', reject);
      stream.on('end', () => {
        if (header.type === 'file' && header.name && !header.name.endsWith('/')) {
          files.set(header.name.replace(/^\.\//, ''), Buffer.concat(chunks));
        }
        next();
      });
    });

    archive.on('finish', () => resolve(files));
    archive.on('error', reject);
    archive.end(buffer);
  });
}

/**
 * Classify an e-print payload and unpack it into named files.
 */
export async function extractSource(buffer) {
  if (isPdf(buffer)) return { kind: 'pdf', files: new Map() };

  let data = buffer;
  let guard = 0;
  while (isGzip(data) && guard++ < 3) data = gunzipSync(data);

  if (isTar(data)) return { kind: 'tar', files: await untar(data) };

  return { kind: 'tex', files: new Map([['main.tex', data]]) };
}

/**
 * Pick the file that is actually the document root.
 */
export function chooseMainTex(files) {
  const candidates = [...files.entries()].filter(([name]) => /\.(tex|ltx)$/i.test(name));
  if (candidates.length === 0) return null;

  const scored = candidates.map(([name, buffer]) => {
    const source = buffer.toString('utf8');
    let score = source.length;
    if (/\\documentclass/.test(source)) score += 1_000_000;
    if (/\\begin\s*\{document\}/.test(source)) score += 1_000_000;
    return { name, score };
  });

  scored.sort((a, b) => b.score - a.score);
  return scored[0].name;
}

function resolveTexName(raw, dir, files) {
  const names = /\.(tex|ltx)$/i.test(raw) ? [raw] : [raw, `${raw}.tex`, `${raw}.ltx`];
  for (const name of names) {
    for (const candidate of [path.posix.join(dir, name), name]) {
      const clean = path.posix.normalize(candidate);
      if (files.has(clean)) return clean;
    }
  }
  return null;
}

/**
 * Inline `\input{}` / `\include{}` so the converter sees one document.
 * arXiv papers are routinely split across a dozen files.
 */
export function flattenInputs(mainName, files, depth = 0) {
  if (depth > 12) throw new Error('\\input nesting deeper than 12 levels');
  const buffer = files.get(mainName);
  if (!buffer) return '';

  const source = buffer.toString('utf8');
  const dir = path.posix.dirname(mainName);

  return source.replace(/\\(?:input|include)\s*\{([^}]+)\}/g, (_, raw) => {
    const resolved = resolveTexName(raw.trim(), dir, files);
    return resolved ? flattenInputs(resolved, files, depth + 1) : '';
  });
}

function findBbl(files) {
  const entries = [...files.keys()].filter(name => name.endsWith('.bbl'));
  if (entries.length === 0) return null;
  const preferred = entries.find(name => !name.includes('/')) ?? entries[0];
  return files.get(preferred).toString('utf8');
}

/**
 * Build a Paper record from raw arXiv source.
 */
export async function buildPaper(key, buffer) {
  const { kind, files } = await extractSource(buffer);

  if (kind === 'pdf') {
    throw new Error(
      `arXiv ${key} serves a PDF rather than LaTeX source. PDF ingestion is not implemented yet.`
    );
  }

  const mainName = chooseMainTex(files);
  if (!mainName) throw new Error(`No .tex source found in arXiv ${key}`);

  const source = flattenInputs(mainName, files);
  const doc = latexToDocument(source);

  let references = doc.references;
  if (references.length === 0) {
    const bbl = findBbl(files);
    if (bbl) references = parseBibliography(bbl);
  }

  return {
    id: key,
    source: 'arxiv',
    sourceRef: `arxiv:${key}`,
    version: 1,
    title: doc.title,
    text: doc.text,
    sections: doc.sections,
    references,
    ingestedAt: new Date().toISOString(),
  };
}

/**
 * End-to-end: arXiv id -> Paper record.
 */
export async function loadArxivPaper(id, options = {}) {
  const { buffer, key, cached } = await fetchSource(id, options);
  const paper = await buildPaper(key, buffer);
  paper.cached = cached;
  return paper;
}
