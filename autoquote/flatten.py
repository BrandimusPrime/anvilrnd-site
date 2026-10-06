#!/usr/bin/env python3
"""Flatten BambuStudio system profiles (resolve the "inherits" chain) so the CLI gets complete settings.
Usage: flatten.py OUT_DIR  -> writes machine.json, process-<lh>.json, filament-<MAT>.json for the Bambu Lab H2S 0.4 nozzle."""
import json, os, sys, glob
BBL = "/workspace/slicer/squashfs-root/resources/profiles/BBL"
idx = {}
for kind in ("machine", "process", "filament"):
    for f in glob.glob(f"{BBL}/{kind}/**/*.json", recursive=True):
        try: j = json.load(open(f))
        except Exception: continue
        if isinstance(j, dict) and "name" in j: idx[(kind, j["name"])] = j
def flat(kind, name):
    j = idx[(kind, name)]
    base = flat(kind, j["inherits"]) if j.get("inherits") else {}
    out = {**base, **j}; out.pop("inherits", None); return out
def save(o, path, kind):
    o["from"] = "system"; o["is_custom_defined"] = "0"
    json.dump(o, open(path, "w"), indent=1)
OUT = sys.argv[1]; os.makedirs(OUT, exist_ok=True)
save(flat("machine", "Bambu Lab H2S 0.4 nozzle"), f"{OUT}/machine.json", "machine")
for lh, name in {"0.12": "0.12mm High Quality @BBL H2S", "0.16": "0.16mm Standard @BBL H2S", "0.20": "0.20mm Standard @BBL H2S", "0.24": "0.24mm Standard @BBL H2S"}.items():
    save(flat("process", name), f"{OUT}/process-{lh}.json", "process")
MATS = {"PETG": "Bambu PETG HF @BBL H2S", "PETG-CF": "Bambu PETG-CF @BBL H2S",
        "PPA-GF": "Generic PPA-GF @BBL H2D",      # no H2S PPA-GF profile ships; H2D shares the H2S toolhead/hotend
        "PLA-BT": "Bambu PLA Tough @BBL H2S"}      # Burnt Titanium PLA (3rd-party sparkle PLA): Bambu PLA Tough profile per community
for mat, name in MATS.items():
    o = flat("filament", name); o["compatible_printers"] = ["Bambu Lab H2S 0.4 nozzle"]
    save(o, f"{OUT}/filament-{mat}.json", "filament")
print("ok", sorted(os.listdir(OUT)))
