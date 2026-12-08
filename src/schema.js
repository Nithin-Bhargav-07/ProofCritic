import { z } from 'zod';

/**
 * Core record types for the review engine.
 *
 * The guiding invariant: a finding is a *record*, not a paragraph. Only
 * `explanation` is free text, and only agents may write it. Everything else is
 * structured so it can be counted, deduplicated, diffed and audited.
 */

export const SEVERITIES = ['fatal', 'major', 'minor', 'note'];
export const STATUSES = ['verified', 'unverified', 'undecidable', 'refuted'];
export const LAYERS = ['deterministic', 'agent', 'cross-exam'];
export const CATEGORIES = ['statistics', 'citations', 'numbers', 'compliance', 'prose'];
export const OUTCOMES = ['consistent', 'inconsistent', 'undecidable'];

export const Severity = z.enum(SEVERITIES);
export const Status = z.enum(STATUSES);
export const Layer = z.enum(LAYERS);
export const Category = z.enum(CATEGORIES);
/** Deterministic check outcome. `undecidable` is first-class, not a failure. */
export const Outcome = z.enum(OUTCOMES);

/**
 * A quote from the paper plus where it lives. `start`/`end` are filled in by
 * the span verifier; a finding with no offsets is still storable so that
 * dropped findings remain auditable.
 */
export const Span = z.object({
  quote: z.string().min(1, 'span.quote must not be empty'),
  start: z.number().int().nonnegative().optional(),
  end: z.number().int().nonnegative().optional(),
  section: z.string().optional(),
});

/**
 * Machine-produced justification. An agent may read evidence but may not
 * append to it — that is enforced by the pipeline, and stated here as intent.
 */
export const Evidence = z.object({
  source: z.string().min(1), // 'statcheck' | 'grim' | 'crossref' | ...
  ruleId: z.string().optional(),
  outcome: Outcome.optional(),
  detail: z.string().optional(),
  payload: z.record(z.unknown()).optional(),
});

export const Finding = z.object({
  id: z.string().min(1),
  paperId: z.string().min(1),
  version: z.number().int().positive().default(1),
  ruleId: z.string().min(1),
  layer: Layer,
  category: Category,
  severity: Severity,
  status: Status,
  /**
   * Optional: some findings are about absence ("no data availability
   * statement"), which have no quotable span. Those are `verified` by
   * construction because a check computed them.
   */
  span: Span.optional(),
  /** What the manuscript claims. */
  reported: z.string().optional(),
  /** What the check computed. */
  recomputed: z.string().optional(),
  evidence: z.array(Evidence).default([]),
  /** The only free-text field. Agent-authored interpretation. */
  explanation: z.string().optional(),
  confidence: z.number().min(0).max(1).optional(),
  agentId: z.string().optional(),
  round: z.number().int().nonnegative().optional(),
  createdAt: z.string(),
});

export const Section = z.object({
  id: z.string(),
  title: z.string(),
  text: z.string(),
  start: z.number().int().nonnegative(),
  end: z.number().int().nonnegative(),
});

export const Reference = z.object({
  key: z.string(),
  raw: z.string(),
  doi: z.string().optional(),
  title: z.string().optional(),
  year: z.number().int().optional(),
});

export const Paper = z.object({
  id: z.string().min(1),
  source: z.enum(['arxiv', 'pdf', 'text']),
  sourceRef: z.string(),
  version: z.number().int().positive().default(1),
  title: z.string().optional(),
  /** Normalised full text. Span offsets are relative to this string. */
  text: z.string(),
  sections: z.array(Section).default([]),
  references: z.array(Reference).default([]),
  ingestedAt: z.string(),
});

export const Run = z.object({
  id: z.string().min(1),
  paperId: z.string().min(1),
  phase: z.string().min(1),
  config: z.record(z.unknown()).default({}),
  startedAt: z.string(),
  finishedAt: z.string(),
  tokensIn: z.number().int().nonnegative().default(0),
  tokensOut: z.number().int().nonnegative().default(0),
  costUsd: z.number().nonnegative().default(0),
  latencyMs: z.number().int().nonnegative().default(0),
  findingCount: z.number().int().nonnegative().default(0),
  status: z.enum(['ok', 'failed']).default('ok'),
});

/**
 * Output shape every deterministic check must return. Checks never produce
 * `Finding` records directly — the pipeline maps check results to findings so
 * that severity policy lives in one place.
 */
export const CheckResult = z.object({
  ruleId: z.string().min(1),
  outcome: Outcome,
  category: Category.default('statistics'),
  severity: Severity.default('major'),
  reported: z.string().optional(),
  recomputed: z.string().optional(),
  message: z.string().optional(),
  span: Span.optional(),
  payload: z.record(z.unknown()).optional(),
});

const parsers = { finding: Finding, paper: Paper, run: Run, checkResult: CheckResult };

/**
 * Parse and validate a record. Returns the parsed value or throws an Error
 * whose message names every offending path — never a bare ZodError dump.
 */
export function parse(kind, value) {
  const schema = parsers[kind];
  if (!schema) throw new Error(`Unknown schema "${kind}". Use: ${Object.keys(parsers).join(', ')}`);
  const result = schema.safeParse(value);
  if (!result.success) {
    const detail = result.error.issues
      .map(i => `  ${i.path.join('.') || '(root)'}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid ${kind}:\n${detail}`);
  }
  return result.data;
}

/** Non-throwing variant, for the eval harness and drop-audit paths. */
export function tryParse(kind, value) {
  const schema = parsers[kind];
  if (!schema) return { ok: false, error: `Unknown schema "${kind}"` };
  const result = schema.safeParse(value);
  return result.success
    ? { ok: true, data: result.data }
    : {
      ok: false,
      error: result.error.issues.map(i => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '),
    };
}
