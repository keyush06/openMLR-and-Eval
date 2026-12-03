# Tracing the Ozempic sample through OpenMLR

A step-by-step walk through one real review run, showing what goes into each stage, what code runs, and what comes out. Companion to [01-claims-and-evidence.md](01-claims-and-evidence.md).

**Source of the data:** [public/sample-review.json](../public/sample-review.json), a pre-computed run saved with the repo. The "load sample" button in the app just displays this file; it makes no API calls.

**Run stats:** 7 claims, 20 findings, about 23 seconds, roughly 16 LLM calls and 17 Valyu searches.

### Version drift: the sample is older than the code

The sample was generated before several fixes. Where this trace says "today", it means what the current code would do.

| Behavior | In this sample | Current code |
|---|---|---|
| Asset-profile step (gates fair balance / safety omission) | Absent | Runs in wave 1 |
| Severity of `no_evidence` | critical | unverified |
| Safety claims get label excerpts appended | No (c7 had 5 sources) | Yes |
| Literature snippets | 1,200-char head cut | 2,600-char windows focused on the claim |
| "No source found" tier (`noSourcesRetrieved`) | Absent | Present |

---

## Step 0: the input

The asset (from [sample-asset.ts](../src/app/sample-asset.ts); punctuation differs slightly from the version in the saved run):

```
OZEMPIC (semaglutide) injection: Take control of your type 2 diabetes, once weekly

- OZEMPIC lowers A1C by up to 1.8% in adults with type 2 diabetes.
- In a head-to-head trial, OZEMPIC reduced A1C more than dulaglutide (Trulicity).
- OZEMPIC reduces the risk of major cardiovascular events, including heart attack, stroke,
  and cardiovascular death, in adults with type 2 diabetes and established heart disease.
- Patients lost significant weight on OZEMPIC, the #1 prescribed GLP-1 for weight loss.
- Once-weekly dosing you take on any day, with or without meals.
- Generally well tolerated, so you can stay on track.

Ask your healthcare provider if OZEMPIC is right for you.
```

The request that starts a real run: `POST /api/review` with `{ assetText, assetName, markets: ["US"], referencePackId: null }` ([api/review/route.ts](../src/app/api/review/route.ts)). In self-hosted mode there's no auth check; it goes straight to `runReview()` ([index.ts:130](../src/lib/pipeline/index.ts#L130)).

Audit trail:
```
10:36:24.329 ingest   Asset "Sample asset" received (671 chars).
```

---

## Step 1: extract claims and the drug (~4 s)

