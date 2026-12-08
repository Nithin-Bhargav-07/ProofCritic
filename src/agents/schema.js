import { z } from 'zod';

/**
 * Wire contracts for the interpretation layer.
 *
 * These schemas are the guardrail. An agent may describe an existing evidence
 * record; it may not create one. There is no `finding`, `severity`, `span`, or
 * `ruleId` field here, and `.strict()` means an agent that tries to smuggle one
 * in has its whole response rejected rather than partially believed.
 */

export const LIKELY_CAUSES = [
  'rounding',
  'transcription',
  'computation',
  'reporting_gap',
  'insufficient_information',
  'unclear',
];

export const IMPACTS = [
  'changes_conclusion',
  'changes_interpretation',
  'presentation_only',
  'unknown',
];

export const RECOMMENDATIONS = [
  'correct_report',
  'request_clarification',
  'request_raw_data',
  'no_action',
];

export const Assessment = z.object({
  evidenceId: z.string().min(1),
  interpretation: z.string().min(1).max(1200),
  likelyCause: z.enum(LIKELY_CAUSES),
  impact: z.enum(IMPACTS),
  confidence: z.number().min(0).max(1),
  recommendation: z.enum(RECOMMENDATIONS),
  /** Optional quotations must still be locatable in the paper. */
  quotes: z.array(z.string().min(3)).max(3).optional(),
}).strict();

export const AssessmentResponse = z.object({
  assessments: z.array(Assessment).max(50),
}).strict();

export const CHALLENGE_VERDICTS = ['support', 'overreach', 'unsupported'];

export const Challenge = z.object({
  evidenceId: z.string().min(1),
  verdict: z.enum(CHALLENGE_VERDICTS),
  reason: z.string().min(1).max(800),
  quotes: z.array(z.string().min(3)).max(3).optional(),
}).strict();

export const ChallengeResponse = z.object({
  challenges: z.array(Challenge).max(50),
}).strict();

/**
 * Parse an agent response that is supposed to be JSON.
 *
 * Models wrap JSON in prose or fences often enough that failing on the first
 * backtick would make the layer unusable. Extraction is bounded: we take the
 * widest `{...}` region and then let the schema decide. Anything else is an
 * explicit error, never a silent empty result.
 */
export function extractJson(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('agent returned an empty response');
  }

  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start === -1 || end <= start) {
    throw new Error('agent response contained no JSON object');
  }

  const slice = body.slice(start, end + 1);
  try {
    return JSON.parse(slice);
  } catch (err) {
    throw new Error(`agent response was not valid JSON: ${err.message}`);
  }
}

/** Human-readable zod failure without dumping the whole issue object. */
export function describeIssues(error) {
  return error.issues
    .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ');
}
