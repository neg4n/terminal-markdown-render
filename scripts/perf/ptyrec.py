#!/usr/bin/env python3
# ptyrec.py LOG -- CMD...: runs CMD in a pty between this terminal and the app, forwarding both ways,
# and logs one line per event with a monotonic ms timestamp:
#   in  <n> wheel=<k> press=<k>   bytes from the terminal (keys, mouse), wheel ticks and button presses counted
#   img <bytes> <ctrl>            one Kitty graphics command from the app (control keys only)
#   ok  <text>                    a Kitty graphics reply from the terminal
#   t0  <ms>                      the first line: the start, in time.monotonic ms
import os, pty, select, sys, time, termios, tty, fcntl, struct, signal, re

log = open(sys.argv[1], "w", buffering=1)
cmd = sys.argv[sys.argv.index("--") + 1:]
t0 = time.monotonic()
def now(): return f"{(time.monotonic() - t0) * 1000:.1f}"
# The start on the clock the app's TMDR_PERF_LOG uses (mach_absolute_time, which time.monotonic reads on macOS).
log.write(f"0.0 t0 {t0 * 1000:.3f}\n")

def winsize(fd):
    return fcntl.ioctl(fd, termios.TIOCGWINSZ, b"\0" * 8)

pid, master = pty.fork()
if pid == 0:
    os.execvp(cmd[0], cmd)

fcntl.ioctl(master, termios.TIOCSWINSZ, winsize(0))
def on_winch(*_):
    fcntl.ioctl(master, termios.TIOCSWINSZ, winsize(0))
    os.kill(pid, signal.SIGWINCH)
signal.signal(signal.SIGWINCH, on_winch)
for s in (signal.SIGTERM, signal.SIGHUP):
    signal.signal(s, lambda n, f: os.kill(pid, n))

old = termios.tcgetattr(0)
tty.setraw(0)
pending = b""
APC = re.compile(rb"\x1b_G([^;\x1b]*)(?:;[^\x1b]*)?\x1b\\", re.S)
try:
    while True:
        try:
            r, _, _ = select.select([0, master], [], [])
        except InterruptedError:
            continue
        if 0 in r:
            data = os.read(0, 65536)
            if not data:
                break
            wheel = len(re.findall(rb"\x1b\[<6[45];", data))
            press = len(re.findall(rb"\x1b\[<0;[0-9;]+M", data))
            for m in re.finditer(rb"\x1b_G([^\x1b]*)\x1b\\", data):
                log.write(f"{now()} ok {m.group(1)[:60].decode(errors='replace')}\n")
            log.write(f"{now()} in {len(data)} wheel={wheel} press={press}\n")
            os.write(master, data)
        if master in r:
            try:
                data = os.read(master, 1 << 20)
            except OSError:
                break
            if not data:
                break
            os.write(1, data)
            pending = (pending + data)[-(4 << 20):]
            last = 0
            for m in APC.finditer(pending):
                log.write(f"{now()} img {m.end() - m.start()} {m.group(1)[:80].decode(errors='replace')}\n")
                last = m.end()
            if last:
                pending = pending[last:]
finally:
    termios.tcsetattr(0, termios.TCSADRAIN, old)
    _, status = os.waitpid(pid, 0)
    log.write(f"{now()} exit {status}\n")
