# Benchmarks and test results

Every number measured during the performance and hardening work on the `next` branch in December 2026, with how it was measured. Use it to check a claim before making it.

All times are medians. A range in brackets is the fastest and slowest run, or the spread of the round medians where the text says so.

## Machine and method

- **Machine.** Intel Core i7-8650U, a laptop processor from 2017 with 4 cores, 16 GB of memory, Linux, Node 24.18.0. The preview ran on Electron 45.5 with hardware WebGPU on the integrated Intel UHD 620.
- **Load.** The load average was checked before each series and was below 1 in almost all of them. Builds under comparison ran alternately, so drift and noise fell on both.
- **The app.** App numbers come from the real preview in a terminal pane. The page was observed through the Chrome DevTools Protocol.
- **The renderer.** Renderer numbers come from Node, with the renderer loaded as a module and a highlighter that answers at once, so that they time the renderer and not the GPU model.
- **Checks.** Every timed run checked that the work happened: the page is complete, and it holds the expected number of code blocks, formulas and diagrams.

Documents:

| Name | What it is |
| --- | --- |
| commander README | The README of commander.js, 42 KB, 66 code blocks of which 64 name a language |
| 300 formulas | A generated page with 300 formulas, 879 KB as a page because of the embedded math fonts |
| three diagrams | A short page with three Mermaid diagrams |
| plain README | A real README of 2 KB with no code, math or HTML |
| small, medium, large | A 1.9 KB README, the 47 KB README of DOMPurify, and 1.09 MB of READMEs and changelogs joined together |

Builds:

| Name | Commit | What it is |
| --- | --- | --- |
| before | `a28441e` | `next` before the performance work |
| reload | `c5f6b84` | Caches, batched highlighting and lazy loading, page still reloaded on each save |
| in place | `80dabc2` | File events and in-place update of the page |

The code after `80dabc2` shows the first page before highlighting and diagrams are ready and sends less data per update. It was checked in the app at `6c4bb31`, but timed with only two runs per document. See "The current code".

## Saving a file

Time from the file write to the new text in the page, in the real app. 50 saves per cell, in 5 rounds of 10 with the builds alternating.

| Document and edit | before | reload | in place | reload to in place |
| --- | --- | --- | --- | --- |
| commander README, one word in a paragraph | 552 ms (426 to 619) | 152 ms (89 to 213) | 16.6 ms (8.7 to 36.9) | 9.2 times faster |
| commander README, one code block | 543 ms | 144 ms (81 to 196) | 21.0 ms (13.1 to 38.3) | 6.8 times faster |
| 300 formulas | 217 ms | 209 ms (71 to 276) | 17.2 ms (8.8 to 45.8) | 12 times faster |
| three diagrams | 202 ms | 92 ms (22 to 153) | 6.8 ms (2.6 to 11.2) | 13 times faster |

From "before" to "in place" the paragraph save is 33 times faster, the code block save 26 times, the formula page 13 times and the diagram page 30 times. The "before" numbers for the last three rows come from an earlier round of the same test.

Time to the end of the next frame's work on the page: 18.3 ms for the paragraph, 24.3 ms for the code block, 27.6 ms for the formulas and 8.4 ms for the diagrams.

How the two kinds of build were observed:

- A build that reloads was timed to `DOMContentLoaded` of the new page, which is the moment the whole new document has been parsed.
- The in-place build does not navigate. A `MutationObserver` recorded the moment the new text appeared in the page.

Both use the system clock against a timestamp taken just before the write. On the formula page `DOMContentLoaded` comes late because of the fonts. Measured to the first paint that page went from 145 ms to 27.6 ms, which is 5.3 times faster and not 12.

Where the 16.6 ms of the paragraph save goes:

| Step | Time |
| --- | --- |
| The file event reaches the app | 0.5 ms |
| Render, of which lexing the whole document is 2.9 ms | 4.6 ms |
| Reading the file, planning the update and the call into the page | about 9 ms |
| The page applies the update | 1.0 ms |

The fixed part of a save is about 6 ms, measured on the diagram page, where the render takes under 1 ms.

The same save in the reloading build spent 64 ms between the write and the navigation, which was the 100 ms file poll, then 55 ms on the response and 37 ms parsing 165 KB of HTML.

How a save arrives, in the in-place build:

