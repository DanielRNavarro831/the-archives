"""Pilot captions (the line printed under a named pilot's name, e.g. "Red Five") from xwing-data2.

    git clone --depth 1 https://github.com/guidokessels/xwing-data2.git <somewhere>
    python tools/import_captions.py <somewhere>

YASB has no captions, so they come from xwing-data2 (MIT license, by Guido Kessels). This rewrites the
"fromXwingData2" part of data/pilot-captions.json; captions added by hand go under "manual" and win.
A pilot gets a caption only when exactly one caption fits it: same name, ship and faction, and, when
there are several versions, the same ability text. Event reprints that xwing-data2 captions with the
set name ("Siege of Coruscant", "Battle of Yavin", ...) are skipped, since that isn't a caption.
"""
import glob
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "pilot-captions.json"
FACTIONS = {"first-order": "First Order", "galactic-empire": "Galactic Empire", "galactic-republic": "Galactic Republic",
            "rebel-alliance": "Rebel Alliance", "resistance": "Resistance", "scum-and-villainy": "Scum and Villainy",
            "separatist-alliance": "Separatist Alliance"}
SET_NAMES = {"siege of coruscant", "battle of yavin", "battle over endor", "skirmish over sullust"}


def norm(t):
    return re.sub(r"[^a-z0-9]", "", (t or "").lower())


def main(src):
    xd = []
    for f in glob.glob(str(Path(src) / "data" / "pilots" / "*" / "*.json")):
        faction = FACTIONS.get(Path(f).parent.name)
        ship = json.loads(Path(f).read_text(encoding="utf-8"))
        for p in ship.get("pilots", []):
            cap = (p.get("caption") or "").strip()
            if cap and cap.lower() not in SET_NAMES:
                xd.append({"name": p["name"], "ship": ship["name"], "faction": faction, "caption": cap,
                           "text": p.get("ability") or p.get("text") or ""})
    if not xd:
        sys.exit(f"No pilots found under {src}/data/pilots: is that an xwing-data2 checkout?")
    index = {}
    for p in xd:
        index.setdefault((norm(p["name"]), norm(p["ship"])), []).append(p)

    s = (ROOT / "site" / "data" / "archives.js").read_text(encoding="utf-8")
    cards = json.loads(s[s.index("{"):s.rindex("}") + 1])["cards"]
    found, missing = {}, []
    for c in cards:
        if c.get("type") != "Pilot" or not c.get("limited"):
            continue
        name = re.sub(r"\s*\([^)]*\)$", "", c["name"])           # "Wolffe (SoC)" -> "Wolffe"
        cands = index.get((norm(name), norm(c.get("ship"))), [])
        if c.get("factions"):
            cands = [x for x in cands if x["faction"] in c["factions"]] or cands
        caps = {x["caption"] for x in cands}
        same_text = {x["caption"] for x in cands if norm(x["text"])[:60] == norm(c.get("text"))[:60]}
        if len(caps) > 1:
            caps = same_text                                     # several versions: the one with the same ability text
        elif caps and c.get("loadout") and not same_text:
            caps = set()                                         # a loadout version with different text: check by hand
        if len(caps) == 1:
            found[c["id"]] = caps.pop()
        else:
            missing.append(c["id"])

    data = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    data["_readme"] = ("Pilot captions, shown under the pilot's name on its card page. 'fromXwingData2' is rewritten by "
                       "tools/import_captions.py from xwing-data2 (MIT license, Guido Kessels); add or correct captions by hand "
                       "under 'manual' (card id -> caption), which wins. Playtest pilots get theirs in data/playtest-private.json.")
    data["fromXwingData2"] = dict(sorted(found.items()))
    data.setdefault("manual", {})
    data["missing"] = sorted(i for i in missing if i not in data["manual"])
    OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(f"{len(found)} captions from xwing-data2, {len(data['manual'])} by hand, {len(data['missing'])} named pilots without one "
          f"(listed under 'missing' in {OUT.relative_to(ROOT)}).")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
