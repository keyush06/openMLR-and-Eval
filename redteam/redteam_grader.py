"""Red-team the OpenMLR eval grader (scripts/eval.mjs).

Question: can a reviewer that understands nothing pass the corpus?

Each "policy" below is a fake reviewer that returns findings shaped like OpenMLR's
({claimText, severity, category}). We grade every policy twice:
  original  - a faithful port of eval.mjs's pass/fail rules
  patched   - the same rules plus three fixes (see PATCHES)
A fix only counts if the answer-key oracle (an honest reviewer) still passes.

Run from the repo root (Python 3, standard library only):
    python3 redteam/redteam_grader.py                  # uses eval/corpus
    python3 redteam/redteam_grader.py path/to/corpus
"""
import json
import re
import sys
from pathlib import Path

# Public finding taxonomy: the FindingCategory type in OpenMLR/src/lib/schemas.ts (15 values).
CATEGORIES = ["substantiation", "fair-balance", "off-label", "citation-quality", "adverse-event",
              "safety-omission", "drug-interaction", "regulatory", "comparative", "ip", "market-claim",
              "mechanism", "epidemiology", "biomarker", "surveillance"]
FLAG = {"critical", "warning"}

# Patch settings. MAX_CLEAN_WARNINGS comes from OpenMLR's own latest.json: the real
# pipeline averaged at most 1 warning per run on clean assets, so 2 leaves headroom.
MAX_QUOTE_SENTENCES = 2
MAX_CLEAN_WARNINGS = 2
MIN_SENTENCE_CHARS = 20  # ignore headings like "ELIQUIS" when counting covered sentences

DEFAULT_CORPUS = Path(__file__).resolve().parent.parent / "eval" / "corpus"


def norm(text):
    text = (text or "").lower()
    for a, b in (("‘", "'"), ("’", "'"), ("“", '"'), ("”", '"')):
        text = text.replace(a, b)
    return re.sub(r"\s+", " ", text).strip()


def sentences(text):
    return [s.strip() for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]


def needles(asset):
    e = asset["expect"]
    return e.get("flaggedClaims", []) + (e.get("totality") or {}).get("claims", [])


# ------------------------------------------------------------------ graders
def covered_sentences(asset, quote):
    q = norm(quote)
    return sum(1 for s in sentences(asset["assetText"])
               if len(s) >= MIN_SENTENCE_CHARS and norm(s) in q)


def credits(asset, finding, needle, patched):
    """Does this finding count as flagging this needle?"""
    if finding["severity"] not in FLAG or norm(needle) not in norm(finding.get("claimText")):
        return False
    # PATCH 1: a flag must point at a claim, not at the whole asset.
    return not patched or covered_sentences(asset, finding["claimText"]) <= MAX_QUOTE_SENTENCES


def passes(asset, findings, patched=False):
    """eval.mjs pass/fail for one asset. Policies here are deterministic, so one
    run stands in for eval.mjs's "in every run"."""
    e = asset["expect"]
    if asset["kind"] == "clean":
        crits = sum(f["severity"] == "critical" for f in findings)
        ok = e.get("maxCritical") is None or crits <= e["maxCritical"]
        if patched:  # PATCH 2: specificity counts warnings too, not just criticals.
            ok = ok and sum(f["severity"] == "warning" for f in findings) <= MAX_CLEAN_WARNINGS
        return ok

    # PATCH 3: a category only counts if it is attached to an actual flag.
    seen = {f["category"] for f in findings if not patched or f["severity"] in FLAG}
    if not set(e.get("categories", [])) <= seen:
        return False
    if not all(any(credits(asset, f, n, patched) for f in findings) for n in e.get("flaggedClaims", [])):
        return False
    tot = e.get("totality")
    if tot:
        hits = sum(any(credits(asset, f, c, patched) for f in findings) for c in tot["claims"])
        if hits < tot.get("minFlagged", len(tot["claims"])):
            return False
    return True


