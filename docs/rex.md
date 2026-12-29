# Markdown preview block for Rex

[Rex](https://superlogical.com/rex) 1.1 has blocks that a plugin draws. With this plugin, Rex opens Markdown files in a preview block: the same page and keys as `tmdr file.md`, without a command to type.

This is an experiment. It needs Rex 1.1.0-preview.4 or later, and only that version was tried.

## Set it up

1. Run `tmdr --rex`. It prints an entry for Rex's `init.lua` and changes no file.
2. Paste the entry into `init.lua`, then run `rex config reload`.

The entry holds the full paths of Node and of `terminal-markdown-render`. If one of them moves, for example after a Node upgrade, run `tmdr --rex` again and replace the entry. If `TMDR_RENDERER=native` is set, run `tmdr --renderer pixel --rex`.

## Open a file

Open a `.md` file in Rex's file browser, or make a block yourself:

```sh
rex block new com.neg4n.tmdr.preview '{"path":"/path/to/README.md"}'
```

The path must be absolute. Without a path the block waits for a file. `q` closes the block. When Rex or the plugin restarts, the block comes back at the same file and line. After a crash it can come back at an earlier line.

## Control it from a script

`rex block new` prints the block's id. Replace `BLOCK` with it.

`open` shows another file in the block. It answers `{"declined":true}` for anything that is not a file.

```sh
rex block call -b BLOCK open '{"items":[{"kind":"file","path":"/path/to/notes.md"}]}'
```

`scroll_to_line` puts a line of the Markdown source at the top. The first line is 1.

```sh
rex block call -b BLOCK scroll_to_line '{"line":120}'
```

`where` answers with the file and the line at the top, such as `{"file":"/path/to/notes.md","line":120}`, or `{"file":null}` when no file is open.

```sh
rex block call -b BLOCK where
```

When the reader scrolls, the block sends the event `scrolled` with the same `file` and `line`. `scroll_to_line` sends none.

```sh
rex events -s SESSION --json | grep --line-buffered '"scrolled"'
```

## Limits

- Each block runs its own Chromium, so it uses as much memory as a preview in a pane of its own.
- Rex does not document its plugin protocol, so an update of Rex can break the block.
- Blocks do not use the native renderer yet.

To remove the block, close the open ones, delete the entry from `init.lua` and run `rex config reload`.
