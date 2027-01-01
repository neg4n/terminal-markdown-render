# tmdr-native-darwin-arm64

## 0.1.1

### Patch Changes

- 59e0dad: Play animated GIF, PNG and WebP images while they are on the screen.
- 69960bf: `tmdr file.md` picks the renderer by itself. The system's WebKit draws the page on Apple silicon Macs with macOS 15 or later, and on x64 Linux with WPE WebKit 2.54 or later and a working bubblewrap. Everywhere else Chromium draws it, as before. The first run that needs Chromium downloads it without asking, into your cache folder when the install belongs to another user, as after `sudo npm install -g`. `--renderer native|pixel` and `TMDR_RENDERER` still override the choice. On a system where neither can draw, such as Windows, tmdr says so.
- e504c35: Going back or forward between two headings of one document shows at once. The picture stood still for up to three seconds.
- e25e150: ctrl+shift+c no longer quits. With the native renderer it copies the selection, in terminals that pass the key on, such as Ghostty on Linux.
- d1e2f88: Follow a switch from one dark theme to another, or from one light theme to another, when the pane gets the focus.
- c5cf831: Scroll sync with your editor works again after the preview's engine had to restart.
- e889907: Open files whose name has letters outside ASCII, which stopped the preview at once.
- 5bb6390: A preview no longer starts with a white page when you scroll before the document is there, or with a small one in a new Rex pane.
- e25e150: The preview works in WezTerm with animated images and long scrolls, which made WezTerm use all memory, and the outline button is whole there. An animated image no longer stops in a slow terminal or over a slow connection. `q` during an animation leaves no stray text at the prompt, and Escape in WezTerm types none into the outline's filter.
- b51c58b: An editor that sends a line over 64 KiB is always disconnected, as with the Chromium renderer. A split in Ghostty on macOS leaves no temporary folder behind when its script fails.
- 5fe50aa: The native renderer is now written in Rust. It draws and behaves as before. When it crashes, also from a stack overflow, it gives the terminal back and says why.
- b295bdf: `alt` with an arrow, a bracket, `_`, `O` or `P` no longer swallows or adds keys in terminals without the Kitty keyboard protocol, and the whole number pad works in those with it. A paste that is cut off no longer blocks the keyboard. `cmd+a` selects the page, and `alt+a` and `alt+c` select and copy where the terminal keeps `cmd` for itself.
- b295bdf: A right click, a click with `ctrl` and a drag of a link or an image no longer freeze the preview on macOS.
- 73f98a6: Draw on a Unix socket instead of a terminal when `PIXEL_TERMINAL_STREAM` names one. The Rex plugin shows its preview block this way.
- 106c35f: `--split` works in more terminals. In kitty without a `listen_on` socket it no longer waits 8 seconds and fails: it opens the pane, or says how to turn remote control on. `--size` now gives the preview the share you asked for in WezTerm, in kitty for left and up, and in herdr for right and down. In kitty the pane opens next to the one that ran the command, also when another one has the focus.
- b295bdf: The page grows and shrinks with the text size of your terminal, and keeps its size when you move the terminal to a display with another scale.
- b295bdf: In tmux, a preview types nothing into the pane beside it any more. A shell or an editor there got `_Gi=5002;OK` on every save. A preview that opens in a window you are not looking at waits for you instead of closing, and one you come back to shows the file as it is now.
- b295bdf: A page that gets shorter while you scroll no longer shows old and new rows together for a moment.
- b295bdf: A wrong `--split` or `--size` is reported also when the file does not exist.
- acd97fb: `--split` in a tmux that does not pass images through says how to turn that on. It used to open a pane that closed at once.