| How the file is written | Time to the new text |
| --- | --- |
| Overwritten in place | 8 ms (5 to 15) |
| Temporary file renamed over it | 8 ms (4 to 10) |
| Renamed to a backup, then written new | 8 ms (8 to 11) |
| `sed -i` | 12 ms (7 to 21) |
| Appended to | 9 ms (8 to 20) |
| Same size, modification time restored | 8 ms (5 to 9) |
| The target of a symlink edited | 9 ms (4 to 14) |

Thirty saves 5 ms apart end on the last version 1 ms after the last write.

## Opening a document

Time from starting the command to the page being parsed. 5 runs per build, alternating.

| Document | before | in place |
| --- | --- | --- |
| commander README | 1,588 ms (1,533 to 1,645) | 1,440 ms (1,388 to 1,465) |
| plain README | not measured | 807 ms (775 to 810) |
| 300 formulas | not measured | 1,070 ms |
| three diagrams | not measured | 1,573 ms |

Where the 1,440 ms goes:

- About 710 ms passes in pixel and Electron before the app's own code runs. This project cannot change it.
- About 610 ms is the wait for the hidden highlighter window, the WebGPU adapter and the first pass of the model. In these builds the page was held back until the code was coloured.
- The page itself parses in 12 to 37 ms.

For the three diagrams, about 750 ms is the wait for the hidden window that draws them.

## The current code

At `6c4bb31` the first page no longer waits for highlighting or diagrams. Two runs per build, so these are indications and not medians.

| Document | First page, in place | First page, current | Complete, in place | Complete, current |
| --- | --- | --- | --- | --- |
| commander README | 1,437 and 1,445 ms | 971 and 1,101 ms | same as first page | 1,664 and 1,725 ms |
| three diagrams | 1,642 and 1,674 ms | 825 and 854 ms | 1,645 and 1,677 ms | 1,492 and 1,574 ms |
| plain README | 796 and 813 ms | 768 and 779 ms | | |
| 300 formulas | 1,079 and 1,180 ms | 1,116 and 1,120 ms | | |

The page with code is there about 400 ms sooner and fully colored about 250 ms later, because the colors are added after the page's images have loaded. Issue #19 tracks that. The page with diagrams is there about 800 ms sooner and complete about 100 ms sooner.

On the software WebGPU adapter the commander README shows at about 1.0 s and is colored at 10.0 s. Before, nothing showed until the colors were ready.

Checked in the app at this commit:

