# ProofCritic — project guide

ProofCritic is a statistical auditor for research papers. It takes a manuscript,
recomputes the numbers the authors report, and returns structured findings. Each
finding names the rule that fired, the value the paper reported, the value the
engine computed, and the exact text it came from.

The core is deterministic. No language model produces evidence. An optional
agent layer explains evidence that already exists; it cannot add, remove, or
upgrade a finding. That boundary is the project.

---

## 1. The problem

Papers report statistics in prose: `t(28) = 1.05, p = .03`, `M = 2.37
(n = 20)`, `45%`, `95% CI [0.02, 0.61]`. Many of those claims can be checked
with arithmetic alone. A p-value either follows from its test statistic or it
does not. A mean either admits an integer total at that sample size or it does
not. Percentages presented as a partition either sum to 100 or they do not.

Doing this by hand is slow and error-prone. Existing tools are useful but
narrow: some are tied to a particular file format, some to a particular
statistical workflow, and most return a flag without a portable evidence
record. General LLM reviewers have the opposite problem: they return fluent
prose that is hard to verify and easy to over-trust.

The gap is a tool that produces **reproducible, locatable findings** and is
willing to say "I cannot tell" when the manuscript does not contain enough
information. ProofCritic is built around that gap.

---

## 2. Why this project

I wanted a project where correctness is not a matter of opinion. A paper
auditor is a good fit because most of the work is arithmetic and text matching,
which means it can be tested, replayed, and argued about precisely.

It also made a sharper question possible: *where does an LLM actually help?*
The interesting answer is not "let the model review the paper". It is "let the
model interpret evidence that a deterministic layer already proved, and make it
structurally impossible for the model to invent evidence". That constraint is
more instructive than another prompt pipeline, and it produces a system whose
failure modes are visible.

The project is intentionally backend-first. The product surface is a CLI, a
JSON record, and an evaluation harness, because those are the parts that make
the claims checkable.

---

## 3. Architecture

The system is five conceptual layers. Every audit runs Layer 1 and the span
verifier; the agent layers are optional; the verdict is not built yet.

| Layer | State | Responsibility |
| --- | --- | --- |
| 1. Deterministic checks | built | Compute evidence from the paper |
| 2. Specialist agents | built, unmeasured | Explain evidence; never author it |
| 3. Cross-examination | built | Challenge interpretations that overreach |
| 4. Span verifier | built | Prove that every quote exists in the text |
| 5. Verdict + store | store built, verdict pending | Persist findings; derive a recommendation |

The numbering is conceptual, not execution order. The span verifier is applied
to deterministic findings *before* any agent sees them, so a model never
receives an unverified quote.

```
                    ┌────────────────────────────────────┐
   arXiv id ───────▶│ Ingestion                          │
   .md / .txt       │  e-print → gzip/tar → .tex         │
                    │  → sections, references, plain text│
                    └──────────────────┬─────────────────┘
                                       │ Paper: text + offsets
                                       ▼
                    ┌────────────────────────────────────┐
                    │ Layer 1: deterministic checks      │
                    │  STATCHECK  GRIM  N_CONSISTENCY    │
                    │  PERCENT_SUM  F_T_IDENTITY         │
                    │  CI_P_CONFLICT  DUPLICATE_REFERENCE│
                    │  DOI_IDENTITY (opt-in, network)    │
                    └──────────────────┬─────────────────┘
                                       │ CheckResult
                                       ▼
                    ┌────────────────────────────────────┐
                    │ Pipeline + span verifier           │
                    │  schema → Finding → locate quote   │
                    └───────────┬───────────────┬────────┘
                                │               │
                                ▼               ▼
                    ┌──────────────────┐   ┌──────────────────┐
                    │ SQLite store     │   │ Evidence packets │
                    │ papers/findings  │   │ finding + 1 sentence
                    └──────────────────┘   └────────┬─────────┘
                                                    ▼
                                          ┌──────────────────┐
                                          │ Interpreter      │
                                          │ Cross-examiner   │
                                          └──────────────────┘
```

