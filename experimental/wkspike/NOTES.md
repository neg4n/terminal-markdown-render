# wkspike: an offscreen WKWebView driven from Blood

A throwaway prototype for one question: can a Blood program get frames out of the system WebKit on macOS, with no Chromium, and show them through the Kitty graphics protocol fast enough to replace pixel? It is not production code.

`main.blood` renders `README.md` to HTML with Blood's `pkg/md` and loads it into a `WKWebView` (`wk.m`, called through an `extern service`). It snapshots the viewport ten times, scrolls once, writes both frames as PNG with `pkg/image`, and sends the frame to the terminal twice: through POSIX shared memory (`t=s`) and inline (`t=d`). It waits for the terminal's `OK` reply to each image.

## Run

```sh
blood build wkspike.main -o /tmp/wkspike
/tmp/wkspike README.md OUT_DIR PLACEMENT   # 0 window off screen, 1 never shown, 2 on screen with alpha 0
```

It needs a terminal with the Kitty graphics protocol. The pane's pixel size sets the page size.

## Results, 26 Dec 2026

Apple M5, macOS 26.6, Rex 1.0.1, Blood 0.0.23. Each placement ran once as its own process. The machine was busy: load average 7.8 on 10 cores. These are rough numbers, not a benchmark.

| | Off screen | Never shown | Alpha 0 |
|---|---|---|---|
| Load the page | 412 ms | 282 ms | 301 ms |
| Snapshot of 1800×1656 px, 10 runs | 4.1 to 5.2 ms | 4.4 to 6.1 ms | 4.4 to 5.8 ms |
| Scroll, until two animation frames | 2.8 ms | 1.7 ms | 2.1 ms |
| Snapshot after the scroll | 7.3 ms | 9.3 ms | 9.7 ms |
| Kitty `t=s` until `OK` | 11.7 ms | 13.1 ms | 12.4 ms |
| Kitty `t=d`, 15.9 MB inline, until `OK` | 49 ms | 56 ms | 69 ms |

- The snapshot time covers `takeSnapshot` and the copy into an RGBA buffer.
- Rex answered `OK` to both transports, and the PNGs show the rendered README at the top and after the scroll.
- A window that is never shown still renders and snapshots. No Screen Recording permission was needed.
- `t=s` time covers writing 11.9 MB into shared memory and the terminal's reply.

## Not answered yet

- Changed rectangles. `takeSnapshot` returns whole frames.
- Scrolling by crop: uploading the page once and moving a Kitty placement's source rectangle.
- Input: whether synthetic mouse events make `:hover` repaint.
- WebGPU in WKWebView, for gpu-lexer.
- Linux (WPE WebKit).
