/**
 * Deterministic interpreter used as the ablation control.
 *
 * It receives the same evidence packets and returns the same wire format as a
 * language model, then passes through the same validation. Any difference
 * between this arm and the model arm is therefore attributable to the model,
 * not to different plumbing.
 */

const BY_RULE = {
  STATCHECK: {
    interpretation: 'The reported p-value does not overlap the interval implied by the test statistic at its stated precision.',
    likelyCause: 'computation',
    impact: 'changes_interpretation',
    confidence: 0.65,
    recommendation: 'correct_report',
  },
  GRIM: {
    interpretation: 'No integer total can produce the reported mean at this sample size on an integer-granularity scale.',
    likelyCause: 'transcription',
    impact: 'changes_interpretation',
    confidence: 0.7,
    recommendation: 'request_raw_data',
  },
  N_CONSISTENCY: {
    interpretation: 'The abstract and methods never state the same sample size, so the analysed sample cannot be reconciled from the text alone.',
    likelyCause: 'reporting_gap',
    impact: 'changes_interpretation',
    confidence: 0.5,
    recommendation: 'request_clarification',
  },
  PERCENT_SUM: {
    interpretation: 'The percentages presented as a partition of one group do not sum to 100%.',
    likelyCause: 'transcription',
    impact: 'changes_interpretation',
    confidence: 0.6,
    recommendation: 'correct_report',
  },
  F_T_IDENTITY: {
    interpretation: 'The reported F and t statistics disagree despite describing the same one-degree-of-freedom contrast.',
    likelyCause: 'transcription',
    impact: 'changes_interpretation',
    confidence: 0.65,
    recommendation: 'correct_report',
  },
  CI_P_CONFLICT: {
    interpretation: 'The confidence interval and the p-value imply different conclusions about the null at the .05 threshold.',
    likelyCause: 'computation',
    impact: 'changes_conclusion',
    confidence: 0.7,
    recommendation: 'correct_report',
  },
};

const FALLBACK = {
  interpretation: 'A deterministic check flagged this passage; the reported and recomputed values disagree.',
  likelyCause: 'unclear',
  impact: 'unknown',
  confidence: 0.4,
  recommendation: 'request_clarification',
};

export function templateAssessments(packets) {
  return packets.map(packet => {
    if (packet.outcome === 'undecidable') {
      return {
        evidenceId: packet.evidenceId,
        interpretation: 'The reported value does not determine an answer at the stated precision, so the interval is compatible with more than one conclusion.',
        likelyCause: 'insufficient_information',
        impact: 'unknown',
        confidence: 0.3,
        recommendation: 'request_clarification',
      };
    }

    const base = BY_RULE[packet.ruleId] ?? FALLBACK;
    const decisionError = packet.payload?.decisionError === true;

    return {
      evidenceId: packet.evidenceId,
      interpretation: decisionError
        ? `${base.interpretation} The recomputation crosses the .05 threshold, so the inferential conclusion changes.`
        : base.interpretation,
      likelyCause: decisionError ? 'transcription' : base.likelyCause,
      impact: decisionError ? 'changes_conclusion' : base.impact,
      confidence: decisionError ? Math.min(0.8, base.confidence + 0.1) : base.confidence,
      recommendation: base.recommendation,
    };
  });
}

/** Same `complete` contract as a model provider, with no model involved. */
export async function templateComplete({ user }) {
  const payload = JSON.parse(user);

  // The cross-examiner call carries assessments. The control supports any
  // assessment that survived validation; it does not pretend to judge prose.
  if (Array.isArray(payload.assessments)) {
    return JSON.stringify({
      challenges: payload.assessments.map(assessment => ({
        evidenceId: assessment.evidenceId,
        verdict: 'support',
        reason: 'The assessment restates the deterministic evidence without adding a claim.',
      })),
    });
  }

  return JSON.stringify({ assessments: templateAssessments(payload.evidence) });
}

export const templateProvider = {
  available: true,
  name: 'template',
  complete: templateComplete,
};