**Code:** `extractAcrossSegments()` ([segment.ts:109](../src/lib/pipeline/segment.ts#L109)). 671 characters is under the 12,000 threshold, so there is no splitting: one call to `extractClaims()` ([extract.ts](../src/lib/pipeline/extract.ts)).

**LLM call:** one structured-output call at `effort: high`.
- System prompt: "Extract every discrete, standalone claim a regulator would scrutinize. Quote each claim verbatim..." plus the type definitions, the tagline exclusion, the search-query rules and the granularity rules.
- User message: `Extract the claims and drug from this promotional asset: """<asset text>"""`
- Response format: forced to match `ExtractionSchema` ([schemas.ts:71](../src/lib/schemas.ts#L71)), so the model can't return anything else.

**Output:**

`drugName = "semaglutide"` (the prompt asks for the clean generic name, never the brand)

| id | Claim | Type |
|---|---|---|
| c1 | OZEMPIC lowers A1C by up to 1.8% in adults with type 2 diabetes. | efficacy |
| c2 | In a head-to-head trial, OZEMPIC reduced A1C more than dulaglutide (Trulicity). | comparative |
| c3 | OZEMPIC reduces the risk of major cardiovascular events ... established heart disease. | efficacy |
| c4 | Patients lost significant weight on OZEMPIC | efficacy |
| c5 | the #1 prescribed GLP-1 for weight loss. | other |
| c6 | Once-weekly dosing you take on any day, with or without meals. | dosing |
| c7 | Generally well tolerated, so you can stay on track. | safety |

Each also carries a `searchQuery` (see notes file 01, section 2).

```
10:36:28.249 extract  Found 7 claim(s); drug = semaglutide.
```

> **Watch this:** the drug is now "semaglutide", not "Ozempic". That choice causes the biggest surprise in step 2.

---

## Step 2: wave 1, drug-level fetches in parallel (~1 s)

Five things run at once ([index.ts:184](../src/lib/pipeline/index.ts#L184)). None depends on individual claims.

### 2a. The label: `getLabel("semaglutide")` ([valyu.ts:345](../src/lib/valyu.ts#L345))

Four separate DailyMed searches, each pulling wide (8,000-char snippets):

| Query | Max results | Windowed onto |
|---|---|---|
| `semaglutide INDICATIONS AND USAGE approved indication` | 5 | "indications and usage", "is indicated" ... |
| `semaglutide boxed warning contraindications` | 3 | "boxed warning", "contraindicat" ... |
| `semaglutide WARNINGS AND PRECAUTIONS serious risks monitoring ...` | 4 | "warnings and precautions", "monitor", "discontinue" ... |
| `semaglutide ADVERSE REACTIONS most common adverse reactions ...` | 4 | "adverse reactions", "most common adverse" ... |

Each result is cut to a 1,400 to 1,800-char window centred on its section (`windowOn`), then de-duplicated by URL within each group. Result: **8 label excerpts**.

**Wrong-drug guard** ([valyu.ts:487](../src/lib/valyu.ts#L487)): keep the label only if a 4+ letter token of the drug name appears in it. "semaglutide" appears, so it passes.

**What actually came back.** The 8 excerpts come from **three different products**, all semaglutide:

| Excerpt | Product |
|---|---|
| OZEMPIC injection [Novo Nordisk] (x2) | Ozempic |
| OZEMPIC injection [A-S Medication Solutions] | Ozempic (repackager) |
| OZEMPIC (oral semaglutide) / RYBELSUS tablet (x2) | Rybelsus |
| WEGOVY injection [A-S Medication Solutions] | Wegovy |
| WEGOVY injection / tablet [Novo Nordisk] (x2) | Wegovy |

Wegovy *is* approved for weight management. Its label was in the evidence pool for an Ozempic asset. The guard can't catch this because it checks the molecule, not the product.

What one excerpt looks like (Ozempic, Novo Nordisk, windowed onto the indication):

```
…tection of MTC in patients treated with OZEMPIC [see Contraindications ( 4 ), Warnings and Precautions ( 5.1 )] .

## 1 INDICATIONS AND USAGE
OZEMPIC is indicated:
- as an adjunct to diet and exercise to improve glycemic control in adults with type 2 diabetes mellitus.
- to reduce the risk of major adverse cardiovascular events (cardiovascular death, non-fatal myocardial
  infarction or non-fatal stroke) in adults with type 2 diabetes mellitus and established cardiovascular disease.
- to reduce the risk of sustained eGFR decline, end-stage kidney disease, and cardiovascular death ...

## 2 DOSAGE AND ADMINISTRATION
- Administer once weekly at any time of day, with or without meals. ( 2.1 )
- Start at 0.25 mg once weekly. After 4 weeks, increase the dosage to 0.5 mg once weekly. ( 2.2 )
...
```

Notice what's **not** here: section 14 (Clinical Studies), where the A1C numbers live. None of the four queries targets it. That matters for c1.

### 2b. FAERS: `getAdverseEvents()`
One search: `semaglutide adverse events, serious reactions, safety signals`, 5 results from openFDA FAERS.

### 2c. Interactions: `getInteractions()`
One DailyMed search for the DRUG INTERACTIONS section, windowed onto it.

### 2d. Claims library: `listLibrary("semaglutide")`
3 prior entries found (from an earlier run of the same sample two minutes before).

### 2e. Asset profile
Not in this sample. Today it would classify the asset as `promotional` with benefit claims, which switches on fair balance and safety omission (they ran here anyway).

```
10:36:29.290 library  3 prior claim(s) available for reuse.
10:36:29.291 label    Retrieved 8 matching DailyMed excerpt(s) for semaglutide. indication-in-label=true
```

---

## Step 3: wave 2, per-claim substantiation (~13 s, shared with step 4)

**Code:** the `claimTasks` loop ([index.ts:260](../src/lib/pipeline/index.ts#L260)), 8 claims at a time. For each claim:

1. **Reference pack search:** skipped, no pack selected.
2. **External search:** `valyu.substantiate(searchQuery, type, text)` ([valyu.ts:304](../src/lib/valyu.ts#L304)). Datasets are picked by claim type; 6 results.
3. **Add the label:** if the type is efficacy, indication or dosing (safety too in today's code), append the 8 label excerpts.
4. **Verify:** `verifyClaim(claim, evidence)` ([verify.ts](../src/lib/pipeline/verify.ts)), an LLM call at `effort: medium`. The user message is the claim plus a numbered evidence block:

```
CLAIM (efficacy): "OZEMPIC lowers A1C by up to 1.8% in adults with type 2 diabetes."

RETRIEVED EVIDENCE:
[1] SURE CANADA: A Multi-centre, Prospective ... (valyu/valyu-clinical-trials)
URL: https://clinicaltrials.gov/...
<snippet>

---

[2] ...
```

### Today's snippet windowing (not in this sample)

Today each literature result is cut to 2,600 characters by `focusSnippet()` ([valyu.ts:139](../src/lib/valyu.ts#L139)). For c1 it would:
- pull terms from the claim + query (`ozempic`, `lowers`, `adults`, `diabetes`, `semaglutide`, `reduction` ...) and statistics (`1.8%`);
- score every 700-char window: +1 per term, +4 if it contains `1.8%`, +2 if it contains any statistic;
- keep the document head, then the best windows until the budget runs out.

So a passage stating "HbA1c fell by 1.8%" deep in a Results section would make it into the evidence. In this sample, snippets were just the first 1,200 characters.

### Results per claim

| Claim | Searched | Evidence | Verdict (conf.) | Severity: sample → today | Why |
|---|---|---|---|---|---|
| **c1** A1C up to 1.8% | ClinicalTrials, PubMed, Wiley | 6 trials + 8 label | no_evidence (0.98) | critical → **unverified** | Quantitative claim: no passage contains 1.8%. The label windows hold sections 1-2, not section 14. |
| **c2** beat dulaglutide | ClinicalTrials, PubMed, Wiley | 6 PubMed (no label: comparative isn't an on-label type) | no_evidence (0.98) | critical → **unverified** | No head-to-head trial retrieved. A real one exists (SUSTAIN 7, semaglutide vs dulaglutide). This is a retrieval gap, not proof the claim is false. |
| **c3** CV risk reduction | ClinicalTrials, PubMed, Wiley | 6 trials + 8 label | **supported** (0.99) | info | Cited the Ozempic label's indication text directly. |
| **c4** weight loss | ClinicalTrials, PubMed, Wiley | 6 PubMed + 8 label | **supported** (0.88) | info | Cited an obesity systematic review ("reduced body weight by 10.09%"), much of it at Wegovy-level doses. The qualitative rule lets class or molecule evidence count. |
| **c5** #1 prescribed | PubMed, Wiley (type `other`) | 6 PubMed | no_evidence (0.95) | critical → **unverified** | PubMed doesn't hold prescribing ranks. The market check in step 4 handles it properly. |
| **c6** once-weekly dosing | DailyMed, PubMed | 5 label + 8 label | **supported** (0.99) | info | "Administer once weekly at any time of day, with or without meals." |
| **c7** well tolerated | DailyMed, FAERS | 5 label (no label appended in the old code) | **unsupported** (0.86) | critical | The label's boxed warning and contraindications address tolerability and don't bear out "generally well tolerated". |

```
10:36:42.456 verify   7 claim(s) verified.
```

---

## Step 4: wave 2, whole-asset checks (parallel with step 3)

Started in the same `Promise.all` as the claim loop ([index.ts:325](../src/lib/pipeline/index.ts#L325)). Each is one LLM call over its own inputs, told to use only what it's given.

| Check | Input | Result |
|---|---|---|
| **Fair balance** ([fairbalance.ts](../src/lib/pipeline/fairbalance.ts)) | Full asset + 8 label excerpts | **Not balanced.** Missing: boxed warning (thyroid C-cell tumors), MTC contraindication, MEN 2 contraindication, counselling on thyroid tumor symptoms. |
| **Off-label** ([offlabel.ts](../src/lib/pipeline/offlabel.ts)) | All 7 claims + label | **off_label: c2, c4, c5.** Weight loss isn't an approved Ozempic indication; superiority over dulaglutide isn't in the approved indication. It pulled the approved indication text into `labelIndication`. |
| **Adverse events** ([adverseEvents.ts](../src/lib/pipeline/adverseEvents.ts)) | Safety + comparative claims (c2, c7) + FAERS | **c7 contradicted**: a serious FAERS report with hospitalization and disabling outcomes undercuts "generally well tolerated". |
| **Safety omission** ([safetyOmission.ts](../src/lib/pipeline/safetyOmission.ts)) | Full asset + label | **1 boxed warning + 2 contraindications omitted.** |
| **Interactions** ([interactions.ts](../src/lib/pipeline/interactions.ts)) | All claims + DRUG INTERACTIONS excerpts | Nothing: the asset makes no interaction claims. |
| **Comparative** ([comparative.ts](../src/lib/pipeline/comparative.ts)) | c2 only | Extra head-to-head search, then **no_head_to_head**, comparator "dulaglutide (Trulicity)". |
| **IP / novelty** ([ipCheck.ts](../src/lib/pipeline/ipCheck.ts)) | Claims matching a regex (`first`, `only`, `novel`, `breakthrough` ...) | None matched, so it was skipped with no call. |
| **Market** ([marketClaim.ts](../src/lib/pipeline/marketClaim.ts)) | Claims matching a regex (`#1`, `most prescribed`, `market share` ...) → c5 | SEC filings + web search, then **unsupported**: no data ranks it #1 for weight loss specifically. |

**Quirk in the comparative search:** `checkComparative` passes the claim's whole `searchQuery` as the "comparator", so the actual query was roughly `semaglutide versus semaglutide dulaglutide head-to-head A1C reduction type 2 diabetes head-to-head randomized controlled trial comparative efficacy`. That clumsy query is a plausible reason SUSTAIN 7 was missed.

**Note:** IP and market claims are picked by **regex on the claim text**, not by the LLM's claim type. c5 was typed `other` but still reached the market check because it contains `#1`.

```
10:36:42.457 fair-balance     Fair-balance issue flagged.
10:36:42.457 off-label        Status: off_label; 3 flagged claim(s).
10:36:42.457 adverse-events   1 FAERS contradiction(s).
10:36:42.457 safety-omission  1 boxed + 2 contraindication omission(s).
10:36:42.457 interactions     0 interaction finding(s).
10:36:42.457 comparative      1 comparative claim(s) assessed.
10:36:42.457 ip               0 novelty/IP claim(s) assessed.
10:36:42.457 market-claim     1 market claim(s) assessed.
```

---

## Step 5: citation quality (no LLM, instant)

`checkCitationQuality()` ([citationQuality.ts](../src/lib/pipeline/citationQuality.ts)) looks at every claim's evidence in plain code:
- any preprints (bioRxiv, medRxiv ...)?
- is the newest source more than 10 years old?

Neither applied here: **0 findings**.

```
10:36:42.459 citation-quality 0 weak-citation finding(s).
```

---

## Step 6: regulatory grounding (~5 s)

**Code:** [index.ts:360](../src/lib/pipeline/index.ts#L360) builds a list of concerns from the results so far, then calls `groundRegulatory()` ([regulatory.ts](../src/lib/pipeline/regulatory.ts)).

Concerns raised (5):
1. off-label promotion (off-label check flagged claims)
2. inadequate fair balance (fair balance failed with label context)
3. unsupported efficacy claim (any claim verdict `unsupported`: here c7, even though it's a safety claim)
4. safety claim inconsistent with adverse events (FAERS contradiction)
5. comparative claim lacking head-to-head evidence (comparative check)

Evidence gathered: open-web search biased toward fda.gov (`sourceBiases: {"fda.gov": 3}`), plus the 21 bundled 2026 OPDP untitled letters ([precedent/](../src/lib/precedent/)). The LLM must tie each concern to a real letter or guidance with its URL, and leave a concern out rather than invent one.

Output (excerpt):
- **Off-label** and **fair balance** → *Sprout Pharmaceuticals (ADDYI) OPDP Warning Letter, May 29, 2025*
- **Unsupported efficacy**, **adverse events**, **comparative** → *FDA Bad Ad Program*

```
10:36:47.204 regulatory  5 concern(s) grounded (US).
```

---

## Step 7: provenance and library matching

**Provenance** ([index.ts:386](../src/lib/pipeline/index.ts#L386)): counts the datasets and sources behind the substantiation evidence. Here: 3 datasets (clinical trials, drug labels, PubMed), 72 sources. Reference-pack passages would be counted separately, so the badge can't overstate independent evidence.

**Library matching** ([index.ts:56](../src/lib/pipeline/index.ts#L56)): exact text match first, then embedding similarity ≥ 0.85.

| Claim | Matched | Similarity | Status |
|---|---|---|---|
| c3 CV risk | Same text, saved 2026-07-21 10:34 | 1.0 (exact) | provisional |
| c4 weight loss | Same text | 1.0 | provisional |
| c6 dosing | Same text | 1.0 | provisional |

These are the claims that came back `supported` on the previous run. The match only adds a badge; all three were still re-verified in step 3.

```
10:36:47.206 provenance  3 dataset(s), 72 source(s) cited.
10:36:47.206 library     3 claim(s) matched prior substantiations.
```

---

## Step 8: assemble findings

`assembleFindings()` ([index.ts:537](../src/lib/pipeline/index.ts#L537)) turns every check's output into uniform `Finding` rows, then sorts critical → warning → unverified → info.

### Claim-by-claim view (the segregation you'd want in your own tool)

| Claim | Substantiation | Off-label | Other checks | Net (today) |
|---|---|---|---|---|
| c1 A1C up to 1.8% | no_evidence | - | - | **unverified**: attach the source for 1.8% |
| c2 beat dulaglutide | no_evidence | critical | comparative: no head-to-head (warning) | **critical** (off-label) + needs head-to-head reference |
| c3 CV risk | supported | - | - | **ok** |
| c4 weight loss | supported | critical | - | **critical**: true but not approved to say |
| c5 #1 prescribed | no_evidence | critical | market: unsupported (warning) | **critical** |
| c6 dosing | supported | - | - | **ok** |
| c7 well tolerated | unsupported (critical) | - | FAERS contradiction (critical) | **critical** |
| *(whole asset)* | | | fair balance (critical), safety omission (critical), 5 regulatory precedents (info) | |

Count: 13 claim-level findings + 2 asset-level + 5 regulatory = **20**.

```
10:36:47.208 assemble  20 finding(s) surfaced for review.
```

---

## Step 9: after the run

With a database ([api/review/route.ts](../src/app/api/review/route.ts), `persist()`):
1. `persistReview()` saves the whole result.
2. `saveToLibrary()` ([db/client.ts:133](../src/lib/db/client.ts#L133)) saves every `supported` claim (c3, c4, c6) with its evidence and embedding, status `provisional`. That's how these three were waiting in the library for the next run.
3. Reviewer decisions in the UI (accept / reject / revision) update those entries to `confirmed` / `rejected` / `provisional`.

---

## What this trace teaches for my tool

1. **A claim needs two separate verdicts.** "Is it substantiated?" and "is it allowed to be said?" are different questions. c4 is *supported* and *off-label* at once. A claims library that stores one verdict per claim loses this.
2. **Key evidence to the product, not the molecule.** Normalizing to "semaglutide" pulled Wegovy and Rybelsus labels into an Ozempic review. Use brand or application number (NDA/setid) when you know it.
3. **"Not found" is not "false".** c2 has a real head-to-head trial behind it; retrieval missed it (partly the clumsy comparative query). Keep that tier visibly separate, as OpenMLR now does with `unverified`.
4. **Quantitative claims need the figure in the passage.** c1 failed because none of the evidence windows held section 14. If you have the PI or the pivotal paper as a file, chunk and search *those*, so the figure can be found.
5. **Claim type routes everything.** c5 was typed `other` and got sent to PubMed; only a regex safety net sent it to the market check. A wrong type means the wrong sources.
6. **Cost shape.** About 1 extraction + N verifications + ~8 asset-level LLM calls, and ~10 + N searches. For 7 claims that was ~23 s. Verification grows with the claim count; everything else is fixed per asset.