- 640 random edits on eight documents: 570 applied in place, 64 reloaded by design and 6 left the source unchanged. All 72 comparisons with a fresh load were identical.
- Documents that wrap blocks in `<div align="center">` or `<details>` are updated in place: 25 of 25 edits inside, before and after such an element were applied in place and equal to a fresh load.
- A code block with new text is never shown without colors after a save, in 20 of 20. An edited diagram keeps its old drawing until the new one replaces it.
- A file that another process appends to is shown while the writing goes on: 18 updates in 3 s for a small document written every 3 ms, and 48 for a large one written every 30 ms.
- A save in the instant a document opens is shown, in 50 of 50 trials. The build before missed it in 7 of 8.
- Two failures: a file written in two parts 10 ms or more apart shows its first half for up to 22 ms (issue #18), and an editor line inside a closed collapsible section scrolled the section up to 55 px past the top, which is fixed after this commit.

Saves were not timed at this commit.

## The renderer alone

In Node, with the "in place" build.

| Measure | Time |
| --- | --- |
| Render the small document again in a running process | 0.35 ms |
| Render the medium document again | 4.86 ms (4.79 to 5.40) |
| Render the large document again | 433 ms (400 to 435) |
| A save of the commander README, median of 200 simulated edits | 4.6 ms |
| A save of a 95 KB changelog, median of 200 simulated edits | 14.6 ms |
| Render 4,000 formulas again | 70 ms, down from 356 ms |
| 5 MB of prose again | 321 ms |
| Start Node, load the renderer, render the plain README once and write the page | 71.5 ms, down from 138 ms |

`node -e 0` takes 30 ms on this machine, which is the floor for the last row.

What the caches save, measured with a highlighter that takes 5 ms per call, which is close to a real round trip to the GPU model:

| Document | before | with caches |
| --- | --- | --- |
| commander README | 359 ms | 9.1 ms |
| DOMPurify README | 137 ms | 9.9 ms |
| a page with math, diagrams, footnotes and HTML | 70.9 ms | 2.9 ms |
| 300 formulas | 20.4 ms | 2.1 ms |

In a simulation of 200 edits to one document, 97 to 99.5% of the code blocks and 99.9 to 100% of the formulas of each render were unchanged from the render before, which is what the caches reuse.

A large document with one unclosed HTML tag costs more. Its HTML is parsed a second time to close the tag, and that takes about 155 ms of the 385 ms render of the large document. Before that step existed the large document rendered in 186 ms. Issue #17 tracks it.

Against Markdown libraries, measured on the "before" build, for the small, medium and large documents:

| Library | small | medium | large |
| --- | --- | --- | --- |
| this renderer | 0.34 ms | 4.87 ms | 161 ms |
| marked alone | 0.20 ms | 3.41 ms | 101 ms |
| markdown-it | 0.24 ms | 3.78 ms | 135 ms |
| commonmark.js, without tables | 0.13 ms | 1.72 ms | 77.6 ms |
| md4c compiled to WebAssembly | 0.074 ms | 0.889 ms | 25.8 ms |
| micromark with GFM | 1.76 ms | 31.0 ms | 1,839 ms |

marked's lexer is 63% of the render time over 241 real documents. Alerts, math, footnotes, emoji, line markers and the HTML allow-list together add 40 to 70% to marked alone.

## Syntax highlighting

One call to the GPU model, measured in the app's hidden window.

| | Hardware WebGPU, Intel UHD 620 | Software WebGPU, SwiftShader |
| --- | --- | --- |
| First call in a new window | 0.07 to 0.4 s | 7.9 to 8.3 s |
| 30,000 characters | 50 ms | 1.0 s |
| 88,000 characters | 105 ms | 2.9 s |

All code blocks of a document go to the model in one call. On the software adapter a document with 12 code blocks was fully coloured. A highlighter that hangs gives a page with plain code after 15.6 s, the limit for its start-up.

## Against terminal Markdown renderers

Each tool was timed by hyperfine from process start to complete output into a pipe, with colour forced, 50 runs per tool and document. glow on the large document takes 43 s, so it had 10 runs.

| Tool | small | medium | large |
| --- | --- | --- | --- |
| lowdown 2.0.2, `-Tterm` | 2.03 ms | 4.15 ms | 470 ms |
| mdcat 2.7.1 | 7.4 ms | 126 ms | 493 ms |
| glow 2.1.1 | 114 ms | 1,190 ms | 43,300 ms |

lowdown is written in C and does not highlight code. mdcat and glow do. lowdown was timed again in every round. mdcat and glow were timed in the first round only.

This project, in three different senses:

| | small | medium | large |
| --- | --- | --- | --- |
| Render again inside the running preview's renderer | 0.35 ms | 4.86 ms | 433 ms |
| Whole Node process: start, load, render once, write the page | 99.4 ms | 115 ms | 883 ms |
| A save in the real app, 42 KB README | | 16.6 ms | |

Ratios, tool time divided by this project's time. Above 1 means this project is faster.

| Compared with | Rendering again | Whole process | Save in the app |
| --- | --- | --- | --- |
| lowdown | 5.8, 0.85, 1.09 | 0.020, 0.036, 0.53 | 0.25 |
| mdcat | 21, 26, 1.1 | 0.074, 1.1, 0.56 | 7.6 |
| glow | 326, 245, 100 | 1.1, 10, 49 | 72 |

The three numbers in a cell are for the small, medium and large documents. The last column compares a save of the 42 KB README with the tool's whole run on the 47 KB document.

What these comparisons leave out:

- "Rendering again" has no process start, no output and no drawing. It is the work the preview repeats on a save, set against a tool's whole run.
- The tools' times do not include the terminal drawing their output. This project's renderer times do not include Chromium laying out the page. The save in the app does.
- The first row uses a highlighter that answers at once.

A factor of 100 over lowdown, the fastest tool found, holds in none of these senses. For it to hold, a render of the medium document would have to take 40 microseconds. md4c compiled to WebAssembly, the fastest Markdown parser that runs in Node, takes 889 microseconds with none of this project's features.

## Correctness of the in-place update

Checked in the real app on the "in place" build.

- **Same page as a fresh load.** 480 random edits on six documents. 476 were applied in place and 4 reloaded by design. All 54 comparisons with a fresh load were identical byte for byte, including one after 40 updates in a row.
- **Edits that change how neighbours read.** 21 scripted edits, such as a heading turned into a setext heading, a link definition removed, footnotes renumbered and a fence left unclosed. All identical to a fresh load.
- **Nothing else moves.** With the reader at 13,018 px in the commander README, a save below the view leaves the scroll position unchanged to the pixel. A paragraph inserted above moves the content under the reader by 0.04 px. An open collapsible section stays open and an unchanged image is not requested again.
- **Still working after 20 updates.** Scroll sync lands within 1 px in both directions. All 67 copy buttons copy the exact source of their block. Permalinks, outline entries and footnote links reach their targets.

Three failures came out of this check: a document that embeds itself could keep a stale block, a retargeted symlink was not announced to editors, and a save in the instant a document opens was missed. All three are fixed on `next`.

## Fuzzing

Two runs against the renderer, both seeded so that each case can be built again.

| Run | Documents | Result |
| --- | --- | --- |
| First | 1.24 million | 16 defects, of which 8 are fixed outright and 8 are partly fixed or narrowed |
| Second | 262,841 in 45 minutes | 12 new defects in rare shapes, no process crash |

What held in the second run:

- 262,841 renders resolved or rejected with an error. No crash and no unhandled rejection.
- 50,362 documents gave the same page on a fresh renderer, on a renderer with warm caches and when rendered together with others.
- In 255,160 pages nothing from a document was outside `<main>`. No page held a script, frame, form, style or event attribute from a document, or a `javascript:`, `vbscript:` or `data:` URL from a document.
- In 78,333 code blocks the text equalled the source, with highlighters that return malformed results.
- 166,711 pages gave the same tree when built block by block as when parsed whole, which the in-place update relies on.
- Large documents take 0.8 to 1.1 seconds per megabyte, in proportion to their size. Memory did not grow over 12,000 distinct documents.

Inputs that used to take seconds and no longer do:

| Input | Before | Now |
| --- | --- | --- |
| A 195 KB formula | 30 s | 32 ms |
| 64,000 backticks in a row | quadratic | 7 ms |
| 195 KB of YAML front matter with anchors | quadratic | 47 ms |
| 195 KB of short formulas | 1.4 s | 114 ms |
| A 2 MB pyramid of nested quotes | the process ended | refused in 1.1 s |

What is still open is in issues #4 to #17. Issue #16 lists the findings of the second run. The two that a document can trigger with a small file are quadratic time inside marked (#4, a 24 KB file that takes 9 seconds) and the cost of refusing deeply nested documents (#5).

## Tests

369 tests pass on `next` at `6c4bb31`. They run in Node against stand-ins for Electron and for the page, and open no browser.

## What the numbers support

- A save shows in about 17 ms: median 16.6 ms, range 8.7 to 36.9 ms, for a 42 KB README with 64 highlighted code blocks on a 4-core laptop processor from 2017.
- Saves are 33 times faster than before the work, 552 ms to 16.6 ms on that README.
- An edit to a page with Mermaid diagrams shows in 7 ms, and to a page with 300 formulas in 17 ms.
- Only the changed blocks of the page are replaced. The page after 40 updates in a row is identical byte for byte to a fresh load.
- Every code block of a document is highlighted in one GPU call, 30,000 characters in 50 ms on integrated graphics.
- The renderer was fuzzed with 1.5 million generated documents. In the second run of 262,841, nothing escaped the document's container and no process crashed.
- Rendering the 47 KB README again takes 4.9 ms. glow takes 1.19 s for its whole run on the same file and mdcat 126 ms. Say what is compared when using these.

## What the numbers do not support

- "100 times faster than the fastest terminal Markdown renderer." lowdown renders the 47 KB file in 4.15 ms, process start included. This project's renderer alone takes 4.86 ms, and a save in the app takes 16.6 ms.
- Any claim about a fast start. A README with code shows after about 1.0 s in the current code, measured twice, of which 0.7 s is Electron, and it has its colors after about 1.7 s.
- "Instant" for every document. A document whose raw HTML is not balanced reloads on each save, which took 90 to 210 ms in the reloading build.
- Numbers for other machines. Everything here is from one machine.

## Not measured yet

- A save in the current code, which sends only the changed blocks to the page and not the page script with them.
- Opening a document in the current code with more than two runs.
- Chromium's time to load the very large pages of issue #13.
- macOS. All app timings are from Linux.
