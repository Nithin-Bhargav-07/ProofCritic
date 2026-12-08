import { resolveDoi as defaultResolver } from '../citations/resolve.js';

/**
 * Citation-integrity checks.
 *
 * Two rules, deliberately narrow:
 *
 *   DUPLICATE_REFERENCE  two bibliography entries share a DOI (offline)
 *   DOI_IDENTITY         a DOI resolves to a work whose title is absent from
 *                        the reference text (network, opt-in)
 *
 * Claim-level verification — "does this citation actually support this
 * sentence?" — is not attempted. It needs the cited full text and a defensible
 * definition of support. Pretending otherwise would be the exact kind of
 * confident guess the rest of the engine refuses to make.
 */

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'are', 'was', 'were',
  'its', 'their', 'into', 'via', 'using', 'use', 'toward', 'towards', 'under',
  'over', 'between', 'among', 'through', 'based', 'new', 'novel', 'study',
  'analysis', 'approach', 'method', 'methods', 'results', 'effect', 'effects',
  'journal', 'proceedings', 'conference', 'international', 'annual', 'review',
]);

export function duplicateReferences(paper) {
  const results = [];
  const firstByDoi = new Map();

  for (const reference of paper.references ?? []) {
    if (!reference.doi || !reference.raw) continue;
    const doi = reference.doi.toLowerCase();
    const first = firstByDoi.get(doi);

    if (!first) {
      firstByDoi.set(doi, reference);
      continue;
    }

    results.push({
      ruleId: 'DUPLICATE_REFERENCE',
      outcome: 'inconsistent',
      category: 'citations',
      severity: 'minor',
      reported: `${reference.key}: ${doi}`,
      recomputed: `already listed as ${first.key}`,
      message: 'Two bibliography entries share the same DOI; one is probably a duplicate.',
      span: { quote: reference.raw },
      payload: { doi, keys: [first.key, reference.key] },
    });
  }

  return results;
}

/**
 * Build a DOI-identity check with an injectable resolver so tests (and offline
 * runs) never touch the network.
 */
export function makeDoiIdentity({ resolver = defaultResolver } = {}) {
  return async function doiIdentity(paper) {
    const results = [];

    for (const reference of paper.references ?? []) {
      if (!reference.doi || !reference.raw) continue;

      let resolved;
      try {
        resolved = await resolver(reference.doi);
      } catch {
        continue; // "not checked", never "wrong"
      }
      if (!resolved?.title) continue;

      const titleTokens = contentTokens(resolved.title);
      // A two-word title cannot be compared defensibly. Skip rather than guess.
      if (titleTokens.length < 3) continue;

      const raw = normalise(reference.raw);
      const hits = titleTokens.filter(token => raw.includes(token)).length;
      const overlap = hits / titleTokens.length;

      if (overlap >= 0.2) continue;

      results.push({
        ruleId: 'DOI_IDENTITY',
        outcome: 'inconsistent',
        category: 'citations',
        severity: 'major',
        reported: `DOI ${reference.doi} for ${reference.key}`,
        recomputed: `resolves to "${resolved.title}"${resolved.year ? ` (${resolved.year})` : ''}`,
        message: 'The DOI resolves to a work whose title does not appear in the reference text. Check that the DOI belongs to the cited paper.',
        span: { quote: reference.raw },
        payload: {
          doi: reference.doi,
          resolvedTitle: resolved.title,
          resolvedYear: resolved.year ?? null,
          source: resolved.source ?? 'unknown',
          titleOverlap: overlap,
        },
      });
    }

    return results;
  };
}

export const doiIdentity = makeDoiIdentity();

/** The network checks are opt-in so a default audit stays offline. */
export const networkChecks = [doiIdentity];

function normalise(text) {
  return String(text)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function contentTokens(title) {
  return normalise(title)
    .split(' ')
    .filter(token => token.length >= 3 && !STOPWORDS.has(token));
}
