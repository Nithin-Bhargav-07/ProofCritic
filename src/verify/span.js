/**
 * Span verification.
 *
 * Every finding must quote text that actually exists in the paper. This is the
 * cheapest anti-hallucination mechanism in the system: it turns "the model said
 * so" into "here is the offset".
 *
 * Matching is normalised, not fuzzy. Fuzzy matching would let a paraphrase
 * through, which defeats the purpose — a finding either quotes the source or it
 * is unverified.
 *
 * There are two tiers:
 *   1. `normalized`        — whitespace collapsed, typography folded, lowercased
 *   2. `space-insensitive` — the same, with spaces removed entirely
 *
 * Tier 2 exists because LaTeX math and prose disagree about spacing:
 * `$p<.05$` renders as `p<.05` while an author may write `p < .05`. Tier 2 is
 * reported as a distinct method so the pipeline can count how often it fires.
 */

const CHAR_MAP = new Map([
  ['\u2018', "'"], ['\u2019', "'"], ['\u201A', "'"], ['\u201B', "'"],
  ['\u201C', '"'], ['\u201D', '"'], ['\u201E', '"'],
  ['\u2010', '-'], ['\u2011', '-'], ['\u2012', '-'], ['\u2013', '-'], ['\u2014', '-'], ['\u2212', '-'],
  ['\u00A0', ' '], ['\u2007', ' '], ['\u202F', ' '], ['\u3000', ' '],
  ['\u2264', '\u003c='], ['\u2265', '\u003e='], ['\u2260', '!='], ['\u00D7', 'x'], ['\u00B1', '+/-'],
]);

const DROPPED = new Set(['\u00AD', '\u200B', '\u200C', '\u200D', '\uFEFF', '\u0000']);

const isSpace = c => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\v';

/**
 * Normalise text for comparison and keep a map back to original offsets.
 *
 * `map[i]` is the index in the original string of normalised character `i`.
 * A single input character may expand to several normalised characters, but
 * every one of those maps to the same original index, so offsets round-trip.
 */
export function normalizeWithMap(source, { spaces = true } = {}) {
  const out = [];
  const map = [];
  let spaceStart = -1;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (DROPPED.has(ch)) continue;

    const mapped = CHAR_MAP.get(ch) ?? ch;

    if (isSpace(mapped)) {
      if (spaces && out.length > 0 && spaceStart < 0) spaceStart = i;
      continue;
    }

    if (spaceStart >= 0) {
      out.push(' ');
      map.push(spaceStart);
      spaceStart = -1;
    }

    const lower = mapped.toLowerCase();
    for (const piece of lower) {
      out.push(piece);
      map.push(i);
    }
  }

  return { text: out.join(''), map: Int32Array.from(map) };
}

/** Normalise without needing offsets. */
export function normalize(source, options) {
  return normalizeWithMap(source, options).text;
}

/** Whitespace-free normalisation, for span-tier-2 comparison. */
export function normalizeLoose(source) {
  return normalize(source, { spaces: false });
}

const DEFAULT_MIN_LENGTH = 3;

function findOccurrences(haystack, needle) {
  const hits = [];
  if (!needle) return hits;
  let at = haystack.indexOf(needle);
  while (at !== -1) {
    hits.push(at);
    at = haystack.indexOf(needle, at + 1);
  }
  return hits;
}

function pickOccurrence(hits, needleLength, map, preferredRange) {
  if (!preferredRange) return hits[0];
  const [from, to] = preferredRange;
  for (const hit of hits) {
    const start = map[hit];
    const end = map[hit + needleLength - 1] + 1;
    if (start >= from && end <= to) return hit;
  }
  return hits[0];
}

function attempt(source, needle, options, spaces) {
  const normalized = normalizeWithMap(source, { spaces });
  if (!needle) return null;

  const hits = findOccurrences(normalized.text, needle);
  if (hits.length === 0) return null;

  const chosen = pickOccurrence(hits, needle.length, normalized.map, options.preferredRange);
  const start = normalized.map[chosen];
  const end = normalized.map[chosen + needle.length - 1] + 1;
  return { start, end, occurrences: hits.length, quote: source.slice(start, end) };
}

/**
 * Locate a quote inside source text.
 *
 * Returns `{ found, start, end, occurrences, quote, method, reason? }`.
 */
export function locateSpan(source, quote, options = {}) {
  const minLength = options.minLength ?? DEFAULT_MIN_LENGTH;
  const strict = normalize(quote).trim();

  if (!strict) {
    return { found: false, occurrences: 0, reason: 'quote is empty after normalisation' };
  }
  if (strict.length < minLength) {
    return {
      found: false,
      occurrences: 0,
      reason: `quote shorter than ${minLength} characters after normalisation`,
    };
  }

  const exact = attempt(source, strict, options, true);
  if (exact) return { found: true, ...exact, method: exact.occurrences > 1 ? 'normalized-multi' : 'normalized' };

  const looseNeedle = normalizeLoose(quote);
  if (looseNeedle.length >= minLength) {
    const loose = attempt(source, looseNeedle, options, false);
    if (loose) return { found: true, ...loose, method: 'space-insensitive' };
  }

  return { found: false, occurrences: 0, reason: 'quote not present in source (normalised match)' };
}

/**
 * Attach verification to a finding.
 *
 * - Found: offsets are written into the span and an `unverified` status is
 *   promoted to `verified`.
 * - Not found: status becomes `unverified` (unless it was `refuted`, a
 *   deliberate mark by a later stage) and the reason is returned.
 * - No span at all: an absence finding. `applicable` is false, because there
 *   is nothing to verify.
 *
 * What to do with unverified findings is policy, so it lives in the pipeline.
 */
export function verifyFinding(finding, paper) {
  if (!finding.span) {
    return { finding, verified: false, applicable: false, reason: 'finding has no span to verify' };
  }

  const section = finding.span.section
    ? paper.sections.find(s => s.id === finding.span.section || s.title === finding.span.section)
    : undefined;

  const location = locateSpan(paper.text, finding.span.quote, {
    preferredRange: section ? [section.start, section.end] : undefined,
  });

  if (!location.found) {
    return {
      finding: {
        ...finding,
        status: finding.status === 'refuted' ? 'refuted' : 'unverified',
        span: { ...finding.span, start: undefined, end: undefined },
      },
      verified: false,
      applicable: true,
      reason: location.reason,
    };
  }

  return {
    finding: {
      ...finding,
      status: finding.status === 'unverified' ? 'verified' : finding.status,
      span: {
        ...finding.span,
        quote: location.quote,
        start: location.start,
        end: location.end,
        section: section?.id ?? finding.span.section,
      },
    },
    verified: true,
    applicable: true,
    method: location.method,
    occurrences: location.occurrences,
  };
}
