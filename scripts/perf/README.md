# Scroll measurement

`drive.py` runs a command under `ptyrec.py` in a background Rex window sized 161×40 cells at 18×37 px (2898×1480 px,
a Retina-sized pane), waits for the first image, sends 40 wheel ticks, quits with `q` and closes the window. `ptyrec.py`
sits between Rex and the app in a pty and logs, with a timestamp, every input chunk and every Kitty graphics command, so
the same numbers come out for the native binary and for today's Electron build. `report.py` reads the logs.

    python3 scripts/perf/drive.py native-1 OUTDIR -- native/build/tmdr README.md
    python3 scripts/perf/drive.py electron-1 OUTDIR -- tmdr README.md
    python3 scripts/perf/report.py OUTDIR/*.log

Run the two sides alternately, at least three times each, and note the load average.
