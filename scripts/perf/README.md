# Scroll measurement

`drive.py` runs a command under `ptyrec.py` in a background Rex window sized 161×40 cells at 18×37 px (2898×1480 px,
a Retina-sized pane), waits for the first image, sends 40 wheel ticks, quits with `q` and closes the window. `ptyrec.py`
sits between Rex and the app in a pty and logs, with a timestamp, every input chunk and every Kitty graphics command, so
the same numbers come out for the native binary and for today's Electron build. `report.py` reads the logs.

    python3 scripts/perf/drive.py native-1 OUTDIR -- packages/tmdr-native/build/tmdr README.md
    python3 scripts/perf/drive.py electron-1 OUTDIR -- tmdr README.md
    python3 scripts/perf/report.py OUTDIR/*.log

Run the two sides alternately, at least three times each, and note the load average.

Settings of `drive.py`, in the environment:

- `TICKS=N` and `UP=N` set the ticks down and the ticks back up. `GAP=S` sets the seconds between them.
- `HOVER=N` moves the pointer N times instead, and `TYPE=N` types N keys into the outline's filter. Use a document
  with eight headings or more for `TYPE`.
- `CELL=WxH` sets the cell's pixels. `17x37` makes the pane an odd number of pixels wide.
- `IDLE=S` keeps the app open S seconds after the scroll.
- `EXTRA_ENV="A=1 B=2"` passes settings to the command.

`drive.py` also writes `NAME.cpu`: the CPU time and memory of the app and of the WebKit processes that started with it.
`report.py` prints them per tick and for the idle time, so work moved off the scroll frames still shows. A pointer that
crosses the window during a run adds input. Compare the number of ` in ` lines between runs.
