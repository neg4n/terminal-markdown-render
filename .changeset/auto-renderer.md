---
"terminal-markdown-render": minor
"tmdr-native-darwin-arm64": patch
"tmdr-native-linux-x64": patch
---

`tmdr file.md` picks the renderer by itself. The system's WebKit draws the page on Apple silicon Macs with macOS 15 or later, and on x64 Linux with WPE WebKit 2.54 or later and a working bubblewrap. Everywhere else Chromium draws it, as before. The first run that needs Chromium downloads it without asking, into your cache folder when the install belongs to another user, as after `sudo npm install -g`. `--renderer native|pixel` and `TMDR_RENDERER` still override the choice. On a system where neither can draw, such as Windows, tmdr says so.