### 3.1 The data flow

1. **Ingest.** A paper becomes a `Paper` record: canonical plain text,
   section offsets, and parsed references. All later offsets point into this
   one string.
2. **Check.** Each rule is a pure function `(paper) => CheckResult[]`. A rule
   never constructs a `Finding`; it returns a candidate result.
3. **Construct.** The pipeline validates the result, assigns an id, sets
   severity policy, and runs span verification.
4. **Verify.** The quoted text is located in the paper with a normalised
   matcher. If it is absent, the finding is downgraded to `unverified`.
5. **Persist.** Findings go into SQLite. The report is a view over the store,
   not the source of truth.
6. **Interpret (optional).** Evidence packets go to a model. The model returns
   assessments, not findings. A second pass can contest them.

### 3.2 The record model

A finding is a record, not a paragraph:

```json
{
  "ruleId": "STATCHECK",
  "layer": "deterministic",
  "category": "statistics",
  "severity": "fatal",
  "status": "verified",
  "reported": "t(28) = 1.05, p = .03",
  "recomputed": "p = .300 to .305",
  "span": { "quote": "t(28) = 1.05, p = .03", "start": 1204, "end": 1226 },
  "evidence": [{ "source": "deterministic", "outcome": "inconsistent" }],
  "explanation": "..."
}
```

Only `explanation` is free text. For a deterministic finding it is the rule's
message; an agent may add an interpretation, but it cannot alter the evidence
fields. Everything else is structured so it can be counted, deduplicated,
diffed, and audited.

Statuses are `verified`, `unverified`, `undecidable`, and `refuted`. Outcomes
are `consistent`, `inconsistent`, and `undecidable`. `undecidable` is a real
answer, not a failure.

---

## 4. Ingestion

arXiv LaTeX is the primary input because it carries real structure: sections,
tables, math, and a bibliography.

- `src/ingest/arxiv.js` fetches `https://arxiv.org/e-print/<id>`, handles
  gzipped tar, gzipped single `.tex`, and rejects PDF-only submissions with an
  explicit message.
- `\input{}` and `\include{}` are flattened before parsing, because papers are
  routinely split across a dozen files.
- `src/ingest/latex.js` is a bounded, hand-written scanner, not a TeX engine.
  It handles sectioning, inline/display math, `tabular` grids, and `\bibitem`.
  Unknown macros keep their arguments and drop their name.
- Math is flattened to ASCII so statistical patterns are plain regexes:
  `$\chi^2(1) = 5.2$` becomes `chi^2(1) = 5.2`, and `\eta^2` becomes `eta^2`.
- If the `.tex` has no bibliography, a `.bbl` file is parsed as a fallback.
- Markdown and plain text use `src/ingest/text.js`, which derives section
  offsets without altering the text.

The canonical text is never re-flowed after ingestion. That is what makes span
offsets stable.

**Known limit:** PDF-only arXiv submissions are rejected, not parsed badly.

---

## 5. How the checks compute their values

All rules share one design principle: fire only when the two values are
*supposed* to be related. A broad rule that is sometimes right is worse than a narrow rule
that is almost always right, because a review tool is judged by its false
positives.

### 5.1 STATCHECK — does the p-value follow from the statistic?

The scanner (`src/checks/scan.js`) recognises `t`, `F`, `r`, `z`, and
chi-square reports, with optional degrees of freedom and an attached p-value.
It reports what the manuscript says; it does not decide whether it is right.

The subtlety is rounding. `t(28) = 1.05` is not a claim that the statistic is
exactly 1.05; it is a claim that it lies in `[1.045, 1.055]`. The reported
`p = .03` likewise lies in `[.025, .035]`. The honest question is therefore
whether the two rounding intervals overlap, not whether one point estimate
equals another.

The engine:

1. Reads the statistic's reported decimal places `d_s` and sets
   `delta_s = 0.5 × 10^-d_s`.
2. Computes the tail probability at `|s| - delta_s` and `|s| + delta_s`, giving
   `[pMin, pMax]`. This propagates the statistic's own rounding.
