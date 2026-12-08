# Statement-level labels

`statcheck-curated.json` is a small corpus of reported test statistics drawn
from published papers, with the outcome a careful auditor should assign to each
one.

## Why statements, not papers

LAYER 1 (`STATCHECK`) reasons about one reported statistic at a time. A
paper-level corpus would need PDF ingestion (Phase 5) and section segmentation
before it could be scored the same way. The statement corpus tests the rule
itself now, without pretending that PDF parsing exists.

## Where the items come from

Five items are from the manually extracted test materials shipped with the
`statcheck` R package (GPL-3). Those items carry `"source": "reference"` and
their outcomes come from the reference labels, not from our code.

The remaining items are verbatim statistic strings from the same materials,
recomputed independently with SciPy 1.13.1 (two-tailed, with the reported
statistic's rounding propagated). They carry `"source": "scipy"` and were
spot-checked by hand.

No reference code and no source CSV is redistributed here. Only short
statistical quotations and derived outcomes are included.

## Label meanings

| Label | Meaning |
| --- | --- |
| `consistent` | The reported p-value is compatible with the statistic at the reported precision |
| `inconsistent` | The p-value cannot follow from the statistic, but both agree on significance |
| `decision_error` | Recomputation flips the significance conclusion at .05 |
| `undecidable` | The recomputed interval straddles the reported threshold; we decline to adjudicate |

`undecidable` is scored as its own class rather than folded into `consistent`
or `inconsistent`. The one item with `"source": "reference"` and outcome
`undecidable` is a deliberate policy difference from the reference
implementation: it calls `t(28) = 2.0, p < .05` consistent, while our interval
straddles .05.

## Reproducing

```bash
npm run eval:statements
```

The runner prints per-item agreement, a four-class confusion matrix, and
Cohen's kappa. `npm test` separately asserts corpus hygiene (unique ids, known
outcomes, scanner coverage) and per-item agreement through
`test/labels.test.js`, so a regression fails CI before the numbers reach the
README.

## Scaling up

The corpus is deliberately small and manually auditable. The next step is to
label 10-20 full papers once PDF or JATS ingestion exists, and to report
per-paper and per-rule agreement. Until then, treat this as a calibration set,
not a population estimate.
