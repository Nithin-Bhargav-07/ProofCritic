import { locateSpan } from '../verify/span.js';
import {
  AssessmentResponse,
  ChallengeResponse,
  describeIssues,
} from './schema.js';

/**
 * Validation policy for the interpretation layer.
 *
 * Schema validation is necessary but not sufficient. These checks enforce the
 * semantic invariants:
 *
 *   1. an assessment must point at a packet that exists;
 *   2. an assessment may quote only text that is present in the paper;
 *   3. `undecidable` evidence may not be turned into a confident correction.
 *
 * Rejections are returned, not swallowed. A model that ignores the contract
 * should show up in the ablation as rejected output.
 */

export function validateAssessments(raw, { packets, paper }) {
  const parsed = AssessmentResponse.safeParse(raw);
  if (!parsed.success) {
    return {
      accepted: [],
      rejected: [],
      errors: [`invalid assessment response: ${describeIssues(parsed.error)}`],
    };
  }

  const byId = new Map(packets.map(p => [p.evidenceId, p]));
  const seen = new Set();
  const accepted = [];
  const rejected = [];

  for (const assessment of parsed.data.assessments) {
    const packet = byId.get(assessment.evidenceId);

    if (!packet) {
      rejected.push({ assessment, reason: `unknown evidenceId "${assessment.evidenceId}"` });
      continue;
    }
    if (seen.has(assessment.evidenceId)) {
      rejected.push({ assessment, reason: 'duplicate assessment for the same evidence record' });
      continue;
    }

    const policy = checkPolicy(assessment, packet);
    if (policy) {
      rejected.push({ assessment, reason: policy });
      continue;
    }

    const quote = checkQuotes(assessment.quotes, paper);
    if (quote) {
      rejected.push({ assessment, reason: quote });
      continue;
    }

    seen.add(assessment.evidenceId);
    accepted.push({ ...assessment, status: 'accepted' });
  }

  return { accepted, rejected, errors: [] };
}

export function validateChallenges(raw, { packets, paper, assessments }) {
  const parsed = ChallengeResponse.safeParse(raw);
  if (!parsed.success) {
    return {
      accepted: [],
      rejected: [],
      errors: [`invalid challenge response: ${describeIssues(parsed.error)}`],
    };
  }

  const packetIds = new Set(packets.map(p => p.evidenceId));
  const assessedIds = new Set(assessments.map(a => a.evidenceId));
  const accepted = [];
  const rejected = [];

  for (const challenge of parsed.data.challenges) {
    if (!packetIds.has(challenge.evidenceId)) {
      rejected.push({ challenge, reason: `unknown evidenceId "${challenge.evidenceId}"` });
      continue;
    }
    if (!assessedIds.has(challenge.evidenceId)) {
      rejected.push({ challenge, reason: 'challenge refers to evidence with no assessment' });
      continue;
    }

    const quote = checkQuotes(challenge.quotes, paper);
    if (quote) {
      rejected.push({ challenge, reason: quote });
      continue;
    }

    accepted.push(challenge);
  }

  return { accepted, rejected, errors: [] };
}

/**
 * Fold challenges into assessment status. `overreach` wins over `unsupported`
 * when both are present; any non-support verdict makes the interpretation
 * contested, and contested interpretations are not used in the final narrative.
 */
export function applyChallenges(assessments, challenges) {
  const byId = new Map();
  for (const challenge of challenges) {
    const current = byId.get(challenge.evidenceId);
    const rank = { support: 0, unsupported: 1, overreach: 2 };
    if (!current || rank[challenge.verdict] > rank[current.verdict]) {
      byId.set(challenge.evidenceId, challenge);
    }
  }

  return assessments.map(assessment => {
    const challenge = byId.get(assessment.evidenceId);
    const contested = challenge && challenge.verdict !== 'support';
    return {
      ...assessment,
      status: contested ? 'contested' : 'accepted',
      challenge: challenge ?? null,
    };
  });
}

function checkPolicy(assessment, packet) {
  if (packet.outcome !== 'undecidable') return null;

  // The deterministic layer already said "cannot tell". An agent may explain
  // why, but a confident correction is exactly the guess we refuse to make.
  if (assessment.impact !== 'unknown') {
    return 'undecidable evidence must be assessed with impact "unknown"';
  }
  if (assessment.recommendation === 'correct_report') {
    return 'undecidable evidence cannot be assigned a correction';
  }
  if (assessment.confidence > 0.6) {
    return 'undecidable evidence cannot carry confidence above 0.6';
  }
  return null;
}

function checkQuotes(quotes, paper) {
  if (!quotes) return null;
  for (const quote of quotes) {
    const location = locateSpan(paper.text, quote);
    if (!location.found) return `quote is not present in the paper: "${quote}"`;
  }
  return null;
}
