#!/usr/bin/env python3
# drive.py NAME LOGDIR -- CMD...: runs CMD under ptyrec.py in a background Rex window sized like the user's pane,
# with TMDR_PERF_LOG=LOGDIR/NAME.perf (the native binary's own per-frame log), waits for the first image and a quiet
# second, sends wheel ticks, then quits with q and closes the window.
import json, os, subprocess, sys, time

name, logdir = sys.argv[1], sys.argv[2]
cmd = sys.argv[sys.argv.index("--") + 1:]
here = os.path.dirname(os.path.abspath(__file__))
log = os.path.join(logdir, f"{name}.log")
drv = open(os.path.join(logdir, f"{name}.drive"), "w", buffering=1)
cwd = os.environ.get("RUN_CWD", os.getcwd())
TICKS, GAP = int(os.environ.get("TICKS", "40")), float(os.environ.get("GAP", "0.033"))
# UP=N: after the ticks down, N ticks back up, for scrolling back over rows already shown.
UP = int(os.environ.get("UP", "0"))
# HOVER=N: N pointer moves down the page instead of any scrolling, for frames that hover changes make.
HOVER = int(os.environ.get("HOVER", "0"))

# EXTRA_ENV="A=1 B=2" passes more settings to the command (TMDR_VERIFY_BANDS=1, ...).
extra_env = "".join(f"{kv} " for kv in os.environ.get("EXTRA_ENV", "").split() if "=" in kv)
def q(s): return "'" + s.replace("'", "'\\''") + "'"
perf = os.path.join(os.path.abspath(logdir), f"{name}.perf")
shell = f"cd {q(cwd)} && TMDR_PERF_LOG={q(perf)} {extra_env}exec python3 -I {q(os.path.join(here, 'ptyrec.py'))} {q(log)} -- " + " ".join(q(c) for c in cmd)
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
    for i in range(HOVER):
        subprocess.run(["rex", "send", "-b", block, f"\x1b[<35;{200 + (i * 37) % 900};{150 + i * 11}M"], check=True)
        time.sleep(GAP)
    for i in range(TICKS if not HOVER else 0):
        subprocess.run(["rex", "send", "-b", block, "\x1b[<65;1400;700M"], check=True)
        time.sleep(GAP)
    for i in range(UP):
        subprocess.run(["rex", "send", "-b", block, "\x1b[<64;1400;700M"], check=True)
        time.sleep(GAP)
    mark("scroll-end")
    time.sleep(2)
    mark("quit")
    subprocess.run(["rex", "send", "-b", block, "q"], check=True)
    time.sleep(2)
finally:
    subprocess.run(["rex", "block", "close", block], capture_output=True)
    mark("closed")
