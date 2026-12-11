# ProofCritic

![Node.js](https://img.shields.io/badge/Node.js-22+-green?logo=node.js)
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
- 182 hermetic tests, a 58-case boundary specification, and per-format
  extraction coverage. `npm run verify` is the quality gate.
- 19/19 audited statistics reproduced (Cohen's kappa 1.00); 6/6 planted defects
  and 0 false positives on a matched clean control.
- Text-based PDF v1. Single-column and verified two-column reading order are
  supported; scanned, encrypted and unverifiable layouts are rejected with
  explicit errors.
- Findings are stored per paper version, and revision diffs match on rule and
  normalised evidence rather than shifting character offsets.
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
| 5. Verdict + store | partial | SQLite findings store per version; revision diffs; computed verdict not yet |

This README describes what exists today, not the target architecture.

---

## What runs now

### Deterministic audit (no API key required)

Requires Node.js 22+.

```bash
npm install
npm run audit -- 1706.03762          # fetch an arXiv e-print
npm run audit -- paper.md            # or audit a local .md / .txt
npm run audit -- paper.pdf           # text-based PDF (single or verified two-column)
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

There are three separate measurements. They are reported independently and are
never folded into one accuracy score.

```bash
npm test                 # 182 unit tests, hermetic
npm run eval             # precision + recall tracks
npm run eval:boundaries  # formal boundary specification (58 cases)
npm run eval:extraction  # ingestion coverage per format
npm run eval:statements  # curated STATCHECK labels
npm run eval:ablation    # template vs model interpretation
```

#### Recall on curated / planted inconsistencies

```bash
npm run eval
```

```
  Recall track — curated / planted inconsistencies

case                 found  tp  fn  fp  n/d
fixture-apa-planted  6      6   0   0   0

  recall: 6/6 = 1.00   (spurious findings on planted cases: 0)
```

This measures one hand-written fixture with six planted defects. It is a
regression check, not a population recall estimate.

#### Precision on clean controls and adjudicated real-input findings

```
  Precision track — clean controls and adjudicated real-input findings

case               found  incons  n/d  n/d ok  tp  fp
fixture-apa-clean  0      0       0    0       0   0
paper-md           2      0       2    2       0   0

  inconsistent findings: 0   true positives: 0   false positives: 0   precision: -
  undecidable findings:  2   adjudicated: 2   unadjudicated: 0
```

The clean control is a matched fixture where any finding would be a false
positive. `paper-md` is the sample manuscript: Pearson `r` is reported in the
abstract and results without degrees of freedom, so `STATCHECK` correctly emits
two adjudicated `undecidable` records. There are **no real-input inconsistency
findings to judge yet**, so inconsistency precision is `-`, not `1.00`. The
harness is ready for more adjudicated papers; the number is not being invented.

Statement-level precision does exist on real published statistics: in the
19-item corpus below, the engine reports 9 inconsistent outcomes with 0 false
positives. That is evidence for the arithmetic on isolated statements, not for
full-paper precision.

#### Extraction coverage per input format

```bash
npm run eval:extraction
```

```
source          chars  sect  expected  recovered  paired  span ok  coverage
markdown        391    2     6         6          6       6        1.00
latex           362    2     6         6          6       6        1.00
pdf             378    2     6         6          6       6        1.00
pdf-two-column  378    2     6         6          6       6        1.00
```

The same six statistics are written in Markdown, LaTeX, a single-column PDF and
a verified two-column PDF. Coverage counts how many survive ingestion **with the
p-value still attached**, plus how many recovered spans locate exactly. This
isolates format loss from detection. The fixtures are deliberately simple; the
PDF numbers do not generalise to tables, three-plus-column layouts or scanned
documents, which are rejected or unsupported.

#### Formal boundary specification

```bash
npm run eval:boundaries
```

`eval/boundaries.json` is the contract. Every case states whether the expected
result is `finding`, `no_finding`, or `undecidable`. The cases pin down the
boundaries the engine had to be explicit about, several of which began as
false positives or scanner gaps on real papers:

- rounding and decision boundaries (`p = .049`, `p = .05`, `p = .051`),
- missing and degenerate degrees of freedom,
- degrees of freedom written outside the parentheses (unsupported, stays silent),
- `chi^2(14, N = 1008)`, Unicode `χ²`, and ASCII `x2` notation,
- missing spaces around `=` and `,`,
- multiple statistics in one paragraph,
- percentages described as change or model scores,
- GRIM without a scale hint,
- `F(1, 28)` paired only with the matching `t(28)`,
- duplicate DOIs with case differences,
- DOI resolution failure treated as "not checked",
- exact, whitespace-normalised, space-insensitive and paraphrase span matching.

All 58 cases currently match their stated outcome. Three are tagged
`regression: true` for bugs the engine actually had: `N =` inside the
chi-square degrees of freedom, stated attrition mistaken for an `N` mismatch,
and change language mistaken for a percentage partition.

#### STATCHECK statement calibration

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

**What the statement numbers mean.** The statement corpus isolates `STATCHECK`
from ingestion: each item is one verbatim reported statistic from a published
paper, labeled with the outcome a careful auditor should assign. Six labels come
from the `statcheck` R package's manually extracted test materials (an
independent implementation); the other thirteen were recomputed with SciPy and
spot-checked. The rule reproduces all nineteen, including the case where we
deliberately differ from the reference: it calls `t(28) = 2.0, p < .05`
consistent, while our interval straddles .05 and we return `undecidable`.

Nineteen curated items is a calibration set, not a population estimate. It says
the arithmetic and the outcome policy are right on audited examples; it does not
say how often the rule is right on a random paper.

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
paper-md             2         2            0    not run

  template : accepted=8 contested=0 rejected=0 errors=0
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

### PDF ingestion (v1)

PDF is an extraction layer, not a second rule set. `src/ingest/pdf.js` produces
the same canonical text and section records that LaTeX produces, so every
existing check runs unchanged. Span offsets refer to the extracted text.

```bash
npm run audit -- paper.pdf
```

Supported: text-based PDFs in a single column, plus two-column body pages whose
item order can be verified. Rejected explicitly:

| Input | Error | Why |
| --- | --- | --- |
| Scanned / image-only | `E_PDF_SCANNED` | No text layer; OCR is out of scope |
| Two-column, unverifiable order | `E_PDF_LAYOUT` | Text order is not column-major and top-to-bottom |
| Password-protected | `E_PDF_ENCRYPTED` | Not decrypted |
| No extractable text | `E_PDF_NO_TEXT` | Nothing to audit |
| Malformed | `E_PDF_INVALID` | File is not a readable PDF |

A two-column page is not trusted just because it has two columns. The extractor
finds the geometric gutter, then checks that the producer's text order reads
left before right and top-to-bottom within each column. Interleaved, right-first
and bottom-to-top streams are rejected rather than spliced into fake sentences.
This is a reading-order check, not a layout reconstruction: tables, footnotes
and running headers are still not recovered.

#### Revision diffs

Findings are stored against `(paperId, version)`. Audit two revisions with the
same `--id` and different `--version`, then compare:

```bash
npm run audit -- draft-v1.md --db data/audit.db --id my-paper --version 1
npm run audit -- draft-v2.md --db data/audit.db --id my-paper --version 2
npm run diff -- data/audit.db my-paper 1 2
```

```
  resolved   (1)
    STATCHECK          t(28) = 1.05, p = .03
  introduced (0)
  persisting (2)
```

Matching is by `ruleId` plus normalised `reported` evidence, not by character
offsets: editing an earlier paragraph shifts every later offset and must not
make unchanged findings look new. Rewording a finding is reported honestly as
one resolved and one introduced record rather than fuzzy-matched into a
persisting one. Pass `--fail-on-new` to make an introduced finding exit
non-zero in CI.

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
findings.

```
src/
  pipeline.js       Check registry + finding construction + span verification
  schema.js         zod contracts: Finding, Paper, Run, CheckResult
  store.js          SQLite findings store (papers, findings, runs)
  diff.js           revision diffing by rule + normalised evidence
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
    pdf.js          text PDF -> text + sections; explicit rejection codes
  cli/review.js     deterministic audit CLI
  cli/diff.js       revision diff CLI
  llm.js            Gemini/Groq/Anthropic/Ollama client (agent layer only)
  agents/
    packet.js       evidence packet: finding + one sentence, never full text
    schema.js       strict wire contracts; no finding or severity fields
    validate.js     evidenceId, quote and undecidable-response policy
    prompts.js      interpreter and cross-examiner instructions
    template.js     deterministic control interpreter
    provider.js     live provider resolution (no import until called)
    review.js       Layer 2/3 orchestration
eval/
  run.js            precision + recall harness CLI
  set.json          paper cases split by measurement track
  boundaries.js     boundary specification runner
  boundaries.json   58 cases: finding / no_finding / undecidable
  extraction.js     per-format ingestion coverage
  extraction.json   shared-statistics fixtures + minimum coverage
  statcheck-eval.js statement-level harness for STATCHECK
  ablation.js       template vs model interpretation, same guardrails
  labels/           curated statistic labels + provenance
  fixtures/         planted, clean, and Markdown/LaTeX/PDF extraction inputs
  oracle.js         finding/expectation matching
  metrics.js        precision, recall, F1, Cohen's kappa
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

## Known limitations

This section is the interview defence: what the engine does not parse, where
ingestion stops, and what the numbers do and do not measure.

### Unsupported statistical forms

- **`STATCHECK` requires an attached APA-style test.** It recognises
  `t/F/r/z/chi-square` with optional degrees of freedom followed by a p-value.
  It does not parse regression tables, `t = 2.1, df = 28`, p-values in a
  separate column, confidence intervals used as the only inference, effect
  sizes without a test statistic, or non-standard notation.
- **Tests are treated as two-sided.** One-tailed p-values are not detected and
  will be compared against a two-sided recomputation. A one-tailed claim can
  therefore produce a false inconsistency.
- **Degrees of freedom are never inferred.** A missing or zero df produces
  `undecidable`, not a guess from the sample size.
- **`GRIM` assumes integer granularity and a stated scale.** It runs only where
  a Likert-style scale is described. Continuous or unbounded scales are skipped.
- **`N_CONSISTENCY` cannot tell an error from unstated attrition.** It fires
  only when abstract and methods share no sample size at all. It is a request
  to reconcile the numbers, not proof of misconduct.
- **`PERCENT_SUM` is deliberately narrow.** It needs a partition cue and rejects
  change language. Partitions written as tables are missed.
- **`F_T_IDENTITY` pairs locally.** It only compares an `F(1, df)` with a nearby
  `t(df)` in the same passage; unrelated statistics in the same paper are not
  paired.
- **`CI_P_CONFLICT` is sentence-local and assumes a 95% interval with a null of
  0 (or 1 for ratios).** It does not parse one-sided intervals, other confidence
  levels, or a CI and p-value reported in different sentences.
- **No multiplicity, power, p-hacking or model-assumption checks.** Those need
  design knowledge the current rules do not have.

### Parser and ingestion boundaries

- **LaTeX is a bounded scanner, not a TeX engine.** It handles sectioning,
  inline/display math, `tabular`, `\bibitem` and `\input`, then flattens math to
  ASCII. Unknown macros keep their arguments and lose their name; complex
  packages, TikZ, custom environments and conditional compilation are not
  interpreted. The output is a best-effort reading, not a rendered document.
- **Markdown sectioning depends on `#` headings.** A `.txt` file with no
  headings runs the checks that do not need sections, but `N_CONSISTENCY` will
  have nothing to compare.
- **PDF v1 is text-based.** Single-column PDFs and two-column pages with a
  verified column-major order are supported. A two-column page is rejected as
  `E_PDF_LAYOUT` when the stream interleaves columns, starts on the right, or
  reads bottom-to-top. Scanned/image-only (`E_PDF_SCANNED`), encrypted
  (`E_PDF_ENCRYPTED`), no-text (`E_PDF_NO_TEXT`) and malformed (`E_PDF_INVALID`)
  files are rejected explicitly. OCR is not attempted.
- **PDF tables, footnotes, running headers and three-plus-column layouts are
  not reconstructed.** The two-column path verifies reading order; it does not
  rebuild a page. PDF text is NFKC-normalised and line-end hyphenation is joined
  only for lowercase continuations. Offsets refer to the extracted text, not to
  PDF coordinates, and repeated headers can remain in the text.
- **arXiv PDF-only submissions are rejected.** LaTeX source is the preferred
  arXiv path because it carries real structure.
- **DOI resolution is opt-in and conservative.** It skips titles shorter than
  three content words, and a network failure or unindexed DOI means "not
  checked", never "wrong". Claim-level citation support is not attempted.

### Evaluation limitations

- **Recall is measured on one hand-written fixture.** Six planted defects, all
  found. This is a regression check, not an estimate of recall on the
  literature.
- **Real-input precision is not yet measured.** The precision track contains one
  clean control and two adjudicated `undecidable` records from the sample
  manuscript. There are zero adjudicated real-input inconsistency findings, so
  the precision number is `-`. The sample is far too small to support a claim
  either way.
- **Adjudication is single-rater.** The `paper-md` labels were assigned by the
  author against the engine's own arithmetic. A credible corpus needs an
  independent second labeler and an agreement statistic.
- **The statement corpus is small and curated.** Nineteen audited items
  calibrate `STATCHECK` arithmetic and outcome policy. They were assembled from
  published test materials, not sampled from the literature, so they cannot
  estimate prevalence or per-paper recall.
- **Extraction coverage uses six statistics per format.** It isolates format
  loss from detection and currently reports 6/6 for Markdown, LaTeX, a
  single-column PDF and a verified two-column PDF. It does not generalise to
  tables, three-plus-column layouts or scanned pages.
- **The 28-paper arXiv smoke test is a false-positive probe.** It produced 0
  findings and 0 errors, but most of those papers report no APA-style statistics,
  so it says little about precision or coverage.
- **The three tracks are not combined.** Recall, precision and extraction
  coverage are reported separately on purpose. Any single "accuracy" number
  would hide which of the three is weak.
- **Boundary cases are hand-authored.** The 58 cases specify current policy and
  guard against known regressions; they are not a random sample of malformed
  manuscripts.
- **Revision diffs are identity-based, not semantic.** Matching uses `ruleId`
  plus normalised `reported` evidence. Rewording a finding produces one resolved
  and one introduced record. Changes in severity or status alone are not shown.
  Both versions must be stored under the same `paperId`.

### Agent layer limitations

- **Agent quality is unmeasured.** Layers 2–3 are built and guardrailed, but no
  live model is configured in this checkout, so the ablation prints `not run`
  for the agent arm instead of a number. Whether model interpretations beat the
  deterministic template needs human usefulness ratings.
- **The agent layer cannot improve detection by design.** It returns
  assessments, not findings. Its value is explanation and prioritisation, not
  recall.

---

## Roadmap

1. **Labelled corpus with two raters.** Start with 5–10 complete papers in one
   domain, label reported statistics rather than whole papers, and report
   agreement alongside precision and recall.
2. **Measure agent usefulness.** The layer is built; its guardrails are tested.
   The open question is whether a model's interpretations are more useful to a
   reviewer than the deterministic template. That needs a small reader study,
   not another benchmark invented by the author.
3. **Citation integrity, claim level.** DOI identity is built. Next: fetch the
   cited abstract or full text and check whether a claim appears there, with
   `undecidable` when the source is inaccessible.
4. **PDF v2.** Table and footnote recovery, and layouts beyond the verified
   two-column case. The rejection policy should stay until the new paths are
   measured.
5. **Computed verdict.** Derive a neutral triage summary from severity counts
   and verified status, store it, and show it next to revision diffs.

---

## Project notes

- `docs/project-guide.md` — full project description: problem, architecture,
  per-rule computation, tool choices, evaluation limits, and interview prep.
- `.github/workflows/ci.yml` — runs `npm run verify` on Node 20 and 22.

---

## Licence

MIT
