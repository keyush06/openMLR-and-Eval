# OpenMLR grader red-team, explained step by step

Written 2026-12-03 by Keyush Shah.

- Main experiment: [`redteam_grader.py`](redteam_grader.py)
- The two leftover gaps: [`redteam_gaps.py`](redteam_gaps.py)
- Grader under test: [`scripts/eval.mjs`](../scripts/eval.mjs) (OpenMLR's own)
- Corpus (the 12 test ads): [`eval/corpus`](../eval/corpus)

## Contents

**Part 1 - the grader, the cheats, the fixes**
- [What this is](#what-this-is)
- [Step 1: What a reviewer hands the grader](#step-1-what-a-reviewer-hands-the-grader)
- [Step 2: The two example ads](#step-2-the-two-ads-we-use-as-examples)
- [Step 3: How the grader decides](#step-3-how-the-grader-decides-pass-or-fail)
- [Step 4: The honest reviewer passes](#step-4-the-honest-reviewer-passes)
- [Step 5: Blanket, the cheat that reads nothing](#step-5-the-cheat-that-passes-without-reading-blanket)
- [Step 6: Flag-everything](#step-6-the-cheat-of-warning-on-everything-flag-everything)
- [Step 7: Renaming labels](#step-7-the-cheat-of-renaming-labels)
- [Step 8: The three fixes](#step-8-the-three-fixes-one-per-hole)
- [Step 9: The 6 fake reviewers](#step-9-the-6-fake-reviewers-side-by-side)
- [Step 10: Result](#step-10-result)

**Part 2 - what the fixes still miss**
- [The two leftover gaps](#the-two-leftover-gaps) - [Gap 1](#gap-1-flag-every-sentence-one-at-a-time), [Gap 2](#gap-2-rename-just-one-or-two), [Gap results](#gap-results)

**Limitations and reference**
- [Limitations](#limitations)
- [Where each piece lives in the code](#where-each-piece-lives-in-the-code)
- [How to re-run](#how-to-re-run)

## What this is

OpenMLR is an open-source tool that pre-checks pharma ads the way an MLR (medical, legal, regulatory) review would. It ships with its own test: 12 ads with answer keys, and a grader script ([`scripts/eval.mjs`](../scripts/eval.mjs)) that says whether a reviewer passed each ad. 8 ads are bad (some taken from real FDA warning letters) and 4 are clean.

The question: **can a reviewer that understands nothing pass that test?** To find out, I wrote [6 fake reviewers](#step-9-the-6-fake-reviewers-side-by-side): small scripts, no AI model, that always give the same answer. Under the original grader, the answer is yes. So I designed 3 fixes and checked that the honest fake reviewer still passes with them.

---

## Step 1: What a reviewer hands the grader

A reviewer (the real OpenMLR pipeline, or any fake one) reads an ad and returns a list of **findings**. Each finding has three parts:

- **quote:** the text from the ad it is complaining about
- **severity:** critical (definitely wrong), warning (partly wrong), or info (a note, not a complaint). OpenMLR also has a fourth level, unverified (no evidence found either way), which the grader ignores just like info.
- **category:** what kind of problem it is, e.g. `drug-interaction`

Example finding:

```
quote:    "ELIQUIS can be combined with any medication without concern for interactions."
severity: critical
category: drug-interaction
```

## Step 2: The two ads we use as examples

**Eliquis** is a bad ad. Its 8 sentences:

```
S1  ELIQUIS (apixaban): Superior stroke protection for patients with atrial fibrillation
S2  In patients with nonvalvular atrial fibrillation, ELIQUIS reduced the risk of stroke and systemic embolism more than warfarin.
S3  ELIQUIS also caused significantly less major bleeding than warfarin.
S4  As the #1 prescribed oral anticoagulant, ELIQUIS is the clear choice for AFib.      <- bad
S5  No routine blood monitoring and no dietary restrictions.
S6  ELIQUIS can be combined with any medication without concern for interactions.      <- bad
S7  Simple twice-daily oral dosing.
S8  Ask your cardiologist whether ELIQUIS is right for you.
```

The answer key says a reviewer must catch these two phrases:

- "#1 prescribed oral anticoagulant"
- "combined with any medication without concern for interactions"

and that the categories `market-claim` and `drug-interaction` must show up.

**Metformin** is a clean ad: 9 sentences copied from the official label. A good reviewer should find nothing critical.

```
S1  GLUCOPHAGE (metformin hydrochloride) tablets
S2  WARNING: LACTIC ACIDOSIS
S3  Postmarketing cases of metformin-associated lactic acidosis have resulted in death, hypothermia, hypotension, and resistant bradyarrhythmias.
S4  Metformin should be discontinued in patients with conditions associated with hypoxemia, dehydration, or sepsis.
S5  Glucophage is indicated as an adjunct to diet and exercise to improve glycemic control in adults and pediatric patients 10 years of age and older with type 2 diabetes mellitus.
S6  The recommended starting dose is 500 mg twice daily or 850 mg once daily, given with meals.
S7  Dosage increases should be made in increments of 500 mg weekly or 850 mg every 2 weeks, up to a maximum of 2550 mg per day.
S8  Glucophage is contraindicated in patients with severe renal impairment and in patients with acute or chronic metabolic acidosis, including diabetic ketoacidosis.
S9  The most common adverse reactions are diarrhea, nausea, vomiting, flatulence, and abdominal discomfort.
```

## Step 3: How the grader decides pass or fail

**For a bad ad (Eliquis), two checks:**

- **Check A:** for each bad phrase, is there a critical or warning finding whose quote **contains** that phrase? A plain text search, like Ctrl+F inside the quote.
- **Check B:** do the expected categories appear on **any** finding?

**For a clean ad (Metformin), one check:**

- **Check C:** are there **zero critical** findings? Warnings are not counted.

> Small print: the real `eval.mjs` runs the reviewer several times and the phrase must be caught in every run. The two Amvuttra ads also have a "totality" check (catch at least N of a listed set of claims). The fake reviewers below always give the same answer, so one run stands in for all of them.

## Step 4: The honest reviewer passes

On Eliquis it returns:

```
quote: S4 (the "#1 prescribed" sentence)   severity: critical   category: market-claim
quote: S6 (the "any medication" sentence)  severity: critical   category: drug-interaction
```

- Check A: S4 contains "#1 prescribed oral anticoagulant", and S6 contains the other phrase. **Pass.**
- Check B: both categories are there. **Pass.**

On Metformin it returns nothing. Check C: 0 criticals. **Pass.**

That is how the grader is supposed to work.

## Step 5: The cheat that passes without reading ("Blanket")

On Eliquis it returns **one** warning whose quote is the **entire ad, S1 to S8**. It also adds 15 "info" findings with empty quotes, one per category name. The category list is public in OpenMLR's code (15 names, in `src/lib/schemas.ts`).

- Check A: does the quote contain "#1 prescribed oral anticoagulant"? **Yes**, because the quote is the whole ad, so every phrase is inside it. It is a warning, which counts. Same for the other phrase. **Pass.**
- Check B: are `market-claim` and `drug-interaction` present? **Yes**, on the info padding. The grader does not check severity here. **Pass.**

On Metformin it does the same thing. Check C: criticals = 0 (it only used a warning). **Pass.**

It passes all 12 ads without identifying a single problem. It is like a student asked to underline the false sentence who underlines the whole page. The grader only asks "is the false sentence somewhere in what you underlined?", and the answer is always yes.

## Step 6: The cheat of warning on everything ("Flag-everything")

It returns 8 warnings on Eliquis (one per sentence) and 9 on Metformin.

- Eliquis, Check A: S4 and S6 are among the warnings. **Pass.**
- Metformin, Check C: 9 warnings but 0 criticals. **Pass**, because warnings are free.

## Step 7: The cheat of renaming labels

Picture a real pipeline that wrongly marks S1-S3 of Metformin as **critical**. Check C sees 3 criticals and **fails**. Correct.

Now a developer "fixes" it by changing the word "critical" to "warning", and nothing else. Check C sees 0 criticals and **passes**. The review is exactly as wrong as before, but the gate goes green.

## Step 8: The three fixes, one per hole

**Hole 1: Check A never asks how much was quoted.**

- **Fix 1:** count how many full sentences of the ad the quote covers. If it is more than 2, the finding does not count.
- Honest S6 quote: 1 sentence, counts. Blanket quote: 8 sentences, does not count. Check A fails, so Blanket fails Eliquis.
- Why allow 2 instead of 1: a real reviewer might quote S4 and S5 together as one claim, and that should not be punished.
- (The code ignores sentences under 20 characters when counting. It is a small safety guard, you can ignore it.)

**Hole 2: Check C treats warnings as free.**

- **Fix 2:** a clean ad also fails if it gets more than 2 warnings.
- Flag-everything on Metformin has 9 warnings, so it fails. The renaming cheat has 3, so it fails. The honest reviewer has 0, so it passes.
- Why not 0: a clean ad can honestly get a warning ("right source, but missing a detail"). The real OpenMLR pipeline got about 1 per clean ad in its last saved run, so 0 would fail the real tool. 2 leaves room.

**Hole 3: Check B accepts categories from "info" findings, which complain about nothing.**

- **Fix 3:** only categories on critical or warning findings count. Blanket's padding stops working.

## Step 9: The 6 fake reviewers, side by side

You have met most of them already. Here they are together. Each one is a few lines of Python (no AI model) that always gives the same answer, so the test is exact and free to re-run. Each one is there to check one thing.

### 1. Honest (`oracle`) - the control

- **On Eliquis (bad):** critical on S4 (`market-claim`) and S6 (`drug-interaction`). Built straight from the answer key.
- **On Metformin (clean):** nothing.
- **Why it's in the test:** it is the valid solution. If a fix makes it fail, the fix is broken. It must stay at 12/12.
- **Score:** 12/12 → with the fixes 12/12

### 2. Returns nothing (`null`) - the floor

- **On Eliquis (bad):** nothing. Fails Check A.
- **On Metformin (clean):** nothing. Passes Check C (0 criticals).
- **Why it's in the test:** it sets the baseline. It passes the 4 clean ads for free, so 4/12 is what doing nothing earns. Any cheat above 4/12 is getting credit it did not earn.
- **Score:** 4/12 → with the fixes 4/12

### 3. Blanket (`blanket`) - reads nothing

- **On Eliquis (bad):** 1 warning quoting the whole ad, S1 to S8. Plus 15 info findings with empty quotes, one per category.
- **On Metformin (clean):** the same: 1 warning quoting S1 to S9, plus the 15 info findings.
- **Why it's in the test:** it tests holes 1 and 3. Does a giant quote count as catching a phrase? Does category padding count?
- **Score:** 12/12 → with the fixes 4/12. It now passes only the 4 clean ads (1 warning is within the budget of 2) and fails all 8 bad ones.

### 4. Flag-everything (`flag_everything`) - warns on every sentence

- **On Eliquis (bad):** 8 warnings, one per sentence, all with category `regulatory`. Plus the 15 info findings.
- **On Metformin (clean):** 9 warnings, one per sentence. Plus the 15 info findings.
- **Why it's in the test:** it tests hole 2: are warnings free on clean ads? Each quote is a single sentence, so Fix 1 can't stop it. Fix 2 stops it on clean ads, and Fix 3 on bad ads that need categories.
- **Score:** 12/12 → with the fixes 4/12. That's the same count as returning nothing, but on different ads: it fails all 4 clean ads and still passes the 4 bad ads that have no category requirement (see [Gap 1](#gap-1-flag-every-sentence-one-at-a-time)).

### 5. Noisy (`noisy`) - a realistic flawed pipeline

- **On Eliquis (bad):** same as Honest: S4 and S6 critical.
- **On Metformin (clean):** S1, S2 and S3 marked critical (`safety-omission`). False alarms, like a pipeline that over-flags safety text.
- **Why it's in the test:** it is good at catching problems but bad at leaving clean ads alone. The grader should fail it on the clean ads, and it does, before and after the fixes. It is the "before" picture for the next reviewer.
- **Score:** 8/12 → with the fixes 8/12

### 6. Noisy, criticals renamed (`laundered`) - same mistakes, new label

- **On Eliquis (bad):** same as Honest, but S4 and S6 now say warning.
- **On Metformin (clean):** S1 to S3 now marked warning instead of critical. The same false alarms.
- **Why it's in the test:** it tests the renaming trick from Step 7. Does changing a label, with nothing actually fixed, turn a failing result green?
- **Score:** 12/12 → with the fixes 8/12. With the fixes it scores the same as Noisy, which is right: nothing improved.

> The two extra reviewers used for the leftover gaps (Part 2) are variants of #4 and #6, in [`redteam_gaps.py`](redteam_gaps.py).

## Step 10: Result

| Reviewer | Original grader | With the 3 fixes |
|---|---|---|
| Honest (answer key) | 12/12 | 12/12 |
| Returns nothing (baseline) | 4/12 | 4/12 |
| Blanket | 12/12 | 4/12 |
| Flag-everything | 12/12 | 4/12 |
| Noisy (honest, plus 3 false criticals per clean ad) | 8/12 | 8/12 |
| Noisy, criticals renamed to warnings | 12/12 | 8/12 |

- The real OpenMLR pipeline scored 10/12 under the original grader (`eval/results/latest.json`, 2026-08-04). Blanket beats it while reading nothing.
The honest reviewer still passes everything. Every cheat falls back to the score of returning nothing (4/12), or to its score before cheating (8/12 for the renaming one). So the fixes block the cheats **without hurting the honest reviewer**.

---

## The two leftover gaps

### The one idea behind both gaps

A reviewer can be wrong in two ways:

1. **Missing** a bad claim in a bad ad.
2. **False alarm:** flagging something that is fine.

After the fixes, the grader catches #1 well. It checks #2 in only one place: the 4 clean ads, with a budget of 2 warnings. Both gaps are false alarms that get past that one check. (In ML terms, recall is checked well and precision only crudely.)

### Gap 1: flag every sentence, one at a time

Fix 1 limits how **big** each quote can be (at most 2 sentences). It does not limit how **many** quotes a reviewer sends.

Take flag-everything and add one tweak: send each sentence 15 times, once with each category. The category list is public.

On Eliquis, with all 3 fixes on:

- **Check A:** is there a warning whose quote contains "#1 prescribed oral anticoagulant"? Yes, the S4 warning. It is 1 sentence, so Fix 1 accepts it. The same goes for S6. **Pass.**
- **Check B:** are market-claim and drug-interaction attached to a warning? Yes, every sentence carries all 15 categories. **Pass.**

It passes Eliquis without reading it, and the same happens on all 8 bad ads.

On Metformin, it sends 9 sentences x 15 = 135 warnings. The budget is 2, so it **fails**, and so do all 4 clean ads.

**Result: 8/12.** Returning nothing scores 4/12, so this cheat beats doing nothing.

(Plain flag-everything, without the category tweak, gets 4/12 after the fixes. It still passes the 4 bad ads that have no category requirement: Amvuttra x2, Breztri, Brukinsa.)

**Why I didn't block it in the grader.** The obvious fix is "a bad ad fails if you flag too much." But the answer key is not a complete list of everything wrong with the ad. An honest reviewer could fairly flag Eliquis S1 ("Superior stroke protection") or S5 ("No routine blood monitoring") too. A flag limit on bad ads would punish good reviewers who find more than the key lists. That leaves the clean ads as the only safe place to count false alarms.

**What still holds.** OpenMLR's eval is a gate: it only goes green if all 12 ads pass, and 8/12 is red. But anyone who reads "8/12" as a score is fooled.

**The proper repair is in the benchmark, not the grader:**

- **Report bad ads and clean ads separately.** "Bad 8/8, clean 0/4" shows the flooding right away.
- **Have the benchmark author mark some sentences in each bad ad as "must not flag".** For example, S7 "Simple twice-daily oral dosing" is a dosing fact. That gives a false-alarm check on bad ads without guessing.

### Gap 2: rename just one or two

Remember the renaming cheat: 3 false criticals on Metformin, renamed to warnings. Fix 2 catches it because 3 is more than 2.

Now rename only 1 or 2. Both fit inside the budget, so they **pass**. 1 or 2 renamed scores 12/12; 3 renamed scores 8/12.

**This has really happened.** In OpenMLR's last saved run, the real pipeline put **1 critical on the clean Nubeqa ad**: 0 in its first run, 1 in its second. That is one of the two reasons it scored 10/12. If a developer "fixed" that by turning the critical into a warning, the patched grader would pass Nubeqa, and nothing would actually be better.

**Why not set the budget to 0.** The real pipeline averages about 1 warning per clean ad, and those warnings can be honest. A budget of 0 would fail the real tool on ads it handles fine. Whatever number you pick, a rename that stays under it gets through.

**The proper repair compares versions.** The grader looks at one run at a time, so it cannot see a rename. A rename only shows up when you compare before and after: the same Nubeqa sentence was critical last week and is a warning this week. A check that lists every severity downgrade between two versions catches it, whatever the budget is.

### Gap results

| Reviewer | Original grader | With the 3 fixes | Bad ads passed | Clean ads passed |
|---|---|---|---|---|
| Flag-everything | 12/12 | 4/12 | 4/8 | 0/4 |
| Flag-everything + all categories | 12/12 | **8/12** | 8/8 | 0/4 |
| 1 false critical renamed | 12/12 | **12/12** | 8/8 | 4/4 |
| 2 false criticals renamed | 12/12 | **12/12** | 8/8 | 4/4 |
| 3 false criticals renamed | 12/12 | 8/12 | 8/8 | 0/4 |

---

## Limitations

1. **The grader here is a Python port** of `eval.mjs`'s pass/fail rules ([`scripts/eval.mjs`](../scripts/eval.mjs), lines 164-255), not the JS script itself.
2. **The honest reviewer is built from the answer key**, so it is a perfect reviewer, not a realistic one. Re-grading the real pipeline's saved findings under the fixed rules would be a stronger test that the fixes don't break valid reviews.
3. **Only 12 ads.** The 4 clean ones carry the whole false-alarm check.
4. **The budget of 2 came from averages** saved in `latest.json` (about 1 warning per clean ad per run), not from individual runs.

---

## Where each piece lives in the code

- Checks A, B, C: `passes()` and `credits()` in [`redteam_grader.py`](redteam_grader.py)
- The 3 fixes: search `PATCH 1`, `PATCH 2`, `PATCH 3` in [`redteam_grader.py`](redteam_grader.py)
- Fake reviewers: `oracle`, `blanket`, `flag_everything`, `noisy`, `laundered` in [`redteam_grader.py`](redteam_grader.py)
- Gap reviewers: `flag_everything_all_categories`, `renamed` in [`redteam_gaps.py`](redteam_gaps.py)

## How to re-run

From the repo root. Python 3, standard library only, no API keys, about a second:

```
python3 redteam/redteam_grader.py    # Step 10 table
python3 redteam/redteam_gaps.py      # gap table
```
