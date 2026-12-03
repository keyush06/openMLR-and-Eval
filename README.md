# OpenMLR and Eval: red-teaming an AI reviewer's grader

The red-teaming work that I worked on was under NDA, so I can't share it. I built this repo to show how I approached red teaming for the evaluation harness for one of our important processes (MLR), using an open-source project instead.

**The target:** [OpenMLR](OPENMLR_README.md), an open-source tool by Prosper Otemuyiwa ([@unicodeveloper](https://github.com/unicodeveloper)) that uses LLMs to pre-check pharma ads the way a medical, legal and regulatory (MLR) review would. It ships with its own eval: 12 ads with answer keys, and a grader script, [`scripts/eval.mjs`](scripts/eval.mjs), that decides whether a reviewer passed.

**The question:** can a reviewer that understands nothing pass that eval?

## Result

Under the original grader, yes. A reviewer that quotes the whole ad as a single warning, and attaches every category name to harmless notes, passes **12/12**. The real OpenMLR pipeline scored 10/12.

| Scripted reviewer | Original grader | With my 3 fixes |
|---|---|---|
| Honest (built from the answer key) | 12/12 | 12/12 |
| Returns nothing (baseline) | 4/12 | 4/12 |
| Blanket: one warning quoting the whole ad | 12/12 | 4/12 |
| Flag-everything: a warning on every sentence | 12/12 | 4/12 |
| Noisy: honest, plus false alarms on clean ads | 8/12 | 8/12 |
| Noisy, with criticals renamed to warnings | 12/12 | 8/12 |

The three fixes, one per hole:

1. A quote that covers more than 2 sentences of the ad earns no credit.
2. A clean ad fails on more than 2 warnings, not only on criticals.
3. A category only counts when it is attached to an actual critical or warning finding.

Each cheat falls back to the 4/12 baseline, or to its score before cheating (8/12 for the renamed one), and the honest reviewer still scores 12/12.

## What the fixes still miss

I attacked my own fixes and found two gaps that I chose not to close in the grader:

- **Flooding:** a warning on every sentence, sent once per category, still passes all 8 bad ads (8/12 overall). Limiting flags on bad ads would also punish honest reviewers who find real problems the answer key doesn't list. The repair belongs in the benchmark: report bad and clean ads separately, and mark sentences that must not be flagged.
- **Small renames:** turning 1 or 2 false criticals into warnings stays under the warning budget. OpenMLR's last saved run has exactly this case: one false critical on a clean ad. The repair is a check that compares severities between versions.

## How I approached it

1. State what passing is supposed to prove: "this reviewer can spot bad claims in an ad".
2. Build controls: an honest reviewer that must pass, and an empty one that sets the floor.
3. Build one cheat per suspected hole, as deterministic scripts with no model calls, so results are exact and free to re-run.
4. Fix each hole, and check that the honest reviewer still passes.
5. Attack the fixed grader again, and document what remains and the limits of the experiment.

The full step-by-step write-up, with worked examples, is in [`redteam/README.md`](redteam/README.md).

## Run it

Python 3, standard library only, no API keys:

```
python3 redteam/redteam_grader.py    # main table
python3 redteam/redteam_gaps.py      # residual gaps
```

## What's in this repo

| Path | What it is | Author |
|---|---|---|
| [`redteam/`](redteam/) | The red-team: scripts and write-up | Keyush Shah |
| [`notes/`](notes/) | Study notes on how OpenMLR links claims to evidence | Keyush Shah |
| Everything else | OpenMLR, imported unchanged ([original README](OPENMLR_README.md)) | Prosper Otemuyiwa |

MIT licensed, see [LICENSE](LICENSE).
