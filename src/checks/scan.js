/**
 * Scanner for APA-style reported inferential statistics.
 *
 * Recognises `t(28) = 1.05, p = .03`, `F(1, 28) = 1.10, p = .30`,
 * `r(28) = .31, p = .09`, `chi^2(1) = 5.2, p = .02` (including the LaTeX
 * `chi^2` form our converter emits) and `z = 2.31, p = .02`.
 *
 * The scanner reports what the manuscript *says*. It never decides whether it
 * is right — that is the check's job, and keeping the two separate is what lets
 * the same scan feed multiple independent checks.
 */

const TEST_RE = new RegExp(
  String.raw`(?<![A-Za-z0-9])` +
  String.raw`(t|F|r|z|chi2|chi\^2|χ\^?2|χ²|x\^?2|x²)` +
  // Degrees of freedom are optional: z has none, and some reports omit them.
  // When they are absent, the check reports `undecidable` rather than guessing.
  // Chi-square often carries the sample size as `(14, N = 1008)`.
  String.raw`\s*(?:\(\s*(?:N\s*=\s*)?(\d+(?:\.\d+)?)\s*(?:,\s*(?:N\s*=\s*)?(\d+(?:\.\d+)?)\s*)?\))?` +
  String.raw`\s*=\s*([-+]?\s*\d*\.?\d+)`,
  'gi'
);

const P_RE = /^[\s,;:]*\(?\s*p\s*(<=|>=|<|>|=)\s*(\d*\.?\d+)(?:\s*\))?/i;

function canonicalType(raw) {
  const name = raw.toLowerCase().replace(/\s+/g, '');
  if (name === 't') return 't';
  if (name === 'f') return 'F';
  if (name === 'r') return 'r';
  if (name === 'z') return 'z';
  return 'chi2';
}

/**
 * Find every reported test statistic, with its optional p-value attached.
 *
 * Returns entries shaped:
 * `{ type, value, df1, df2, raw, index, p: { op, value, raw, index, end } | null }`
 */
export function scanStatistics(text) {
  const found = [];
  TEST_RE.lastIndex = 0;

  let match;
  while ((match = TEST_RE.exec(text)) !== null) {
    const [raw, rawType, df1, df2, rawValue] = match;
    const index = match.index;
    const after = index + raw.length;

    const pMatch = P_RE.exec(text.slice(after, after + 48));
    let p = null;
    if (pMatch) {
      p = {
        op: pMatch[1],
        value: Number(pMatch[2]),
        raw: pMatch[2],
        index: after,
        end: after + pMatch[0].length,
      };
    }

    found.push({
      type: canonicalType(rawType),
      value: Number(rawValue.replace(/\s+/g, '')),
      rawValue: rawValue.trim(),
      df1: df1 === undefined ? null : Number(df1),
      df2: df2 === undefined ? null : Number(df2),
      raw,
      index,
      p,
    });
  }

  return found;
}

/** Human-readable rendering of a scanned statistic. */
export function describeStatistic(stat) {
  const df = stat.type === 'F'
    ? `${stat.df1}, ${stat.df2}`
    : stat.df1 === null ? '' : String(stat.df1);
  const head = df ? `${stat.type}(${df}) = ${stat.rawValue}` : `${stat.type} = ${stat.rawValue}`;
  return stat.p ? `${head}, p ${stat.p.op} ${stat.p.raw}` : head;
}
