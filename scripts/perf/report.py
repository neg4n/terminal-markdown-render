#!/usr/bin/env python3
# report.py LOG...: frames, frame interval and wheel-to-image latency during the scroll in each ptyrec log.
import statistics, sys

def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(p * len(xs)))] if xs else float("nan")

for path in sys.argv[1:]:
    ev = []
    for line in open(path):
        parts = line.split(" ", 2)
        if len(parts) >= 2:
            ev.append((float(parts[0]), parts[1], parts[2].strip() if len(parts) > 2 else ""))
    first_img = next((t for t, k, _ in ev if k == "img"), None)
    wheels = [t for t, k, rest in ev if k == "in" and "wheel=0" not in rest]
    if not wheels:
        print(path, "no wheel input"); continue
    start, end = wheels[0], wheels[-1]
    imgs = [(t, rest) for t, k, rest in ev if k == "img" and start <= t <= end + 1500]
    frames = [t for t, rest in imgs if ("a=T" in rest or "a=t" in rest or "a=f" in rest) and "a=q" not in rest]
    places = [t for t, rest in imgs if "a=p" in rest]
    acts = sorted(set(r.split(",")[0] for _, r in imgs))
    lat = []
    for w in wheels:
        nxt = next((t for t in frames if t > w), None)
        if nxt is not None: lat.append(nxt - w)
    gaps = [b - a for a, b in zip(frames, frames[1:])]
    span = (frames[-1] - frames[0]) / 1000 if len(frames) > 1 else float("nan")
    size = statistics.median([int(r.split()[0]) if False else 0 for r in []] or [0])
    print(f"{path.split('/')[-1]}: start image {first_img:.0f} ms; scroll {len(wheels)} wheel events over {(end - start) / 1000:.2f} s; "
          f"{len(frames)} frames + {len(places)} placements, {len(frames) / max(span, 1e-9):.1f} fps while scrolling; "
          f"frame gap median {pct(gaps, .5):.0f} ms p90 {pct(gaps, .9):.0f}; wheel->next frame median {pct(lat, .5):.0f} ms p90 {pct(lat, .9):.0f}; "
          f"commands {acts}")

# ack latency: each a=T frame until the next terminal ok reply
for path in sys.argv[1:]:
    ev = [l.split(" ", 2) for l in open(path)]
    out = []
    pend = None
    for p in ev:
        if len(p) < 2: continue
        t, k = float(p[0]), p[1]
        rest = p[2] if len(p) > 2 else ""
        if k == "img" and ("a=T" in rest or "a=t" in rest) : pend = t
        elif k == "ok" and pend is not None: out.append(t - pend); pend = None
    print(f"  {path.split('/')[-1]}: frame -> terminal reply median {pct(out,.5):.0f} ms p90 {pct(out,.9):.0f} ms over {len(out)}")

# image payload bytes per wheel tick during the scroll (from s,v of uploads: RGBA)
import re as _re
for path in sys.argv[1:]:
    ev = [l.split(" ", 2) for l in open(path)]
    wheels = [float(p[0]) for p in ev if len(p) > 2 and p[1] == "in" and "wheel=0" not in p[2]]
    if not wheels: continue
    total, n = 0, 0
    for p in ev:
        if len(p) > 2 and p[1] == "img" and wheels[0] <= float(p[0]) <= wheels[-1] + 1500 and ("a=T" in p[2] or "a=t" in p[2]):
            s = _re.search(r"\bs=(\d+)", p[2]); v = _re.search(r"\bv=(\d+)", p[2])
            if s and v: total += int(s.group(1)) * int(v.group(1)) * 4; n += 1
    print(f"  {path.split('/')[-1]}: {total / len(wheels) / 1e6:.2f} MB of pixels per wheel tick in {n} uploads")
