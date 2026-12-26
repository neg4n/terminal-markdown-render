#!/usr/bin/env python3
# drive.py NAME LOGDIR -- CMD...: runs CMD under ptyrec.py in a background Rex window sized like the user's pane,
# waits for the first image and a quiet second, sends wheel ticks, then quits with q and closes the window.
import json, os, subprocess, sys, time

name, logdir = sys.argv[1], sys.argv[2]
cmd = sys.argv[sys.argv.index("--") + 1:]
here = os.path.dirname(os.path.abspath(__file__))
log = os.path.join(logdir, f"{name}.log")
drv = open(os.path.join(logdir, f"{name}.drive"), "w", buffering=1)
cwd = os.environ.get("RUN_CWD", os.getcwd())
TICKS, GAP = int(os.environ.get("TICKS", "40")), float(os.environ.get("GAP", "0.033"))

def q(s): return "'" + s.replace("'", "'\\''") + "'"
shell = f"cd {q(cwd)} && exec python3 -I {q(os.path.join(here, 'ptyrec.py'))} {q(log)} -- " + " ".join(q(c) for c in cmd)
out = subprocess.run(["rex", "window", "new", f"perf-{name}", "--focus=false", "--keep-open", "--shell", "none", "--json",
                      "--", "/bin/sh", "-c", shell], capture_output=True, text=True, check=True).stdout
block = json.loads(out)["block_ids"][0]
t0 = time.monotonic()
def mark(what): drv.write(f"{time.monotonic() - t0:.3f} {what}\n")
try:
    time.sleep(0.3)
    subprocess.run(["rex", "block", "call", "-b", block, "resize",
                    json.dumps({"columns": 161, "rows": 40, "cell_width_px": 18, "cell_height_px": 37})], check=True, capture_output=True)
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        if os.path.exists(log) and " img " in open(log).read():
            break
        time.sleep(0.1)
    mark("first-image-seen")
    time.sleep(3)
    mark("scroll-start")
    for i in range(TICKS):
        subprocess.run(["rex", "send", "-b", block, "\x1b[<65;1400;700M"], check=True)
        time.sleep(GAP)
    mark("scroll-end")
    time.sleep(2)
    mark("quit")
    subprocess.run(["rex", "send", "-b", block, "q"], check=True)
    time.sleep(2)
finally:
    subprocess.run(["rex", "block", "close", block], capture_output=True)
    mark("closed")
