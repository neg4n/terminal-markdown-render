#!/usr/bin/env python3
# report.py LOG...: for each ptyrec log, what the terminal saw during the scroll (frames, placements, latency, bytes),
# and, when the native binary wrote NAME.perf next to NAME.log (TMDR_PERF_LOG), the work on the app's side.
# The scroll window runs from the first wheel read to 1.5 s after the last, so the settle frame counts.
import os, re, statistics, sys

TAIL_MS = 1500


def pct(xs, p):
    xs = sorted(xs)
    return xs[min(len(xs) - 1, int(p * len(xs)))] if xs else float("nan")


def events(path):
    ev = []
    for line in open(path):
        parts = line.rstrip("\n").split(" ", 2)
        if len(parts) >= 2:
            ev.append((float(parts[0]), parts[1], parts[2] if len(parts) > 2 else ""))
    return ev


def is_upload(rest):
    return ("a=T" in rest or "a=t" in rest or "a=f" in rest) and "a=q" not in rest


def pty_report(path):
    ev = events(path)
    name = os.path.basename(path)
    first_img = next((t for t, k, _ in ev if k == "img"), float("nan"))
    wheel_reads = [(t, int(re.search(r"wheel=(\d+)", r).group(1))) for t, k, r in ev if k == "in" and "wheel=0" not in r]
    if not wheel_reads:
        print(f"{name}: no wheel input")
        return None
    wheels = [t for t, _ in wheel_reads]
    ticks = sum(n for _, n in wheel_reads)
    start, end = wheels[0], wheels[-1]
    imgs = [(t, r) for t, k, r in ev if k == "img" and start <= t <= end + TAIL_MS]
    uploads = [t for t, r in imgs if is_upload(r)]
    places = [t for t, r in imgs if "a=p" in r]
    # One synchronized update can hold many commands: count the updates as bursts of commands under 2 ms apart.
    bursts = []
    for t, r in imgs:
        if "a=q" in r:
            continue
        if not bursts or t - bursts[-1] > 2.0:
            bursts.append(t)
    lat_upload, lat_any = [], []
    for w in wheels:
        nxt = next((t for t in uploads if t > w), None)
        if nxt is not None:
            lat_upload.append(nxt - w)
        nxt = next((t for t, r in imgs if t > w and "a=q" not in r), None)
        if nxt is not None:
            lat_any.append(nxt - w)
    px = 0
    for t, r in imgs:
        if "a=T" in r or "a=t" in r:
            s = re.search(r"\bs=(\d+)", r)
            v = re.search(r"\bv=(\d+)", r)
            if s and v:
                px += int(s.group(1)) * int(v.group(1)) * 4
    acks = []
    pend = None
    for t, k, r in ev:
        if k == "img" and is_upload(r):
            pend = pend if pend is not None else t
        elif k == "ok" and pend is not None:
            acks.append(t - pend)
            pend = None
    print(
        f"{name}: first image {first_img:.0f} ms; {ticks} ticks in {len(wheels)} reads over {(end - start) / 1000:.2f} s; "
        f"{len(bursts)} updates ({len(bursts) / ticks:.2f}/tick), {len(uploads)} uploads, {len(places)} placements; "
        f"wheel->first graphics byte median {pct(lat_any, .5):.2f} ms p90 {pct(lat_any, .9):.2f}; "
        f"wheel->next upload median {pct(lat_upload, .5):.1f} ms; upload->terminal OK median {pct(acks, .5):.1f} ms; "
        f"{px / ticks / 1e6:.3f} MB of pixels per tick"
    )
    t0 = next((float(r) for _, k, r in ev if k == "t0"), None)
    return {"t0": t0, "start": start, "end": end, "ticks": ticks}


def perf_report(path, window):
    perf = path[: -len(".log")] + ".perf"
    if not os.path.exists(perf) or window is None or window["t0"] is None:
        return
    lo = window["t0"] + window["start"] - 1
    hi = window["t0"] + window["end"] + TAIL_MS
    frames, wheels = [], []
    for line in open(perf):
        parts = line.split(" ", 2)
        if len(parts) < 2:
            continue
        t, kind, rest = float(parts[0]), parts[1], parts[2] if len(parts) > 2 else ""
        if not lo <= t <= hi:
            continue
        if kind == "frame":
            f = dict(kv.split("=", 1) for kv in rest.split() if "=" in kv)
            f["t"] = t
            frames.append(f)
        elif kind == "wheel":
            wheels.append(t)
    ticks = window["ticks"]
    num = lambda key: [float(f.get(key, 0)) for f in frames]
    kinds = {}
    for f in frames:
        kinds[f["kind"]] = kinds.get(f["kind"], 0) + 1
    lat = []
    for w in wheels:
        nxt = next((f["t"] for f in frames if f["t"] >= w), None)
        if nxt is not None:
            lat.append(nxt - w)
    print(
        f"  {os.path.basename(perf)}: {len(frames)} frames ({len(frames) / ticks:.2f}/tick) {kinds}; per tick: "
        f"wall {sum(num('total')) / ticks:.3f} ms, cpu {sum(num('cpu')) / ticks:.3f} ms, snapshot {sum(num('snap')) / ticks:.3f} ms, "
        f"{sum(num('px')) / ticks / 1e6:.3f} MB uploaded, {sum(num('places')) / ticks:.1f} placements; "
        f"wheel read->frame written median {pct(lat, .5):.3f} ms p90 {pct(lat, .9):.3f}"
    )


for path in sys.argv[1:]:
    perf_report(path, pty_report(path))