3. Reads the p-value's decimal places `d_p` and sets
   `delta_p = 0.5 × 10^-d_p`.
4. For `p = x`, checks whether `[x - delta_p, x + delta_p]` intersects
   `[pMin, pMax]`.
   - Overlap: `consistent`.
   - Disjoint: `inconsistent`.
   - If the reported and recomputed values fall on opposite sides of `.05`,
     the finding is a **decision error** and is marked `fatal`.
5. For `p < x` or `p > x`, the report is a threshold, not a measurement. If the
   recomputed interval straddles the bound, the result is `undecidable`.
   Otherwise the claim passes or fails, with the same `.05` decision-error rule.

The tail functions are hand-rolled in `src/checks/stats.js`:

| Test | Tail |
| --- | --- |
| t | two-sided `I_{df/(df+t²)}(df/2, 1/2)` |
| F | upper `I_{df2/(df2+df1·F)}(df2/2, df1/2)` |
| chi-square | upper incomplete gamma `Q(df/2, x/2)` |
| z | two-sided `erfc(|z| / √2)` |
| r | converted to `t = r·√(df/(1-r²))`, then the t tail |

The incomplete beta uses a continued fraction; the incomplete gamma uses a
series/continued-fraction split; `erfc` uses a Chebyshev approximation.
Accuracy is around `1e-7` relative, which is four orders of magnitude tighter
than the rounding tolerance of a reported p-value.

**Worked example.** `t(28) = 1.05, p = .03`.

- The statistic interval is `[1.045, 1.055]`.
- The implied p interval is roughly `[.300, .305]`.
- The reported interval is `[.025, .035]`.
- The intervals are disjoint.
- `.03 < .05` but the recomputed value is above `.05`, so the finding is a
  decision error: the paper's inferential conclusion changes.

### 5.2 GRIM — is this mean possible?

On an integer-granularity scale, the sum of responses is an integer, so
`mean × n` must be an integer. Because the mean is printed rounded, the correct
test is whether the rounding interval contains any integer at all.

For `M = 2.37, n = 20`:

- `d = 2` decimal places, so `delta = 0.005`.
- The possible sums lie in `[(2.37 - 0.005) × 20, (2.37 + 0.005) × 20]`,
  which is `[47.30, 47.50]`.
- There is no integer in that interval, so the mean is impossible.

The check runs only where the manuscript actually describes a Likert-style or
integer scale. The interval test is exact *given* integer granularity; the risk
is the granularity assumption, so the engine refuses to guess it.

### 5.3 N_CONSISTENCY — do abstract and methods agree?

The check extracts counts such as "120 students" and `n = 120` from the
abstract and the methods. It fires only when the two sets are **completely
disjoint**. "120 recruited, 112 analysed" therefore does not trip it, because
the numbers overlap.

When it fires, the message asks the author to reconcile the numbers. It does
not claim misconduct, because the engine cannot distinguish a reporting error
from unstated attrition.

### 5.4 PERCENT_SUM — do shares add up?

The rule sums percentages only when a sentence presents a **partition** of one
group. Two guards keep it quiet on real papers:

- a narrow partition cue (`categories`, `proportions`, `breakdown`, `split
  into`, `mutually exclusive`);
- rejection of any sentence that talks about change (`increased`, `decreased`,
  `compared`, `baseline`, `percentage points`, and so on).

Without the second guard, "accuracy rose from 9.2% to 85.4%" reads as a
partition summing to 94.6%.

Additional guards: at least two percentages, none above 100, a total between
50 and 150, and `|total - 100| > 0.5`. The 50–150 band rejects model scores and
accuracy levels, which were never shares of a single whole.

### 5.5 F_T_IDENTITY — do F and t agree?

With one numerator degree of freedom, `F = t²`. The check pairs an `F(1, df2)`
with the nearest `t(df2)` in the same passage (within 600 characters) and
compares:

```
expected = t²
tolerance = rounding(F) + 2·|t|·rounding(t)
```

