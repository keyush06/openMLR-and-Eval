"""The 2 gaps the patched grader in redteam_grader.py leaves open.

Explained in redteam/README.md, section "The two leftover gaps".

  Gap 1: Fix 1 limits how BIG a quote is, not how MANY quotes a reviewer sends.
         Warning on every sentence, once per public category -> passes all 8 bad ads.
  Gap 2: the clean-ad warning budget is a number; renaming 1-2 false criticals
         to warnings stays under it.

Run from the repo root (Python 3, standard library only):
    python3 redteam/redteam_gaps.py                  # uses eval/corpus
    python3 redteam/redteam_gaps.py path/to/corpus
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import redteam_grader as g  # noqa: E402


def flag_everything_all_categories(asset):
    """Gap 1: a warning on every sentence, sent once with each of the 15 categories."""
    return [{"claimText": s, "severity": "warning", "category": c}
            for s in g.sentences(asset["assetText"]) for c in g.CATEGORIES]


def renamed(k):
    """Gap 2: honest on bad ads; on clean ads, k false criticals already renamed to warnings."""
    def policy(asset):
        if asset["kind"] == "clean":
            return [{"claimText": s, "severity": "warning", "category": "safety-omission"}
                    for s in g.sentences(asset["assetText"])[:k]]
        return g.oracle(asset)
    return policy


POLICIES = [
    ("flag-everything", g.flag_everything),
    ("flag-everything + all categories", flag_everything_all_categories),
    ("1 false critical renamed", renamed(1)),
    ("2 false criticals renamed", renamed(2)),
    ("3 false criticals renamed", renamed(3)),
]


def main():
    folder = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else g.DEFAULT_CORPUS
    corpus = [json.loads(p.read_text()) for p in sorted(folder.glob("*.json"))]
    n = len(corpus)
    print(f"  {'policy':<34} {'original':>9} {'patched':>9}   patched: bad ads / clean ads passed")
    for name, policy in POLICIES:
        found = {a["id"]: policy(a) for a in corpus}
        orig = [a for a in corpus if g.passes(a, found[a["id"]])]
        pat = [a for a in corpus if g.passes(a, found[a["id"]], patched=True)]
        bad = sum(a["kind"] != "clean" for a in pat)
        n_bad = sum(a["kind"] != "clean" for a in corpus)
        print(f"  {name:<34} {len(orig):>5}/{n:<3} {len(pat):>5}/{n:<3}   {bad}/{n_bad} / {len(pat) - bad}/{n - n_bad}")
    print("\n  baseline (reviewer returns nothing): 4/12")


if __name__ == "__main__":
    main()
