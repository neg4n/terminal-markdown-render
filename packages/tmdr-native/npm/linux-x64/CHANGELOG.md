# tmdr-native-linux-x64

## 0.1.1

### Patch Changes

- 69960bf: `tmdr file.md` picks the renderer by itself. The system's WebKit draws the page on Apple silicon Macs with macOS 15 or later, and on x64 Linux with WPE WebKit 2.54 or later and a working bubblewrap. Everywhere else Chromium draws it, as before. The first run that needs Chromium downloads it without asking, into your cache folder when the install belongs to another user, as after `sudo npm install -g`. `--renderer native|pixel` and `TMDR_RENDERER` still override the choice. On a system where neither can draw, such as Windows, tmdr says so.
- e504c35: Going back or forward between two headings of one document shows at once. The picture stood still for up to three seconds.
- e25e150: ctrl+shift+c no longer quits. With the native renderer it copies the selection, in terminals that pass the key on, such as Ghostty on Linux.
- e25e150: The preview works in WezTerm with animated images and long scrolls, which made WezTerm use all memory, and the outline button is whole there. An animated image no longer stops in a slow terminal or over a slow connection. `q` during an animation leaves no stray text at the prompt, and Escape in WezTerm types none into the outline's filter.
- b51c58b: An editor that sends a line over 64 KiB is always disconnected, as with the Chromium renderer. A split in Ghostty on macOS leaves no temporary folder behind when its script fails.
- b295bdf: `alt` with an arrow, a bracket, `_`, `O` or `P` no longer swallows or adds keys in terminals without the Kitty keyboard protocol, and the whole number pad works in those with it. A paste that is cut off no longer blocks the keyboard. `cmd+a` selects the page, and `alt+a` and `alt+c` select and copy where the terminal keeps `cmd` for itself.
- d0ec3d1: The native renderer also works on x64 Linux with WPE WebKit 2.54 or later. It opens no window of its own, so it is the same under Wayland, X11 and SSH.
- 73f98a6: Draw on a Unix socket instead of a terminal when `PIXEL_TERMINAL_STREAM` names one. The Rex plugin shows its preview block this way.
- b295bdf: The page grows and shrinks with the text size of your terminal, and keeps its size when you move the terminal to a display with another scale.
- b295bdf: In tmux, a preview types nothing into the pane beside it any more. A shell or an editor there got `_Gi=5002;OK` on every save. A preview that opens in a window you are not looking at waits for you instead of closing, and one you come back to shows the file as it is now.
- b295bdf: A page that gets shorter while you scroll no longer shows old and new rows together for a moment.
- b295bdf: A wrong `--split` or `--size` is reported also when the file does not exist.