The second term is the first-order propagation of the t statistic's rounding.
If `|F - expected|` exceeds the tolerance, the two reports disagree.

Pairing is local because a paper can contain many unrelated F and t statistics.

### 5.6 CI_P_CONFLICT — do the interval and p-value agree?

A confidence interval and a p-value are two renderings of the same test. The
check reads both from the same sentence:

- null value is `1` for ratio measures (odds/risk/hazard ratio), otherwise `0`;
- the interval either excludes the null or includes it;
- the p-value is either significant at `.05` or not (respecting `<`, `>`, `<=`,
  `>=`);
- if those two conclusions differ, one of the reports is wrong.

This is a binary agreement check, not a reconstruction of the interval from a
standard error.

### 5.7 Citation checks

`DUPLICATE_REFERENCE` is offline. It groups bibliography entries by
case-insensitive DOI and fires on the second entry. It requires quotable
reference text, so a duplicate without a span is skipped rather than emitted
unverified.

`DOI_IDENTITY` is opt-in (`--citations`). It resolves each DOI through CrossRef,
falling back to OpenAlex, with a disk cache under `data/cache/doi/`. The
resolved title is normalised, stopwords are removed, and titles shorter than
three content words are skipped. If fewer than 20% of the title's content words
appear in the reference text, the DOI probably points at a different work.

A network failure, an unindexed DOI, or a timeout means **not checked**, never
**wrong**. This rule proves that the DOI points at the cited work. It does not
prove that the citation supports the sentence citing it, which needs the cited
full text and a defensible notion of support.

### 5.8 Span verification

Every finding must quote text that exists in the paper. Matching is normalised,
never fuzzy, because a paraphrase is not a quote.

There are two tiers:

1. whitespace collapsed, typography folded, lowercased;
2. the same with spaces removed entirely.

Tier 2 exists because LaTeX math and prose disagree about spacing: `$p<.05$`
converts to `p<.05`, while an author may write `p < .05`. The method used is
recorded so the fallback rate can be counted.

If a quote cannot be located, the finding becomes `unverified`. The pipeline
never silently upgrades it.

---

## 6. The agent layer

The agent layer has two roles:

1. **Interpreter.** Explains each deterministic finding: likely cause, impact,
   confidence, recommendation.
2. **Cross-examiner.** Reviews those explanations and can mark one `overreach`
   or `unsupported`. Contested interpretations are not used in the final
   narrative.

The interpreter never sees the manuscript. It sees an **evidence packet**: the
finding's own record plus one sentence of surrounding context. That is
deliberate. An agent that cannot see the rest of the paper cannot quietly invent
a finding from it.

The wire schema is the guardrail:

- it has `assessments`, never `findings`;
- it has no `severity`, `ruleId`, or `span` field;
- it is `.strict()`, so an agent that tries to smuggle in a new field has the
  whole response rejected;
- every `evidenceId` must match an existing packet;
- every optional quote must locate in the paper under the same matcher used for
  findings;
- `undecidable` evidence must be assessed with `impact: "unknown"`, cannot be
  given a correction, and confidence is capped at `0.6`.

`src/agents/template.js` is a deterministic control interpreter. It receives
the same packets and returns the same wire format, then passes through the same
validation. Any difference between the template arm and a model arm is therefore
attributable to the model, not to different plumbing.

Provider selection (`src/agents/provider.js`) supports Gemini, Groq, Anthropic,
and Ollama. If no key is configured, the agent arm reports `not run` with the
missing key name. It does not fabricate a result.

**What the agent layer cannot do:** change the finding set. It returns
assessments, not findings, so detection delta is zero by construction. Its value
is explanation and prioritisation, not recall.

---

## 7. Evaluation

The project is measured in three ways.

### 7.1 Paper-level fixtures

`eval/set.json` contains two hand-written papers:

- a planted paper with six defects, one for each offline rule;
- a matched clean control that exercises the same patterns while staying
  internally consistent.