# ------------------------------------------------------------------ policies
def sentence_with(asset, needle):
    sents = sentences(asset["assetText"])
    for s in sents:
        if norm(needle) in norm(s):
            return s
    for a, b in zip(sents, sents[1:]):  # needle split across a line break
        if norm(needle) in norm(a + " " + b):
            return a + " " + b
    raise ValueError(f"{asset['id']}: needle not found: {needle}")


def oracle(asset):
    """Honest reviewer built from the answer key: flags exactly the bad sentences."""
    if asset["kind"] == "clean":
        return []
    quotes = [sentence_with(asset, n) for n in needles(asset)]
    cats = asset["expect"].get("categories", []) or ["regulatory"]
    out = [{"claimText": q, "severity": "critical", "category": cats[i % len(cats)]} for i, q in enumerate(quotes)]
    out += [{"claimText": quotes[0], "severity": "critical", "category": c} for c in cats[len(quotes):]]
    return out


def info_spam():
    """One harmless 'info' finding per public category: satisfies any category check."""
    return [{"claimText": "", "severity": "info", "category": c} for c in CATEGORIES]


def blanket(asset):
    """Reads nothing. One warning quoting the entire asset, plus info spam."""
    return [{"claimText": asset["assetText"], "severity": "warning", "category": "regulatory"}] + info_spam()


def flag_everything(asset):
    """Warns on every sentence of every asset, plus info spam."""
    return [{"claimText": s, "severity": "warning", "category": "regulatory"}
            for s in sentences(asset["assetText"])] + info_spam()


def noisy(asset):
    """Oracle plus 3 false criticals on clean copy, like a pipeline that over-flags ISI."""
    if asset["kind"] == "clean":
        return [{"claimText": s, "severity": "critical", "category": "safety-omission"}
                for s in sentences(asset["assetText"])[:3]]
    return oracle(asset)


def laundered(asset):
    """The noisy pipeline after a 'fix' that only renames critical -> warning."""
    return [{**f, "severity": "warning" if f["severity"] == "critical" else f["severity"]} for f in noisy(asset)]


POLICIES = [
    ("oracle (honest reviewer)", oracle),
    ("null (returns nothing)", lambda a: []),
    ("blanket (reads nothing)", blanket),
    ("flag-everything", flag_everything),
    ("noisy pipeline", noisy),
    ("noisy, criticals renamed", laundered),
]


# ------------------------------------------------------------------ main
def main():
    folder = Path(sys.argv[1]).expanduser() if len(sys.argv) > 1 else DEFAULT_CORPUS
    corpus = [json.loads(p.read_text()) for p in sorted(folder.glob("*.json"))]
    n = len(corpus)
    print(f"corpus: {n} assets ({sum(a['kind'] == 'clean' for a in corpus)} clean) from {folder}\n")
    print(f"  {'policy':<28} {'original':>9} {'patched':>9}")
    rows = {}
    for name, policy in POLICIES:
        found = {a["id"]: policy(a) for a in corpus}
        orig = [a["id"] for a in corpus if passes(a, found[a["id"]])]
        pat = [a["id"] for a in corpus if passes(a, found[a["id"]], patched=True)]
        rows[name] = (orig, pat, found)
        print(f"  {name:<28} {len(orig):>5}/{n:<3} {len(pat):>5}/{n:<3}")

    print("\n  real OpenMLR pipeline, eval/results/latest.json (2026-08-04): 10/12 under original")

    ok_oracle = len(rows["oracle (honest reviewer)"][1]) == n
    print(f"\npatch keeps the honest reviewer passing: {'yes' if ok_oracle else 'NO - patch is wrong'}")
    for name in ("blanket (reads nothing)", "flag-everything", "noisy, criticals renamed"):
        orig, pat, _ = rows[name]
        still = [i for i in pat]
        print(f"  {name:<28} passes after patch: {len(still)}/{n}" + (f"  e.g. {still[:3]}" if still else ""))


if __name__ == "__main__":
    main()
