# OpenMLR: claims, evidence and the claims library

Reference notes from dissecting the OpenMLR repo (2026-11-05). Code links point at the copy in this folder.

---

## 1. The pipeline at a glance

```
asset text
 ├─ 1. EXTRACT (one LLM call, effort=high)
 │      → drugName + claims[{id, text, type, searchQuery, location}]
 │      assets over 12k chars are split into ~6k segments; duplicate claims removed by normalized text
 ├─ 2. FETCH ONCE PER DRUG (in parallel)
 │      label (4 separate section queries), FAERS, interactions, claims library,
 │      asset profile (promotional / ISI only / labeling / fragment / scientific)
 ├─ 3. PER CLAIM (8 at a time)
 │      evidence = your reference pack (embedding similarity ≥ 0.35, top 3)
 │               + search routed by claim type (6 results)
 │               + label excerpts if type ∈ {efficacy, indication, dosing, safety}
 │      → VERIFY (LLM entailment, effort=medium) → verdict + cited passage
 ├─ 4. WHOLE-ASSET CHECKS
 │      fair balance + boxed-warning omission (promotional assets only),
 │      off-label, adverse events, interactions, comparative, IP, market claims
 └─ 5. ASSEMBLE findings → severity → sorted (critical first)
```

Orchestrator: [src/lib/pipeline/index.ts](../src/lib/pipeline/index.ts)

---

## 2. What a "claim" is