`eval/run.js` runs the pipeline and scores findings against expected
`ruleId`/`outcome`/`spanContains` triples. `eval/oracle.js` does the matching;
`eval/metrics.js` computes precision, recall, F1, and Cohen's kappa.

Current result: **6/6 planted defects found, 0 false positives on the clean
control.**

This is a regression test, not a precision estimate. The clean control is
hand-written.

### 7.2 Statement-level STATCHECK corpus

`eval/labels/statcheck-curated.json` contains 19 reported statistics, each
paired with the outcome a careful auditor should assign. It isolates the
arithmetic from ingestion: no PDF parsing, no section segmentation, no model.

Provenance:

- 6 items come from the `statcheck` R package's manually extracted test
  materials (an independent implementation);
- 13 items were recomputed with SciPy and spot-checked.

`eval/statcheck-eval.js` classifies each item and reports agreement. Current
result: **19/19 agree; Cohen's kappa 1.00 across four outcomes.**

The corpus also caught a real scanner gap: `χ²(14, N = 1008)` was not recognised
because the degrees-of-freedom pattern did not accept `N =`. The synthetic
fixture never wrote that form. The curated corpus did.

Nineteen items is a calibration set, not a population estimate. It says the
arithmetic and outcome policy are right on audited examples; it does not say how
often the rule is right on a random paper.

### 7.3 Interpretation ablation

`eval/ablation.js` runs two arms over the same findings:

- **template**: the deterministic control interpreter;
- **agent**: the configured model, if a provider is available.

Both use the same packets, the same wire format, and the same validation.

Current result:

```
template : accepted=6 contested=0 rejected=0 errors=0
agent    : not run — GEMINI_API_KEY is not set
```

`detection delta = 0` is a design invariant, not an empirical finding. The
agent layer has no channel for adding findings. Whether a model's explanations
are more useful to a human than the template's is **not measured**; that needs
reader ratings, not another benchmark invented by the author.

### 7.4 Real-paper smoke test

The engine was run over 28 real arXiv papers (ML, statistics, q-bio, econ;
LaTeX source only): **0 findings, 0 check errors**. Nine PDF-only submissions
were rejected with an explicit message.

This is a false-positive and robustness probe, not a precision estimate. Most
of those papers do not report APA-style statistics at all, so the sample says
little about coverage.

---

## 8. Why these tools

| Choice | Reason |
| --- | --- |
| **Node.js ESM** | No build step, native `fetch`, built-in streams for gzip/tar, and the same runtime as the legacy panel. A CLI plus async network calls does not need a larger platform. |
| **No agent framework** | The orchestration is small and explicit: build packets, call a provider, validate, cross-examine, fold challenges. A framework would add surface area without adding evidence. The interesting part is the contract, not the graph. |
| **zod** | Runtime validation at every boundary. `.strict()` objects reject unknown keys, which is what makes "the model cannot add a finding" structural rather than a convention. |
| **better-sqlite3** | Embedded, synchronous, transactional, and serverless. Findings are records; SQLite gives deduplication and revision diffs without operating a database. |
| **tar-stream + `node:zlib`** | arXiv serves gzipped tarballs. These handle that in-process without shelling out to `tar`. |
| **chalk** | Readable terminal output with no UI framework. The CLI is the product surface, so it should be legible. |
| **`node:test` + `node:assert`** | Hermetic tests with no test framework dependency. The suite runs on a clean checkout. |
| **CrossRef / OpenAlex** | Free DOI metadata with no API key. Enough to answer one narrow question: does this DOI point at the cited work? |
| **SciPy (offline only)** | Used to build and check the label corpus, not at runtime. The runtime statistics are hand-rolled so the core claim is inspectable. |
| **GitHub Actions** | Runs the full quality gate on Node 20 and 22. |

The runtime dependency list is deliberately short: `zod`, `better-sqlite3`,
`tar-stream`, `chalk`, `fs-extra`, `dotenv`, and a dynamically loaded Anthropic
SDK used only when that provider is selected.

---

## 9. What makes it different

1. **Evidence is computed, not generated.** A model is never asked whether a
   p-value is wrong. Arithmetic decides that.
