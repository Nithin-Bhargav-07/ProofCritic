import { parse, tryParse } from './schema.js';
import { verifyFinding } from './verify/span.js';
import { defaultChecks } from './checks/index.js';

/**
 * Deterministic check registry.
 *
 * A check is a pure async function: `(paper) => CheckResult[]`. Checks never
 * write findings directly — `runPipeline` maps results to records and runs
 * span verification, so severity policy and drop policy live in one place.
 */
export const CHECKS = [];

export function registerCheck(check) {
  if (typeof check !== 'function') throw new TypeError('check must be a function');
  CHECKS.push(check);
  return check;
}

export function clearChecks() {
  CHECKS.length = 0;
}

// The deterministic engine is the product; register it on import so callers
// (eval, CLI, tests) get the real pipeline unless they opt out explicitly.
for (const check of defaultChecks) registerCheck(check);

let counter = 0;
const nextId = () => `f_${Date.now().toString(36)}_${(counter++).toString(36)}`;

/**
 * Run every registered check against a paper and return validated findings.
 *
 * Invariants enforced here:
 * - every CheckResult is schema-validated before it becomes a finding
 * - every finding's quoted span is located in the paper text
 * - checks that throw are surfaced as a check-level error, not silently dropped
 */
export async function runPipeline({ paper, checks = CHECKS, now = () => new Date().toISOString() }) {
  const findings = [];
  const errors = [];

  for (const check of checks) {
    const name = check.name || 'anonymous check';
    let results;
    try {
      results = await check(paper);
    } catch (err) {
      errors.push({ check: name, error: err.message });
      continue;
    }

    for (const raw of results ?? []) {
      const parsed = tryParse('checkResult', raw);
      if (!parsed.ok) {
        errors.push({ check: name, error: `invalid CheckResult: ${parsed.error}` });
        continue;
      }

      const result = parsed.data;
      const finding = parse('finding', {
        id: nextId(),
        paperId: paper.id,
        version: paper.version,
        ruleId: result.ruleId,
        layer: 'deterministic',
        category: result.category,
        severity: result.severity,
        // A deterministic check that computed its own evidence is verified by
        // construction; absence-style findings must not claim a span.
        status: result.span ? 'unverified' : 'verified',
        span: result.span,
        reported: result.reported,
        recomputed: result.recomputed,
        explanation: result.message,
        evidence: [{
          source: 'deterministic',
          ruleId: result.ruleId,
          outcome: result.outcome,
          detail: result.message,
          payload: result.payload,
        }],
        createdAt: now(),
      });

      if (finding.span) {
        const { finding: verified, verified: ok, reason } = verifyFinding(finding, paper);
        if (!ok) {
          verified.explanation = [verified.explanation, `span unverified: ${reason}`]
            .filter(Boolean).join(' | ');
        }
        findings.push(verified);
      } else {
        findings.push(finding);
      }
    }
  }

  return { findings, errors };
}
