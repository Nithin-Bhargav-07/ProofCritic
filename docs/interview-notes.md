# Interview notes

A short brief for talking about ProofCritic without overclaiming.

## 30-second pitch

ProofCritic audits the numbers in research papers. It extracts the text,
recomputes reported statistics, and emits findings that each carry a quoted span
from the manuscript. The core is deterministic: no model produces evidence. An
optional agent layer interprets the findings but cannot add, remove, or upgrade
them. I built the eval harness before the agents, so the deterministic baseline
is measured and the agent contribution is honestly reported as `not measured`
until a model is configured.

## What to demo

```bash
npm install
npm run demo
```

`demo` runs three things in order:

1. a deterministic audit of a planted-defect paper (six findings, each with a
   computed value and a quote);
2. the statement-level `STATCHECK` eval (19 audited statistics, kappa 1.00);
3. the interpretation ablation (template arm accepted 6/6; agent arm prints
   `not run` without a key).

If asked for one command that proves the project is healthy:

```bash
npm run verify
```

That runs the 159 tests, 42 file checks, paper eval, and statement eval.

## Architecture in one screen

```
paper -> ingestion -> deterministic checks -> findings with spans
                                              |
                                              v
                                  evidence packets (finding + one sentence)
                                              |
                                              v
                                  interpreter -> assessments
                                              |
                                              v
                                  cross-examiner -> contested / accepted
```

The important boundary is between evidence and interpretation. Layer 1 computes.
Layer 2 may only describe. The agent wire schema has no `finding`, `severity`,
or `span` field, so a model that tries to add one has its response rejected.

## Three decisions worth discussing

**1. Why not just ask an LLM to review the paper?**
Because an opinion is not evidence. A p-value mismatch is arithmetic; it should
be reproducible, cheap, and testable. The LLM is useful for explaining what a
verified discrepancy means, not for deciding whether it exists.

**2. Why interval arithmetic instead of recomputing p exactly?**
Both the statistic and the p-value are rounded in the manuscript. `t(28) = 1.05,
p = .03` is not a claim that p equals exactly .03; it is a claim that p rounds
to .03. The check propagates the statistic's own rounding and fires only when the
reported and recomputed intervals are disjoint. This is why it stays quiet on
real papers.

**3. Why is `undecidable` a first-class outcome?**
Some reports do not contain enough information to adjudicate, for example a
threshold claim whose recomputed interval straddles the bound. Guessing would
inflate recall and destroy trust. `undecidable` is scored separately, and the
agent policy caps confidence at 0.6 and forbids a correction on those records.

## Numbers to quote, with their limits

- 19/19 audited statistics reproduced; Cohen's kappa 1.00 across four outcomes.
- 6/6 planted defects found; 0 false positives on a matched clean control.
- 159 hermetic tests; no API key needed for the core.
- 28 real arXiv papers audited with 0 findings and 0 check errors.

The limits matter more than the numbers:

- The 19 items are curated, not sampled. Kappa 1.00 is calibration, not
  prevalence.
- The clean control is hand-written. It is a regression test, not a precision
  estimate.
- The 28-paper probe mostly found nothing because most ML papers do not report
  APA-style statistics. It is a false-positive probe, not a recall estimate.
- Agent interpretation quality is unmeasured. The ablation says so.

## What went wrong, and what changed

- **`PERCENT_SUM` false positives.** On real papers it flagged model scores and
  before/after comparisons as if they were partitions. I narrowed the cue,
  rejected change language, and required a plausible total. This is the story to
  tell about testing on real inputs instead of only fixtures.
- **A scanner gap found by labels.** `χ²(14, N = 1008)` was not recognised
  because the df pattern did not accept `N =`. The curated corpus caught it
  immediately; the synthetic fixture never wrote that form.
- **`N_CONSISTENCY` is ambiguous.** "120 surveyed, 112 analysed" can be
  legitimate attrition. The rule asks the author to reconcile rather than
  declaring misconduct, and the README says it cannot distinguish the two.
- **The agent ablation is a non-result.** Detection delta is zero by design, and
  quality is unmeasured. That is the honest answer, not a weakness to hide.

## Likely questions

**"Why no LangChain or agent framework?"**
The orchestration is small and explicit: build packets, call a provider, validate
the response, cross-examine, fold challenges. A framework would add surface area
without adding evidence. The interesting part is the contract, not the graph.

**"How do you stop hallucination?"**
Two mechanisms. First, the agent never sees the manuscript, only a finding and
one sentence of context. Second, every optional quote is located with the same
normalised matcher used for findings; an unverifiable quote rejects the
assessment. The schema also has no field for a new finding.

**"What is the hardest technical part?"**
The p-value interval logic. You have to propagate rounding in both the statistic
and the reported p, handle one- and two-sided claims, and decide when a threshold
claim is genuinely undecidable. The distribution functions are hand-rolled and
cross-checked against SciPy.

**"What would you do next?"**
PDF ingestion and a full-paper labelled corpus, so paper-level recall becomes a
measured number. After that, claim-level citation verification, with
`undecidable` when the cited source is inaccessible.

## What this demonstrates

Statistical computing and numerical care; text ingestion and parsing; evaluation
design with provenance; guardrails and adversarial tests; SQLite persistence;
CLI design; CI; and the judgment to publish a non-result instead of inventing a
metric.
