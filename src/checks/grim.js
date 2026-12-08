import { decimalPlaces } from './stats.js';

/**
 * GRIM — an impossible mean.
 *
 * On an integer-granularity scale, the sum of responses is an integer, so
 * `mean x n` must be an integer. Because the mean is printed rounded, the
 * correct test is whether the rounding interval `[mean-d, mean+d] x n` contains
 * any integer at all. That interval test is exact, which is why GRIM produces
 * no false positives *given* that the scale really is integer-granular.
 *
 * That last condition is the whole risk, so the check only runs where the
 * manuscript actually describes an item scale. Everywhere else it stays quiet
 * rather than guessing.
 */

const SCALE_HINT = /\b(likert|scale|five-point|5-point|seven-point|7-point|1\s*[-\u2013]\s*[57]|strongly agree|strongly disagree|questionnaire item|on a \d+-point)\b/i;

const MEAN_WITH_N = /(?<![A-Za-z])M\s*=\s*(-?\d*\.?\d+)\s*\(\s*n\s*=\s*(\d+)\s*\)/gi;

export function grim(paper) {
  const results = [];

  for (const paragraph of paragraphsWithOffsets(paper.text)) {
    if (!SCALE_HINT.test(paragraph.text)) continue;

    MEAN_WITH_N.lastIndex = 0;
    let match;
    while ((match = MEAN_WITH_N.exec(paragraph.text)) !== null) {
      const [raw, rawMean, rawN] = match;
      const mean = Number(rawMean);
      const n = Number(rawN);
      if (!Number.isFinite(mean) || n <= 0) continue;

      const delta = 0.5 * Math.pow(10, -decimalPlaces(rawMean));
      const low = (mean - delta) * n;
      const high = (mean + delta) * n;

      if (Number.isFinite(low) && Number.isFinite(high) && Math.ceil(low - 1e-9) <= Math.floor(high + 1e-9)) {
        continue;
      }

      results.push({
        ruleId: 'GRIM',
        outcome: 'inconsistent',
        category: 'statistics',
        severity: 'major',
        reported: `M = ${rawMean}, n = ${rawN}`,
        recomputed: `sum must be an integer; ${low.toFixed(3)} to ${high.toFixed(3)} contains none`,
        message: 'No integer total can produce this mean at this sample size on an integer-granularity scale.',
        span: { quote: raw },
        payload: { mean, n, places: decimalPlaces(rawMean), low, high },
      });
    }
  }

  return results;
}

/** Split into paragraphs, keeping offsets so spans stay verbatim. */
export function paragraphsWithOffsets(text) {
  const out = [];
  const re = /\n\s*\n/g;
  let start = 0;
  let match;

  while ((match = re.exec(text)) !== null) {
    const chunk = text.slice(start, match.index);
    if (chunk.trim()) out.push({ text: chunk, start, end: match.index });
    start = match.index + match[0].length;
  }

  const tail = text.slice(start);
  if (tail.trim()) out.push({ text: tail, start, end: text.length });
  return out;
}

/**
 * Split into sentences without breaking on decimals such as `.03`.
 *
 * Markdown headings are hard boundaries: a heading must not be glued onto the
 * preceding sentence, or a span quote would read "… cross-sectional. ## Methods
 * We recruited 112 students". The heading itself becomes its own segment.
 */
export function sentencesWithOffsets(text) {
  const cuts = new Set([0, text.length]);

  const terminator = /[.!?](?=\s+[A-Z0-9(]|\s*$)/g;
  let match;
  while ((match = terminator.exec(text)) !== null) cuts.add(match.index + 1);

  const heading = /^#{1,6}[ \t]+.*$/gm;
  while ((match = heading.exec(text)) !== null) {
    cuts.add(match.index);
    cuts.add(match.index + match[0].length);
  }

  const ordered = [...cuts].sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i < ordered.length - 1; i++) {
    const start = ordered[i];
    const end = ordered[i + 1];
    const chunk = text.slice(start, end);
    if (chunk.trim()) out.push({ text: chunk, start, end });
  }
  return out;
}

/** The sentence containing a given offset. */
export function sentenceAround(text, index) {
  for (const sentence of sentencesWithOffsets(text)) {
    if (index >= sentence.start && index < sentence.end) return sentence;
  }
  return { text: text.slice(index, index + 200), start: index, end: index + 200 };
}
