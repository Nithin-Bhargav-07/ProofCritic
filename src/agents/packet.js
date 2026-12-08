import { sentenceAround } from '../checks/grim.js';

/**
 * Evidence packets: the only input an interpretation agent ever sees.
 *
 * The packet contains the deterministic check's own record plus the sentence
 * around its quoted span — never the full manuscript. That is deliberate. An
 * agent that cannot see the rest of the paper cannot quietly invent a finding
 * from it, and the packet is small enough to log verbatim for auditing.
 */

const CONTEXT_LIMIT = 420;

export function buildEvidencePacket(paper, finding) {
  const span = finding.span;
  const context = span?.start !== undefined
    ? clip(sentenceAround(paper.text, span.start))
    : undefined;

  return {
    evidenceId: finding.id,
    ruleId: finding.ruleId,
    category: finding.category,
    outcome: finding.evidence?.[0]?.outcome ?? 'undecidable',
    severity: finding.severity,
    reported: finding.reported,
    recomputed: finding.recomputed,
    quote: span?.quote,
    context,
    section: span?.section ?? sectionTitle(paper, span?.start),
    payload: finding.evidence?.[0]?.payload,
  };
}

export function buildEvidencePackets(paper, findings) {
  return findings.map(finding => buildEvidencePacket(paper, finding));
}

function sectionTitle(paper, index) {
  if (index === undefined) return undefined;
  const section = paper.sections.find(s => index >= s.start && index < s.end);
  return section?.title;
}

/** Keep the packet bounded even if a "sentence" is a table row from hell. */
function clip(sentence) {
  const flat = sentence.text.replace(/\s+/g, ' ').trim();
  return flat.length > CONTEXT_LIMIT ? `${flat.slice(0, CONTEXT_LIMIT - 1)}…` : flat;
}