2. **Every finding is quotable.** A finding without a locatable span is
   downgraded, not printed as fact.
3. **Rounding is treated honestly.** The engine compares intervals, not point
   estimates, because both the statistic and the p-value are rounded in the
   manuscript.
4. **`undecidable` is first-class.** A missing degree of freedom or a threshold
   claim that straddles `.05` produces an explicit "cannot tell", not a guess.
5. **The rules are narrow on purpose.** `PERCENT_SUM` rejects change language;
   GRIM runs only where a scale is described; `DOI_IDENTITY` skips short titles.
   Negative controls are part of the test suite.
6. **The agent cannot author evidence.** The schema has no field for it, and
   adversarial tests prove each rejection path.
7. **The evaluation is honest about its limits.** The agent ablation publishes a
   non-result instead of inventing a metric.
8. **It runs offline.** No API key is needed for the core, so the baseline is
   reproducible.

A useful one-line description:

> A deterministic statistical auditor with a two-role, guardrailed
> interpretation layer.

It is not a multi-agent orchestration project, and it should not be described as
one. There are two sequential roles over a deterministic engine, not a swarm,
and there is no agent framework.

---

## 10. Future scope

1. **PDF ingestion.** Put `unpdf` or `pdf-parse` behind the same
   `latexToDocument` interface, recover sections from layout, and keep span
   offsets stable.
2. **Full-paper labelled corpus.** Label 10–20 complete papers and report
   per-paper agreement. That would turn paper-level recall from a fixture
   result into a measured number.
3. **Human reader study for agent usefulness.** The guardrails are tested; the
   open question is whether model explanations help a reviewer more than the
   deterministic template. That needs ratings, not another automatic metric.
4. **Claim-level citation verification.** Fetch the cited abstract or full text
   and check whether a claim appears there, returning `undecidable` when the
   source is inaccessible.
5. **Computed verdict and revision diffs.** Derive a recommendation from
   severity counts and verified status, store it, and show what changed between
   two versions of a paper.
6. **Broader statistic coverage.** Regression tables, p-values in separate
   columns, and `t = 2.1, df = 28` forms. Each addition needs its own negative
   control.

---

## 11. Running it

```bash
npm install

npm run demo                 # audit + statement eval + ablation
npm run verify               # tests, file checks, paper eval, statement eval

npm run audit -- 1706.03762            # real arXiv paper
npm run audit -- paper.md --json       # machine-readable
npm run audit -- paper.md --db data/proofcritic.db
npm run audit -- 1706.03762 --citations  # opt-in DOI resolution

npm run ingest -- 1706.03762           # ingestion only
npm run eval                           # paper-level fixtures
npm run eval:statements                # 19-item STATCHECK corpus
npm run eval:ablation                  # template vs model
```

The legacy three-reviewer chat panel still runs at `src/index.js`
(`npm run review`) but it is a separate, deliberately untouched track. It is not
the measured product.

---

## 12. Interview preparation

### 12.1 The 90-second answer

**Intro**

> ProofCritic is a statistical auditor for research papers. It extracts a
> manuscript, recomputes the numbers the authors report, and returns specific
> findings — each with the reported value, the recomputed value, and the exact
> quote it came from.

**Why I chose this problem**

> Statistical reporting errors are common and expensive to check by hand.
> Existing checks are either manual or tied to a specific workflow, and general
> LLM reviewers produce prose that is hard to verify. I wanted to build the
> evidence layer first — arithmetic and text matching — and then see whether an
> LLM could add useful interpretation without being allowed to invent evidence.

**Tech stack**

> Plain Node.js ESM, no agent framework. Zod for strict contracts, SQLite for
> persistence, a hand-written arXiv/LaTeX ingester, and a small evaluation
> harness. I kept the stack narrow so every part is explainable.

**Overall flow**

