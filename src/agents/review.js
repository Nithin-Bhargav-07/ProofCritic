import { buildEvidencePackets } from './packet.js';
import { extractJson } from './schema.js';
import {
  validateAssessments, validateChallenges, applyChallenges,
} from './validate.js';
import { INTERPRETER_SYSTEM, CHALLENGER_SYSTEM } from './prompts.js';

/**
 * Layer 2/3 orchestration.
 *
 * The interpreter sees evidence packets, not the manuscript. Its output is
 * schema-checked, then policy-checked, then optionally cross-examined. The
 * finding set is never passed through, so no agent can widen it: the return
 * value has assessments, not findings.
 */
export async function runAgentReview({
  paper,
  findings,
  provider,
  crossExamine = true,
  now = () => new Date().toISOString(),
}) {
  const packets = buildEvidencePackets(paper, findings);
  const startedAt = now();

  if (packets.length === 0) {
    return emptyResult({ packets, provider, startedAt, finishedAt: startedAt });
  }

  if (!provider || provider.available === false) {
    return emptyResult({
      packets,
      provider,
      startedAt,
      finishedAt: now(),
      errors: [provider?.reason ?? 'no agent provider is configured'],
    });
  }

  let interpreted;
  try {
    const text = await provider.complete({
      system: INTERPRETER_SYSTEM,
      user: JSON.stringify({ evidence: packets }, null, 2),
    });
    interpreted = validateAssessments(extractJson(text), { packets, paper });
  } catch (err) {
    return emptyResult({
      packets,
      provider,
      startedAt,
      finishedAt: now(),
      errors: [`interpreter failed: ${err.message}`],
    });
  }

  let challenges = [];
  let rejectedChallenges = [];
  let challengeErrors = [];

  if (crossExamine && interpreted.accepted.length > 0) {
    try {
      const text = await provider.complete({
        system: CHALLENGER_SYSTEM,
        user: JSON.stringify({
          evidence: packets,
          assessments: interpreted.accepted.map(publicAssessment),
        }, null, 2),
      });
      const checked = validateChallenges(extractJson(text), {
        packets,
        paper,
        assessments: interpreted.accepted,
      });
      challenges = checked.accepted;
      rejectedChallenges = checked.rejected;
      challengeErrors = checked.errors;
    } catch (err) {
      challengeErrors = [`cross-examiner failed: ${err.message}`];
    }
  }

  const assessments = applyChallenges(interpreted.accepted, challenges);
  const finishedAt = now();
  const rejected = [...interpreted.rejected, ...rejectedChallenges];
  const errors = [...interpreted.errors, ...challengeErrors];

  return {
    provider: provider.name ?? 'unknown',
    packets,
    assessments,
    challenges,
    rejected,
    errors,
    stats: {
      findings: findings.length,
      packets: packets.length,
      assessments: assessments.length,
      accepted: assessments.filter(a => a.status === 'accepted').length,
      contested: assessments.filter(a => a.status === 'contested').length,
      rejected: rejected.length,
      errors: errors.length,
    },
    startedAt,
    finishedAt,
  };
}

function publicAssessment(assessment) {
  return {
    evidenceId: assessment.evidenceId,
    interpretation: assessment.interpretation,
    likelyCause: assessment.likelyCause,
    impact: assessment.impact,
    confidence: assessment.confidence,
    recommendation: assessment.recommendation,
  };
}

function emptyResult({ packets, provider, startedAt, finishedAt, errors = [] }) {
  return {
    provider: provider?.name ?? 'none',
    packets,
    assessments: [],
    challenges: [],
    rejected: [],
    errors,
    stats: {
      findings: packets.length,
      packets: packets.length,
      assessments: 0,
      accepted: 0,
      contested: 0,
      rejected: 0,
      errors: errors.length,
    },
    startedAt,
    finishedAt,
  };
}
