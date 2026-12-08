# ProofCritic

![Node.js](https://img.shields.io/badge/Node.js-18+-green?logo=node.js)
![Model](https://img.shields.io/badge/Model-none_needed_for_Layer_1-blue)
![License](https://img.shields.io/badge/License-MIT-purple)

> A statistical auditor for research papers. Every finding is a rule with a
> computed number and a quote from the manuscript — not an opinion.

ProofCritic recomputes what a paper reports and compares it with what the paper
claims. It starts from the cheapest, most objective layer: deterministic checks
over reported statistics. A model is not involved in producing evidence, and
cannot be, because evidence is arithmetic and text matching.

**At a glance**

- 7 offline rules plus 1 opt-in DOI check; no API key for the core.
- 159 hermetic tests. `npm run verify` is the quality gate.
- 19/19 audited statistics reproduced (Cohen's kappa 1.00); 6/6 planted defects
  and 0 false positives on a matched clean control.
- Agents are schema-restricted to interpretation. Their quality is reported as
  `not measured` until a model is configured.

```bash
npm install
npm run demo
```

If you are reviewing this for an interview, `docs/project-guide.md` is the full
version: the problem, architecture, how each check is computed, tool choices,
the evaluation limits, and a 90-second spoken walkthrough.

The long-term design is a layered reviewer:

| Layer | Status | What it does |
| --- | --- | --- |
| 1. Deterministic checks | **built** | Recompute p-values, GRIM, sample sizes, percentages, CI/p agreement, duplicate DOIs, DOI identity |
| 2. Specialist agents | **built, unmeasured** | Interpret Layer-1 evidence; may not invent facts or findings |
| 3. Cross-examination | **built** | A second pass marks overreach and unsupported interpretations |
| 4. Span verifier | **built** | Every finding must quote text that exists in the paper |
| 5. Verdict + store | partial | SQLite findings store; computed verdict not yet |

This README describes what exists today, not the target architecture.

---

## What runs now

### Deterministic audit (no API key required)

```bash
npm install
npm run audit -- 1706.03762          # fetch an arXiv e-print
npm run audit -- paper.md            # or audit a local .md / .txt
npm run audit -- paper.md --json     # machine-readable
npm run audit -- paper.md --db data/proofcritic.db
npm run audit -- 1706.03762 --citations   # opt-in DOI resolution
```

```
  ProofCritic  deterministic audit
  paper  : Daily Screen Time and Academic Performance Among University Students
  source : eval/fixtures/apa-planted.md
  text   : 2,728 characters, 7 sections
  rules  : 7    elapsed: 13 ms

   FATAL  STATCHECK  verified
      reported   : t(28) = 1.05, p = .03
      recomputed : p = .300 to .305
      span       : "t(28) = 1.05, p = .03"
```

A finding is a record: rule id, severity, reported value, recomputed value,
quoted span with offsets, and structured payload. The quote is located in the
manuscript by a normalised matcher; if it cannot be located the finding is
downgraded to `unverified`, not printed as fact.

### The rules

| Rule | Question | Method |
| --- | --- | --- |
| `STATCHECK` | Does the p-value follow from the statistic? | Recompute the t/F/r/chi-square/z tail, propagate the statistic's own rounding, compare intervals |
| `GRIM` | Is this mean possible? | `mean × n` must admit an integer inside the rounding interval, on an integer-granularity scale |
| `N_CONSISTENCY` | Do abstract and methods agree on sample size? | Extract counts from both sections; fire only when the sets are completely disjoint |
| `PERCENT_SUM` | Do reported shares add up? | Sum percentages only when the sentence presents a partition and is not describing change |
| `F_T_IDENTITY` | Do F and t agree? | With one numerator df, `F = t²`; pair statistics only within the same passage |
| `CI_P_CONFLICT` | Do interval and p-value agree? | Check whether the interval excludes the null and whether p crosses .05 |
| `DUPLICATE_REFERENCE` | Is a DOI listed twice? | Group bibliography entries by DOI; fire on the second |
| `DOI_IDENTITY` | Does the DOI point at the cited work? | Resolve via CrossRef/OpenAlex; fire only when the resolved title is absent from the reference text (opt-in, `--citations`) |

`UNDECIDABLE` is a first-class outcome. If a statistic is missing the degrees
of freedom needed to recompute it, the check says so instead of guessing.

### Evaluation

```bash
npm test             # 159 unit tests, hermetic
npm run eval          # paper-level fixtures
npm run eval:statements
npm run eval:ablation
```

```
case                 found  tp  fp  fn  n/d  precision  recall
fixture-apa-planted  6      6   0   0   0    1.00       1.00
fixture-apa-clean    0      0   0   0   0    -          -
```

```bash
npm run eval:statements
```

```
  items      : 19  (6 reference labels, 13 SciPy-recomputed)
  tp=9 fp=0 fn=0 undecided-but-unexpected=0  precision=1.00  recall=1.00
  Cohen's kappa (4-class) : 1.000  (observed 1.00)
```

`UNDECIDABLE` findings are counted in their own column, not as false
positives — penalising an honest "cannot tell" would reward guessing.

**What these numbers mean.** The statement corpus isolates `STATCHECK` from
ingestion: each item is one verbatim reported statistic from a published paper,
labeled with the outcome a careful auditor should assign. Six labels come from
the `statcheck` R package's manually extracted test materials (an independent
implementation); the other thirteen were recomputed with SciPy and spot-checked.
The rule reproduces all nineteen, including the case where we deliberately
differ from the reference: it calls `t(28) = 2.0, p < .05` consistent, while our
interval straddles .05 and we return `undecidable`.

Nineteen curated items is a calibration set, not a population estimate. It says
the arithmetic and the outcome policy are right on audited examples; it does not
say how often the rule is right on a random paper. The paper-level fixtures
remain regression checks, not accuracy estimates. A full-paper labelled corpus
is the next milestone.

### Agent layer (Layers 2–3)

The interpreter reads evidence packets, not manuscripts. A packet is the
deterministic finding plus one sentence of surrounding context; the rest of the
paper is never sent. The agent returns assessments that reference an
`evidenceId`. There is no field for a new finding, a severity, or a span, and
the response schema is strict.

Guardrails, all exercised in `test/agents.test.js`:

1. **No authoring.** A response containing a `findings` key is rejected whole.
2. **No invented references.** An unknown `evidenceId` is rejected.
3. **No invented quotes.** Every optional quote must locate in the paper under
   the same normalised matcher used for findings.
4. **No guessing on `undecidable`.** The assessment must set `impact:
   "unknown"`, may not recommend `correct_report`, and confidence is capped at
   0.6.
5. **Cross-examination.** A second pass can mark an assessment `overreach` or
   `unsupported`; contested assessments are excluded from the final narrative.

```bash
npm run eval:ablation
```

```
case                 findings  template ok  rej  agent ok  rej
fixture-apa-planted  6         6            0    not run
fixture-apa-clean    0         0            0    not run

  template : accepted=6 contested=0 rejected=0 errors=0
  agent    : not run — GEMINI_API_KEY is not set; the agent arm is not measured

  detection delta        : 0 findings (agents cannot author findings)
  unverified quotes kept : 0 (enforced; rejected before acceptance)
  invented evidence ids  : 0 (enforced; rejected before acceptance)
  interpretation quality : not measured — needs human usefulness ratings
```

The template arm is a real control, not a stub: it receives the same packets
and returns the same wire format as a model, then passes through the same
validation. Any difference between the arms is therefore attributable to the
model rather than to different plumbing.

`detection delta = 0` is a design invariant, not an empirical finding. The
agent layer has no channel for adding findings, so it cannot improve recall even
in principle. What it can do is explain and prioritise the findings that Layer 1
already proved. Whether those explanations are more useful than the template's
is unmeasured, and this README does not claim otherwise. The moment a key or a
local model is available, `npm run eval:ablation` runs the third arm; until then
it prints `not run` rather than a fabricated number.

### Real-paper smoke test

Run over 28 arXiv papers (ML, statistics, q-bio, econ; LaTeX source only):
**0 findings, 0 check errors**. Nine PDF-only submissions were rejected with an
explicit message. This is a false-positive and robustness probe on unscreened
papers, not a precision estimate — most of those papers do not report APA-style
statistics at all, so the sample says little about coverage.

---

## Ingestion

arXiv LaTeX first, because it has real structure:

```bash
npm run ingest -- 1706.03762
```

```
  id        : 1706.03762  (cached)
  title     : Attention Is All You Need
  characters: 43608
  sections  : 11
  references: 40
```

The converter (`src/ingest/latex.js`) is a bounded hand-written scanner, not a
TeX engine. It handles sectioning, inline/display math, `tabular` grids,
`\bibitem` bibliographies and `\input` flattening. Math is flattened to ASCII
(`$\chi^2(1)$` → `chi^2(1)`, `\eta^2` → `eta^2`) so statistical patterns can be
plain regexes. The preamble is discarded rather than taught, and unknown macros
keep their arguments and lose their name.

Source is cached under `data/cache/`. Only derived artefacts are stored; arXiv
PDFs and source archives are not redistributed.

---

## Citation integrity

The offline rule finds duplicate DOIs in the bibliography. The opt-in rule
resolves each DOI through CrossRef (falling back to OpenAlex) and checks that
the resolved title appears in the reference text:

```bash
npm run audit -- 1706.03762 --citations
```

**What it proves:** the DOI points at the work the bibliography claims.
**What it does not prove:** that the citation supports the sentence citing it.
That needs the cited full text and a defensible definition of support, and the
engine does not pretend to have either.

The identity check is deliberately conservative. It skips titles shorter than
three content words, and a network failure or an unindexed DOI means "not
checked", never "wrong". Cached lookups live under `data/cache/doi/`.

---

## Architecture

Plain Node.js ESM. No agent framework: the interpretation layer is a small,
explicit orchestrator. The deterministic engine remains the only source of
findings. The legacy chat panel is a separate, still-runnable track.

```
src/
  pipeline.js       Check registry + finding construction + span verification
  schema.js         zod contracts: Finding, Paper, Run, CheckResult
  store.js          SQLite findings store (papers, findings, runs)
  verify/span.js    Two-tier normalised span matcher with offsets
  checks/
    stats.js        t/F/chi-square/z tails, rounding tolerances
    scan.js         APA-style statistic scanner
    statcheck.js    p-value recomputation
    grim.js         mean feasibility + paragraph/sentence splitting
    consistency.js  N, percentages, CI/p, F/t
    citations.js    duplicate DOI + DOI identity (network opt-in)
    index.js        the registered rule set
  citations/
    resolve.js      CrossRef/OpenAlex lookup with disk cache
  ingest/
    latex.js        LaTeX -> text, sections, tables, references
    arxiv.js        e-print fetch, gunzip/untar, main-file selection
    text.js         Markdown section derivation
  cli/review.js     deterministic audit CLI
  agents/
    packet.js       evidence packet: finding + one sentence, never full text
    schema.js       strict wire contracts; no finding or severity fields
    validate.js     evidenceId, quote and undecidable-response policy
    prompts.js      interpreter and cross-examiner instructions
    template.js     deterministic control interpreter
    provider.js     live provider resolution (no import until called)
    review.js       Layer 2/3 orchestration
eval/
  run.js            paper-level harness CLI
  set.json          paper cases (planted + clean control)
  statcheck-eval.js statement-level harness for STATCHECK
  ablation.js       template vs model interpretation, same guardrails
  labels/           curated statistic labels + provenance
  oracle.js         finding/expectation matching
  metrics.js        precision, recall, F1, Cohen's kappa

src/index.js        legacy LLM panel (brief -> 3 reviewers -> synthesis)
agents/ skills/     legacy panel prompts
```

### Invariants

1. **Models never produce evidence.** Layer 1 computes it; agents may only
   interpret existing evidence records. The agent schema has no field for a
   finding or a severity, so unknown keys reject the whole response.
2. **Every finding has a locatable span, or it is downgraded.** Normalised
   matching only: a paraphrase is not a quote. Agent quotations go through the
   same matcher, and an unverifiable quote rejects the assessment.
3. **`UNDECIDABLE` is a real answer.** Never coerce a missing input into a
   confident finding. An agent may explain an undecidable record but cannot
   recommend a correction or claim confidence above 0.6.
4. **One source of truth for checks.** Rules return `CheckResult`; the pipeline
   owns severity policy, span verification and drop behaviour.

### Span matching

Two tiers, both normalised rather than fuzzy:

1. whitespace collapsed, typography folded, lowercased;
2. the same with spaces removed entirely.

Tier 2 exists because LaTeX math and prose disagree about spacing: `$p<.05$`
converts to `p<.05`, while an author may write `p < .05`. The method used is
reported so the fallback rate can be counted.

---

## Legacy LLM panel

`src/index.js` still runs the original three-reviewer Gemini panel:

```bash
cp .env.example .env
npm run review
```

It writes `reviews/review-<timestamp>.md`. This track is intentionally
untouched while the deterministic engine is built; it is not the differentiator
and it has the known bugs listed below.

---

## Known limitations

- **Agent quality is unmeasured.** Layers 2–3 are built and guardrailed, but no
  live model is configured in this checkout, so the ablation prints `not run`
  for the agent arm instead of a number. Whether model interpretations beat the
  deterministic template needs human usefulness ratings.
- **The agent layer cannot improve detection by design.** It returns
  assessments, not findings. Its value is explanation and prioritisation, not
  recall.
- **No PDF ingestion.** arXiv submissions that only serve a PDF are rejected
  with an explicit message.
- **Coverage is format-dependent.** `STATCHECK` needs an APA-like statistic with
  a p-value immediately attached. It does not parse regression tables, "t = 2.1,
  df = 28" forms, or p-values reported in a separate table column.
- **`N_CONSISTENCY` cannot tell an error from unstated attrition.** It fires
  when no sample size is shared between abstract and methods, and asks the
  author to reconcile. A paper that analysed 112 of 120 surveyed and said so
  only in the abstract is flagged; that is a request for clarity, not proof of
  misconduct.
- **`PERCENT_SUM` is conservative.** It ignores change language and long table
  blobs. It will miss partitions written as tables.
- **GRIM assumes integer granularity.** It runs only where a Likert-style scale
  is described, and does not attempt to infer granularity for other scales.
- **Real-world accuracy is only partly measured.** `STATCHECK` is calibrated on
  19 audited statements (and the arithmetic matches SciPy and the `statcheck`
  reference labels), but the paper-level eval is still two hand-written
  fixtures. Recall on a random full paper is unknown.
- **The statement corpus is small and curated.** It was assembled from
  published test materials, not sampled from the literature, so it cannot
  estimate prevalence or per-paper recall.
- **Citation integrity is bibliographic, not claim-level.**
  `DUPLICATE_REFERENCE` and `DOI_IDENTITY` check that a DOI is unique and that
  it points at the cited work. Nothing verifies that a cited claim actually
  appears in the cited paper; that needs full-text access and a defensible
  notion of support, neither of which exists yet.
- **`DOI_IDENTITY` is opt-in and conservative.** It needs network access, skips
  short titles, and treats lookup failures as "not checked". It will miss wrong
  DOIs whose resolved title happens to share vocabulary with the reference.
- **Legacy panel bugs remain** (deliberately, to avoid mixing tracks): the
  pattern ledger is inert, a failed reviewer is treated as a review, and the
  verdict is extracted by regex with a silent fallback.

---

## Roadmap

1. **Full-paper labelled corpus.** Statement-level `STATCHECK` is calibrated
   (19 audited items, kappa 1.00). The next step is labelling 10–20 complete
   papers once PDF or JATS ingestion exists, and reporting per-paper agreement.
2. **Measure agent usefulness.** The layer is built; its guardrails are tested.
   The open question is whether a model's interpretations are more useful to a
   reviewer than the deterministic template. That needs a small reader study,
   not another benchmark invented by the author.
3. **Citation integrity, claim level.** DOI identity is built. Next: fetch the
   cited abstract or full text and check whether a claim appears there, with
   `undecidable` when the source is inaccessible.
4. **PDF ingestion.** `unpdf`/`pdf-parse` behind the same `latexToDocument`
   interface, with layout-recovered sections.
5. **Computed verdict.** Derive a recommendation from severity counts and
   verified status, store it, and support revision diffs.

---

## Project notes

- `docs/project-guide.md` — full project description: problem, architecture,
  per-rule computation, tool choices, evaluation limits, and interview prep.
- `.github/workflows/ci.yml` — runs `npm run verify` on Node 20 and 22.

---

## Licence

MIT