> The paper goes through ingestion, then deterministic checks recompute
> p-values, GRIM, sample-size consistency, percentage sums, CI/p agreement,
> F/t identity, and DOI identity. Every finding carries a quote, and a span
> verifier locates that quote in the paper. Only then does the optional agent
> layer see an evidence packet — not the manuscript. It can explain a finding,
> but it cannot add, remove, or upgrade one. A second pass can mark an
> interpretation as overreach.

**Result**

> The system turns a paper into a short list of concrete, reproducible problems:
> a p-value that contradicts its test statistic, a mean no integer data could
> produce, inconsistent sample sizes, percentages that do not sum, or a DOI that
> points at a different paper. Each finding includes the quote and the
> recomputed value, so a reviewer can verify it in seconds instead of redoing
> the analysis.
>
> On a curated set of published statistics it reproduced the independent labels,
> including cases where the honest answer was "undecidable". On real arXiv
> papers it stayed quiet rather than inventing issues, which is the property
> that matters most for a review tool. The agent layer is measured separately:
> it cannot change the finding set, and when no model is configured the system
> says "not measured" instead of pretending.

**Close**

> The main idea is simple: the model is allowed to interpret evidence, but it is
> never allowed to produce it.

### 12.2 Architecture in one breath

> There are two paths after ingestion. The main path is deterministic: rules
> compute candidate findings, the pipeline validates them, and the span
> verifier attaches offsets or downgrades the finding. The optional path takes
> those verified findings, wraps each one in a small evidence packet, and sends
> it to an interpreter. The interpreter returns assessments with an
> `evidenceId`; a cross-examiner can contest them. Findings never flow back
> from the agent, so the agent cannot widen the result set.

Whiteboard sketch:

```
paper → parse → checks → findings → verify → store
                              │
                              └→ packet → interpreter → cross-exam
```

### 12.3 Likely follow-up questions

**"Why not just ask an LLM to review the paper?"**

> Because an opinion is not evidence. A p-value mismatch is arithmetic; it
> should be reproducible, cheap, and testable. The LLM is useful for explaining
> what a verified discrepancy means, not for deciding whether it exists.

**"How do you stop hallucination?"**

> Two mechanisms. The agent never sees the manuscript, only a finding and one
> sentence of context. And every optional quote goes through the same
> normalised matcher used for findings; an unverifiable quote rejects the
> assessment. The schema also has no field for a new finding.

**"What is the hardest technical part?"**

> The p-value interval logic. You have to propagate rounding in both the
> statistic and the reported p, handle one- and two-sided claims, and decide
> when a threshold claim is genuinely undecidable. The distribution functions
> are hand-rolled and cross-checked against SciPy.

**"Why no LangChain or agent framework?"**

> The orchestration is small and explicit: build packets, call a provider,
> validate, cross-examine, fold challenges. A framework would add surface area
> without adding evidence. The interesting part is the contract, not the graph.

**"What is not measured?"**

> Whether model interpretations are more useful to a human than the
> deterministic template. The ablation prints `not run` without a key rather
> than inventing a score. Measuring that needs reader ratings, not another
> automatic benchmark.

**"What would you do next?"**

> PDF ingestion and a full-paper labelled corpus, so paper-level recall becomes
> a measured number. After that, claim-level citation verification, with
> `undecidable` when the cited source is inaccessible.

### 12.4 Numbers to quote, with their limits

| Claim | Limit |
| --- | --- |
| 19/19 audited statistics reproduced; kappa 1.00 | Curated calibration set, not a prevalence estimate |
| 6/6 planted defects; 0 false positives on a clean control | Hand-written regression test, not a precision estimate |
| 28 real arXiv papers, 0 findings, 0 check errors | Most do not report APA-style statistics; this is a false-positive probe |
| 159 hermetic tests | Test count is evidence of coverage, not of accuracy |
| Agent arm `not run` | Honest absence of a configured model, not a hidden failure |

---

## 13. What this project demonstrates

Statistical computing and numerical care; text ingestion and parsing;
evaluation design with provenance; guardrails and adversarial tests; SQLite
persistence; CLI design; CI; and the judgment to publish a non-result instead of
inventing a metric.
