# Performance

This page records why scrolling hitched, what the preview does about it, and what a shared process saves. Every number comes from five runs per side, with the two sides run in turn. Each row gives the median and, in parentheses, the range.

## Scrolling

### Why scrolling hitched

[`@zenbu-labs/pixel`](https://www.npmjs.com/package/@zenbu-labs/pixel) draws the page into the terminal as images. While a page scrolls, pixel moves the image it already sent and uploads only the strip that came into view. In two cases pixel uploaded the whole viewport again. One upload of a 1800x2016 px viewport is about 13 MB, and the terminal took 25 to 33 ms to accept it. pixel reads input on the thread that waits for the terminal, so the page stood still for that time.

**A page with wide code blocks or tables.** A code block or table that is wider than the pane scrolls sideways on its own. Chromium then draws the content around it on a large extra layer, and moves the origin of that layer about every 1000 px of scroll. pixel compares each layer's position with the scroll position of the page. The new origin looks like a layer that moves on its own, so pixel gives the layer its own image and uploads it. The upload repeats at every new origin.

**Linux without a display or without GPU compositing.** Chromium composites in software there, for example in an SSH session. The same frame then arrives twice. One copy is a shared-memory frame with scroll data. The other copy is a bitmap without scroll data, and pixel can only upload it whole.

Both causes are in pixel, up to and including 0.4.32. The preview works around them in `src/frames.ts`. `anchorLayers` reports a layer that shares the page's scroll transform at the scroll position of the page, so pixel sees no move. `tidyPaints` drops the bitmap copy while shared frames keep coming. If Chromium stops sending shared frames, `tidyPaints` passes bitmaps on again.

### What the fix changed

**macOS, pixel 0.4.32.** The pane was 1800x2016 px in Rex. The document was about 55,000 CSS px tall with 47 code blocks. The test scrolled 15 px at a time, 120 times a second, for 5 seconds.

| Per 5-second scroll | Before | After |
| --- | --- | --- |
| Slowest frame | 38.9 ms (37.0 to 39.2) | 18.9 ms (17.4 to 19.7) |
| 99th percentile frame | 17.8 ms (13.7 to 21.1) | 11.3 ms (9.9 to 11.9) |
| Median frame | 6.9 ms (6.7 to 6.9) | 6.9 ms (6.2 to 6.9) |
| Longest wait for the terminal | 31.5 ms (31.2 to 31.8) | 12.0 ms (10.4 to 12.6) |
| Frames that upload the whole viewport | 7 (5 to 7) | 0 |
| Gaps over 25 ms between frames | 6 (6 to 7) | 0 |

The median frame did not change, because an ordinary frame was never the problem. About once a second a frame still takes 11 to 19 ms. That frame redraws about a million pixels in place. Its cause is not known yet.

**Linux without a display, pixel 0.4.1.** The machine was a 4-core laptop. The pane was 1720x1024 px and the test scrolled 60 times a second for 5 seconds. These runs were made before the update to pixel 0.4.32 and before `tidyPaints` learned to pass bitmaps on again.

| Per 5-second scroll | Before | After |
| --- | --- | --- |
| Frames drawn | 158 to 168 | 242 to 245 |
| Median frame | 17.3 ms (12.4 to 18.8) | 4.0 ms (4.0 to 4.0) |
| 99th percentile frame | 52.2 ms (49.3 to 56.2) | 7.9 ms (6.8 to 9.6) |
| Slowest frame | 53.7 to 64.6 ms | 7.9 to 11.1 ms |
| Whole-frame uploads per second | 15 to 18 | 0 |
| CPU the terminal used | 0.54 to 0.61 cores | 0.07 to 0.08 cores |

After the fix, Chromium's software compositor limits this machine to about 49 frames a second.

## Shared previews

Each preview starts its own Electron process. With `TERMINAL_MARKDOWN_RENDER_SHARE=1`, previews share one background process, so a second preview skips the start of Electron and reuses the browser, GPU and helper processes of the first.

**Linux, pixel 0.4.1.** The same document was opened in two panes, the second one a few seconds after the first.

| | Each in its own process | Shared |
| --- | --- | --- |
| Second preview shows a complete page after | 943 ms (915 to 944) | 454 ms (433 to 518) |
| Memory of both previews | 1013 MB (978 to 1016) | 841 MB (828 to 851) |

The first shared preview is no faster, because it starts the background process. The saving is smaller than one whole process, because each preview keeps its own page and its own drawing state for its terminal.

Sharing has two costs. All shared previews run on one main thread, so a document that keeps that thread busy slows the other previews. The background process also stays for 30 seconds after its last preview closes.

## How the numbers were taken

pixel can report its own work. `PIXEL_KITTY_LOG=<file>` writes one line for each draw, with the bytes and images it sent. `TERMINAL_BROWSER_AUTOPROFILE_MS=<ms>` with `TERMINAL_BROWSER_PROFILE_DIR=<directory>` writes a profile of the engine's frames after that many milliseconds. pixel does not document these variables, so they can change.

The frame times above come from that profile, with the profiler on for both sides. Scroll input was sent to the page through the Chrome DevTools Protocol. The time to show a preview runs from the start of the command to a loaded page with content. Memory is the proportional set size of every process of the previews.
