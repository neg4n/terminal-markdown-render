#!/usr/bin/env python3
# drive.py NAME LOGDIR -- CMD...: runs CMD under ptyrec.py in a background Rex window sized like the user's pane,
# with TMDR_PERF_LOG=LOGDIR/NAME.perf (the native binary's own per-frame log), waits for the first image and a quiet
# second, sends wheel ticks, then quits with q and closes the window.
# It also writes NAME.cpu: the CPU time and memory of the app and of the WebKit processes that started with it, at the
# start and the end of the scroll and after IDLE more seconds, so work moved off the scroll frames still counts.
import ctypes, json, os, subprocess, sys, time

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
# CELL=WxH: the cell size in pixels. 17x37 makes the pane an odd number of pixels wide.
CELL = [int(n) for n in os.environ.get("CELL", "18x37").split("x")]
# TYPE=N: open the outline and type N keys into its filter (a letter, then backspace), instead of any scrolling.
TYPE = int(os.environ.get("TYPE", "0"))

# IDLE=S: keep the app open S seconds after the scroll, then measure once more.
IDLE = float(os.environ.get("IDLE", "0"))

libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib")
timebase = (ctypes.c_uint32 * 2)()
libc.mach_timebase_info(ctypes.byref(timebase))
def processes():
    out = subprocess.run(["ps", "-axo", "pid,comm"], capture_output=True, text=True).stdout.splitlines()[1:]
    return {int(p): c.rsplit("/", 1)[-1] for p, c in (line.split(None, 1) for line in out)}
def rusage(pid):
    """CPU ms and memory footprint in MB of one process (proc_pid_rusage, flavour 4)."""
    buf = (ctypes.c_uint64 * 64)()
    if libc.proc_pid_rusage(pid, 4, ctypes.byref(buf)) != 0:
        return None
    return (buf[2] + buf[3]) * timebase[0] / timebase[1] / 1e6, buf[9] / 1e6
before = processes()
cpu_log = open(os.path.join(logdir, f"{name}.cpu"), "w", buffering=1)
def usage(what):
    app = os.path.basename(cmd[0])
    for pid, comm in processes().items():
        if pid not in before and (comm == app or comm.startswith("com.apple.WebKit.")):
            r = rusage(pid)
            if r:
                cpu_log.write(f"{what} {pid} {comm.replace('com.apple.WebKit.', '')} cpu={r[0]:.2f} mb={r[1]:.1f}\n")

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
                    json.dumps({"columns": 161, "rows": 40, "cell_width_px": CELL[0], "cell_height_px": CELL[1]})], check=True, capture_output=True)
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        if os.path.exists(log) and " img " in open(log).read():
            break
        time.sleep(0.1)
    mark("first-image-seen")
    time.sleep(3)
    usage("idle0")
    time.sleep(1)
    usage("start")
    mark("scroll-start")
    for i in range(HOVER):
        subprocess.run(["rex", "send", "-b", block, f"\x1b[<35;{200 + (i * 37) % 900};{150 + i * 11}M"], check=True)
        time.sleep(GAP)
    if TYPE:
        subprocess.run(["rex", "send", "-b", block, "\x1b[<0;2858;48M\x1b[<0;2858;48m"], check=True)
        time.sleep(1)
        mark("type-start")
    for i in range(TYPE):
        subprocess.run(["rex", "send", "-b", block, "\x7f" if i % 2 else "e"], check=True)
        time.sleep(GAP)
    for i in range(TICKS if not HOVER and not TYPE else 0):
        subprocess.run(["rex", "send", "-b", block, "\x1b[<65;1400;700M"], check=True)
        time.sleep(GAP)
    for i in range(UP):
        subprocess.run(["rex", "send", "-b", block, "\x1b[<64;1400;700M"], check=True)
        time.sleep(GAP)
    mark("scroll-end")
    time.sleep(2)
    usage("end")
    if IDLE:
        time.sleep(IDLE)
        usage("idle")
    mark("quit")
    if TYPE:
        subprocess.run(["rex", "send", "-b", block, "\x1b"], check=True)
        time.sleep(0.5)
    subprocess.run(["rex", "send", "-b", block, "q"], check=True)
    time.sleep(2)
finally:
    subprocess.run(["rex", "block", "close", block], capture_output=True)
    mark("closed")
