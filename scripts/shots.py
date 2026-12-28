#!/usr/bin/env python3
"""Takes the pictures of a screenshot build (VITE_SHOTS, see src/shots/).

  scripts/shots.py mac <pid> <list in shots.json> <langs of the build> <folder> [langs to keep]

The list may be cut to some pictures, "mac:9-dns,1-check"; the build must have been made with the same ones.
  scripts/shots.py sim <udid> …

The app and this script follow the same clock: every PERIOD seconds comes the next picture.
"""
import json, os, subprocess, sys, time

kind, target, name, langs, out = sys.argv[1:6]
langs = langs.split(",")
keep = sys.argv[6].split(",") if len(sys.argv) > 6 else langs
name, _, some = name.partition(":")
shots = json.load(open(os.path.join(os.path.dirname(__file__), "../src/shots/shots.json")))[name]
shots = [s for s in shots if not some or s["name"] in some.split(",")]
PERIOD, READY = 5, 3.4  # the picture is taken READY seconds after the change
want = {(l, s["name"]) for l in keep for s in shots}

WINDOW = """import CoreGraphics
for w in CGWindowListCopyWindowInfo([.optionAll], kCGNullWindowID) as! [[String: Any]] where w["kCGWindowOwnerPID"] as? Int == %s && w["kCGWindowLayer"] as? Int == 0 {
  let b = w["kCGWindowBounds"] as! [String: Any]; if b["Width"] as! Int >= 1000 && b["Height"] as! Int >= 600 { print(w["kCGWindowNumber"]!); break } }"""
if kind == "mac":
    window = subprocess.run(["swift", "-e", WINDOW % target], capture_output=True, text=True).stdout.strip()
    assert window, "no window"
    print("window", window)
deadline = time.time() + PERIOD * len(langs) * len(shots) * 2 + 20
while want and time.time() < deadline:
    t = time.time()
    i = int(t // PERIOD)
    n = i % (len(langs) * len(shots))
    lang, shot = langs[n // len(shots)], shots[n % len(shots)]["name"]
    at = i * PERIOD + READY
    if (lang, shot) in want and t < at:
        time.sleep(at - t)
        os.makedirs(f"{out}/{lang}", exist_ok=True)
        f = f"{out}/{lang}/{shot}.png"
        cmd = ["screencapture", "-x", "-o", f"-l{window}", f] if kind == "mac" else ["xcrun", "simctl", "io", target, "screenshot", "--type=png", f]
        r = subprocess.run(cmd, capture_output=True, text=True)
        if r.returncode == 0 and time.time() < (i + 1) * PERIOD:
            want.discard((lang, shot))
        else:
            print("again:", f, r.stderr.strip()[-100:])
    time.sleep(max(0, (i + 1) * PERIOD - time.time()) + 0.01)
print("missing:" if want else "all taken", sorted(want) or "")
