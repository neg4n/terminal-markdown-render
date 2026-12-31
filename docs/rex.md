# Rex blocks

The [Rex plugin](../README.md#rex) adds a block of the type `com.neg4n.tmdr.preview`. It shows the same page as `tmdr file.md`, with the same keys. This page covers what you can do with the block from a script. The README has the setup.

It needs Rex 1.1.0-preview.4 or newer. That is the version it was tried with.

## The renderer

A block picks its renderer as `tmdr` does. The native renderer draws it on Apple silicon Macs with macOS 15 or later, and on x64 Linux with WPE WebKit 2.54 or later. Electron draws it everywhere else. `TMDR_RENDERER` names one for all blocks when you set it in `init.lua`:

```lua
cmd = { "env", "TMDR_RENDERER=pixel", "terminal-markdown-render" }
```

A block draws what its own terminal and `scroll_to_line` ask for. With the native renderer nothing else can scroll it.

## Open a block

```sh
rex block new com.neg4n.tmdr.preview '{"path":"/path/to/README.md"}'
```

The path must be absolute. Without a path the block waits until a script calls `open`. `q` closes a block that shows a file. When Rex or the plugin restarts, the block comes back at the same file and line. After a crash it can come back at an earlier line.

The plugin's action opens a block too, and takes the direction of the split:

```sh
rex do terminal_markdown_render path=/path/to/README.md split=down
```

## Control it from a script

`rex block new` prints the block's id. Replace `BLOCK` with it.

`open` shows another file in the block. It answers `{"declined":true}` when `kind` is not `file` or the path is not absolute. It does not check that the file exists.

```sh
rex block call -b BLOCK open '{"items":[{"kind":"file","path":"/path/to/notes.md"}]}'
```

`scroll_to_line` puts a line of the Markdown source at the top. The first line is 1.

```sh
rex block call -b BLOCK scroll_to_line '{"line":120}'
```

`where` answers with the file and the line at the top, such as `{"file":"/path/to/notes.md","line":120}`, or `{"file":null}` when no file is open. After `scroll_to_line` it is the line you asked for, until the reader scrolls.

```sh
rex block call -b BLOCK where
```

When the reader scrolls, the block sends the event `scrolled` with the same `file` and `line`. `scroll_to_line` sends none.

```sh
rex events -s SESSION --json | grep --line-buffered '"scrolled"'
```

## Limits

- Each block is a preview of its own, and uses as much memory as one in a pane.
- Rex does not document its plugin protocol, so an update of Rex can break the block.
- The action works in sessions of the machine that Rex runs on, not in sessions of another host.

## When no block appears

`rex server logs` has the reason, on lines with `plugin=tmdr`. When the renderer crashes, the block says so and names the log file. If `terminal-markdown-render` was installed after Rex loaded its config, run `rex config reload`.

To remove the plugin, close its blocks, delete its lines from `init.lua` and run `rex config reload`.
