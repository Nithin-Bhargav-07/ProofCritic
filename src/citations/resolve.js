import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * DOI resolution with a disk cache.
 *
 * CrossRef first, OpenAlex as a fallback. Both are free and need no key. The
 * result is only ever used to ask one question: does this DOI point at the work
 * the reference claims it does? Network failures return `null`, which means
 * "not checked", never "wrong".
 */

const DEFAULT_CACHE_DIR = path.join('data', 'cache', 'doi');
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const USER_AGENT = 'ProofCritic/1.1 (citation integrity check)';

export async function resolveDoi(doi, {
  fetchImpl = fetch,
  cacheDir = DEFAULT_CACHE_DIR,
  timeoutMs = 8000,
  now = () => Date.now(),
} = {}) {
  const clean = String(doi ?? '').trim().replace(/^https?:\/\/doi\.org\//i, '');
  if (!clean) return null;

  const cached = await readCache(cacheDir, clean, now);
  if (cached !== undefined) return cached;

  const crossref = await queryCrossRef(clean, { fetchImpl, timeoutMs });
  if (crossref) {
    await writeCache(cacheDir, clean, crossref, now);
    return crossref;
  }

  const openalex = await queryOpenAlex(clean, { fetchImpl, timeoutMs });
  if (openalex) {
    await writeCache(cacheDir, clean, openalex, now);
    return openalex;
  }

  return null;
}

async function queryCrossRef(doi, { fetchImpl, timeoutMs }) {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  const body = await getJson(url, { fetchImpl, timeoutMs });
  if (!body?.message) return null;

  const message = body.message;
  const title = Array.isArray(message.title) ? message.title[0] : message.title;
  const year = message.issued?.['date-parts']?.[0]?.[0]
    ?? message['published-print']?.['date-parts']?.[0]?.[0]
    ?? null;

  if (!title) return null;
  return {
    found: true,
    source: 'crossref',
    doi,
    title: String(title),
    year: Number.isFinite(Number(year)) ? Number(year) : null,
  };
}

async function queryOpenAlex(doi, { fetchImpl, timeoutMs }) {
  const url = `https://api.openalex.org/works/https://doi.org/${encodeURI(doi)}`;
  const body = await getJson(url, { fetchImpl, timeoutMs });
  if (!body?.title) return null;

  return {
    found: true,
    source: 'openalex',
    doi,
    title: String(body.title),
    year: Number.isFinite(Number(body.publication_year)) ? Number(body.publication_year) : null,
  };
}

async function getJson(url, { fetchImpl, timeoutMs }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    // A timeout or offline machine is "not checked", not a citation defect.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function readCache(cacheDir, doi, now) {
  try {
    const body = JSON.parse(await fs.readFile(cacheFile(cacheDir, doi), 'utf8'));
    if (now() - body.fetchedAt > CACHE_TTL_MS) return undefined;
    return body.value;
  } catch {
    return undefined;
  }
}

async function writeCache(cacheDir, doi, value, now) {
  try {
    await fs.mkdir(cacheDir, { recursive: true });
    await fs.writeFile(cacheFile(cacheDir, doi), JSON.stringify({
      fetchedAt: now(),
      value,
    }));
  } catch {
    // Caching is an optimisation. A read-only checkout still audits fine.
  }
}

function cacheFile(cacheDir, doi) {
  const safe = doi.toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 120);
  return path.join(cacheDir, `${safe}.json`);
}