A **claim** is one statement in the asset that a regulator would want proof for. The first LLM call reads the whole asset and breaks it into these. Each claim is a small record ([schemas.ts:42](../src/lib/schemas.ts#L42)):

| Field | What it holds |
|---|---|
| `id` | `c1`, `c2`, ... |
| `text` | The statement, quoted verbatim from the asset |
| `type` | efficacy, safety, comparative, dosing, indication, mechanism, biomarker, epidemiology, economic, surveillance, other. **Decides where to look for evidence.** |
| `searchQuery` | A rewritten search string: generic drug name + scientific concepts, with brand names and numbers stripped |
| `location` | Where it sits in the asset (heading, bullet, caption) |

### Example: the built-in Ozempic sample

From [public/sample-review.json](../public/sample-review.json):

| id | Claim text | Type | Search query it wrote |
|---|---|---|---|
| c1 | OZEMPIC lowers A1C by up to 1.8% in adults with type 2 diabetes. | efficacy | semaglutide A1C reduction adults type 2 diabetes |
| c2 | In a head-to-head trial, OZEMPIC reduced A1C more than dulaglutide (Trulicity). | comparative | semaglutide dulaglutide head-to-head A1C reduction type 2 diabetes |
| c3 | OZEMPIC reduces the risk of major cardiovascular events ... in adults with type 2 diabetes and established heart disease. | efficacy | semaglutide major cardiovascular events ... |
| c4 | Patients lost significant weight on OZEMPIC | efficacy | semaglutide weight loss adults type 2 diabetes |
| c5 | the #1 prescribed GLP-1 for weight loss. | other | semaglutide GLP-1 receptor agonist prescribing volume weight loss |
| c6 | Once-weekly dosing you take on any day, with or without meals. | dosing | semaglutide once-weekly dosing administration with or without meals |
| c7 | Generally well tolerated, so you can stay on track. | safety | semaglutide tolerability treatment discontinuation persistence |

Things to notice:

- **Taglines and calls to action are not claims.** The headline "Take control of your type 2 diabetes, once weekly" and "Ask your healthcare provider..." were not extracted.
- **One bullet can become two claims.** "Patients lost significant weight on OZEMPIC - the #1 prescribed GLP-1 for weight loss" became c4 (efficacy) and c5 (market position), because they need different kinds of proof.
- **The search query drops the numbers.** c1's query has no "1.8%". A figure like that appears in no indexed document and would make the search return nothing. The number is checked later, by the verifier, against the passages that come back.

### Extraction rules worth knowing ([extract.ts](../src/lib/pipeline/extract.ts))

- A sentence listing several items ("may cause A, B, C and D") is **one** claim, not one per item.
- No claim may be a substring, prefix or truncation of another.
- Each claim must be a whole statement with its subject ("Ozempic may cause X", not "may cause X").
- Biomarker-selected populations are typed `biomarker` even when phrased as an indication.
- Extraction runs at `effort: high` because everything downstream is keyed to the claim set. At low effort the same ISI came back as 8, 9, 13, 18 and 19 claims across runs.

---

## 3. What "evidence" is

Evidence is a **passage**, not a whole document. Each piece ([schemas.ts:80](../src/lib/schemas.ts#L80)):

| Field | Meaning |
|---|---|
| `source` | Which dataset, e.g. `valyu/valyu-pubmed`, `valyu/valyu-drug-labels`, or `reference:<filename>` for your own docs |
| `title` | Document title |
| `url` | Link to the source (empty for your own docs) |
| `snippet` | The passage itself, roughly 1,200 to 2,600 characters, windowed onto the parts that match the claim |
| `publicationDate`, `citationCount` | Used by the citation-quality check |
| `relevance` | Similarity score, only on reference-pack passages |

The verifier LLM sees **only these snippets**. It is told never to use outside knowledge.

### Where evidence comes from, by claim type ([valyu.ts:52](../src/lib/valyu.ts#L52))

| Claim type | Datasets searched |
|---|---|
| efficacy, comparative | ClinicalTrials.gov, PubMed, Wiley |
| safety | DailyMed labels, FAERS |
| dosing, indication | DailyMed labels, PubMed |
| mechanism | Open Targets, PubMed |
| biomarker | Open Targets, PubMed, Wiley |
| epidemiology | WHO, PubMed |
| economic, other | PubMed, Wiley |
| surveillance | Not searched inline; sent to the DeepResearch lane |

On top of that, for **efficacy, indication, dosing and safety** claims, the drug's label excerpts are appended to the evidence.

### Example from the sample

- **c4 "Patients lost significant weight"**: 6 PubMed passages + 2 Ozempic label passages → **supported** (confidence 0.88), citing "semaglutide ... reduced body weight by 10.09%".
- **c1 "lowers A1C by up to 1.8%"**: 6 trial records + 2 label passages, none containing the 1.8% figure → **no_evidence**.
- **c7 "Generally well tolerated"**: 5 label passages → **unsupported**, citing the boxed warning and contraindications for thyroid C-cell tumors.

> The sample file was generated by an older version of the code, which graded `no_evidence` as critical. The current code grades it `unverified`.

---

## 4. Verdicts and severity

The verifier returns a **verdict**; the orchestrator translates it into a **severity** for the reviewer ([index.ts:510](../src/lib/pipeline/index.ts#L510)):

| Outcome | Severity | Meaning |
|---|---|---|
| `supported` | info | The evidence bears the claim out |
| `partial` | warning | Right source, but some element is missing (a figure, a warning) |
| `unsupported` / `contradicted` | critical | The evidence addresses the claim and fails it, or says otherwise |
| `no_evidence` | unverified | Sources were found but don't speak to the claim |
| search returned 0 results | unverified | "No source found": nothing was actually assessed |
| search errored | unverified | "Not checked" |

Key verifier rules ([verify.ts](../src/lib/pipeline/verify.ts)):

- **Absence is not contradiction.** "The evidence doesn't mention X" is `partial` or `no_evidence`, never `contradicted`.
- **Excerpt boundaries are not proof.** Text outside a retrieved window was simply not fetched.
- **Qualitative vs quantitative.** "Improves glycemic control" can be supported by drug-class evidence. "Up to 55%" or "better than drug X" needs evidence for that exact magnitude or comparison.
- **A source's own limitations bind.** If the source says its data is exploratory or uncontrolled, matching numbers don't support a definitive claim.
- **Your own documents are not automatically true.** They're tagged `reference:<filename>` and judged like any other source.

---

## 5. Does the evidence look into files you upload?

There are **two different upload buttons**, and they do opposite jobs:

| Upload | Where | What it's for | Used as evidence? |
|---|---|---|---|
| **Asset file** (PDF, .txt, .md) | Review tab | The document being reviewed. Text is extracted in the browser and becomes the asset text that claims are pulled from. | **No.** It's the source of claims. Footnotes or a reference list inside it are just more text. |
| **Reference pack** | References tab | Your own supporting documents: PI, pivotal papers, data-on-file memos | **Yes**, with the conditions below |

### Conditions for a reference pack to be used

1. **Needs Postgres** (`DATABASE_URL`). Without a database the References tab can't save a pack, and every claim is checked against external sources only ([references.ts:99](../src/lib/references.ts#L99)).
2. **You must pick the pack** in the Review tab before running.
3. **It only feeds per-claim substantiation.** Label, off-label, fair balance and FAERS checks ignore it on purpose, so an outdated PI can't change what the tool thinks the approved indication is.
4. **Text-based PDFs only.** Scans come back empty; there is no OCR.

### How a pack is matched to claims ([references.ts](../src/lib/references.ts))

1. **On upload:** each document is split into ~1,400-character chunks with 200 characters of overlap. Each chunk is embedded (OpenAI `text-embedding-3-small`) and stored.
2. **Per claim:** the claim text is embedded and compared against every chunk in the pack by cosine similarity. The top 3 chunks scoring ≥ 0.35 are kept.
3. **Into the verifier:** those chunks are tagged `reference:<filename>` and placed **first** in the evidence list, ahead of the external search results. The verifier judges them all together.

### What it does NOT do

It does **not** follow the asset's own citation markers. If the asset says "lowers A1C by up to 1.8%³", nothing connects the ³ to reference 3. Matching is purely "which chunks anywhere in the pack read most like this claim".

For segregating claims by the evidence that ships with the asset, this is the biggest thing to build differently: extract the reference marker per claim, map it to the supplied document, and verify against that document's chunks.

---

## 6. Glossary

| Term | Meaning |
|---|---|
| **Claim** | One provable statement extracted from the asset (section 2) |
| **Evidence** | A passage from a source document, handed to the verifier (section 3) |
| **Verdict** | The verifier's answer for one claim: supported / partial / unsupported / contradicted / no_evidence, plus confidence, rationale and the cited passage |
| **Severity** | The verdict translated for the reviewer: critical / warning / unverified / info |
| **Finding** | One row in the reviewer queue. Every claim gets a substantiation finding; whole-asset checks (fair balance, off-label, safety omission ...) add their own. One claim can have several: c2 in the sample has three (substantiation, off-label, comparative). |
| **Label** | The drug's FDA prescribing information from DailyMed, fetched as 4 separate sections (indications, boxed warning/contraindications, warnings and precautions, adverse reactions). Extra evidence for efficacy/indication/dosing/safety claims, and the ground truth for whole-asset checks. |
| **Asset profile** | A classification (promotional, ISI only, labeling, fragment, scientific) that switches the promotional-only checks on or off ([assetProfile.ts](../src/lib/pipeline/assetProfile.ts)) |
| **Reference pack** | Your own supporting documents, used as evidence for substantiation (section 5) |
| **Precedent pack** | FDA enforcement letters. Kept out of substantiation on purpose: a letter quotes the claim it objects to, so it would be the best match for that claim and read as support for it. |
| **Claims library** | Memory of past results (below) |

### The claims library in detail

- **What gets saved:** after each review (database required), every claim that came back **`supported`** is saved with its drug, verdict, evidence and embedding ([db/client.ts:133](../src/lib/db/client.ts#L133)). Failed claims are not remembered.
- **How it's matched:** on the next review for the same drug, each new claim is compared to the library by exact normalized text first, then by embedding similarity ≥ 0.85 ([index.ts:56](../src/lib/pipeline/index.ts#L56)).
- **Reviewer decisions update it:** accept → `confirmed`, reject → `rejected` (never matched again), revision or cleared → back to `provisional`.
- **A match is only a badge** ("✓ library · supported · 92%"). It does **not** skip verification or change the verdict. Every claim is re-checked against fresh evidence every run.

---

## 7. Pieces worth reusing

1. **Search-query rules** ([schemas.ts:46](../src/lib/schemas.ts#L46)): strip the asset's own numbers, timepoints and population labels from the query; keep the outcome words.
2. **Extraction granularity rules** ([extract.ts:50](../src/lib/pipeline/extract.ts#L50)): coordinated lists are one claim; no prefix claims.
3. **Snippet windowing** ([valyu.ts:139](../src/lib/valyu.ts#L139)): pure code, no LLM. Keep the document head, then score 700-character windows by claim keywords (+1) and statistics (+4 for the claim's own figures, +2 for any statistics), and keep the best ones. This is what lets the verifier see the Results section, not just the abstract.
4. **Entailment rules** ([verify.ts:39-97](../src/lib/pipeline/verify.ts#L39-L97)): see section 4.
5. **Record "the search found nothing" before merging in label or pack evidence** (`noSourcesRetrieved`, [index.ts:296](../src/lib/pipeline/index.ts#L296)), so "found nothing" stays distinct from "found something that doesn't support it".
6. **Gate promotional rules on asset type** ([assetProfile.ts](../src/lib/pipeline/assetProfile.ts)): fair balance on a bare ISI or a labeling excerpt flags every clean asset.
7. **Eval corpus** ([eval/corpus/](../eval/corpus/)): clean assets must produce zero criticals; defective assets list the claims that must be flagged. Same approach works for calibrating my tool.
