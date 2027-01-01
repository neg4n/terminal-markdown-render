# terminal-markdown-render

## 1.4.0

### Minor Changes

- 69960bf: `tmdr file.md` picks the renderer by itself. The system's WebKit draws the page on Apple silicon Macs with macOS 15 or later, and on x64 Linux with WPE WebKit 2.54 or later and a working bubblewrap. Everywhere else Chromium draws it, as before. The first run that needs Chromium downloads it without asking, into your cache folder when the install belongs to another user, as after `sudo npm install -g`. `--renderer native|pixel` and `TMDR_RENDERER` still override the choice. On a system where neither can draw, such as Windows, tmdr says so.
- d0ec3d1: The native renderer also works on x64 Linux with WPE WebKit 2.54 or later. It opens no window of its own, so it is the same under Wayland, X11 and SSH.
- d8d68bb: Installing no longer downloads Electron, and no longer needs a permission for an install script. The Chromium renderer downloads it once, when it is first used. This needs `unzip`. pixel is now 0.6.11 with Electron 45.8.2.
- 73476d6: Add a plugin for Rex 1.1.0-preview.4 or newer. It shows Markdown files in a preview block, opened with a key, from the command palette or from Rex's file browser. The native renderer draws the block where it runs, and Electron does elsewhere.

### Patch Changes

- e25e150: ctrl+shift+c no longer quits. With the native renderer it copies the selection, in terminals that pass the key on, such as Ghostty on Linux.
- 23687a0: With the Chromium renderer, a `q` typed at once after a click on the outline button goes into the filter field. It sometimes quit the preview.
- b295bdf: A wrong `--split` or `--size` is reported also when the file does not exist.
- acd97fb: `--split` in a tmux that does not pass images through says how to turn that on. It used to open a pane that closed at once.
- 11bd486: The Chromium renderer no longer scrolls on macOS when you scroll in another tab, or in the pane beside a preview whose window was moved. It now scrolls by the terminal's own steps.
- 095c07a: A Mermaid diagram no longer shows its source for a moment before it is drawn.

## 1.3.0

### Minor Changes

- 0a75bbe: Add `--renderer native` and `TMDR_RENDERER=native`, an experiment that draws with macOS's own WebKit instead of Electron on Apple silicon Macs with macOS 15 or later. The default renderer does not change.

## 1.2.1

### Patch Changes

- 96610db: Each preview now runs Chromium in its own temporary profile and deletes it when the preview closes. Before, every preview shared one profile in `~/Library/Application Support/terminal-markdown-render`, and two previews open at once damaged each other's disk and GPU caches: two previews started together logged 5 to 13 cache errors in 15 seconds, and now log none.

## 1.2.0

### Minor Changes

- 6bb77e1: The page has less empty space around the text. The border around the document is gone, and the text starts at the left of the pane, 36px from the edge, instead of in the centre. The row of tabs shows only once you follow a link to a second document. A single document has just the outline button, in the top right corner, and its name stays in the terminal title.

## 1.1.0

### Minor Changes

- cb273ad: `alt+left` and `alt+right` go back and forward like a browser's keys, and so do `ctrl+[` and `ctrl+]` in a terminal with the Kitty keyboard protocol. They work alongside `ctrl+o` and `ctrl+i`.
- 28a2a88: `ctrl+o` goes back to the document or heading a link took you from, and `ctrl+i` goes forward again, like Neovim's jump list. Each place opens where you left it. If Neovim shows the file, the preview goes to Neovim's line instead. `ctrl+i` needs a terminal with the Kitty keyboard protocol, such as Rex.
- 604e2f5: A document with eight or more headings gets a "Filter headings" field at the top of the outline, as on GitHub. Type part of a heading to see only the headings that contain it, in any case. The filter stays as you save, and the outline opens with an empty field again. While the field has focus, `q` types into it instead of quitting. `ctrl+c` still quits.
- 753811d: The preview now has GitHub's README header. It shows the file name and stays at the top while you scroll, and the outline button sits in it. The outline is indented by heading level like GitHub's, marks the section you are reading, and closes when you pick a heading. A heading you jump to lands just below the header.
- c3a9b69: Previews started with `TERMINAL_MARKDOWN_RENDER_SHARE=1` share one background process, so a further preview appears sooner and uses less memory. On one Linux machine, a second preview of the same document appeared in 0.43 to 0.52 s instead of 0.92 to 0.94 s, and the two previews together used about 840 MB instead of about 1010 MB. Sharing is opt-in for now. The background process exits 30 seconds after its last preview closes. If anything goes wrong, the preview runs in its own process, as it does without the variable.
- 4c8af3b: `tmdr` is a shorter name for `terminal-markdown-render`. A global install adds both commands, and the long name works as before.
- e7bec11: The tabs in the header now show the documents you came through, oldest first, with the current one selected. Click a tab to go back to that document. Documents you went back from stay in the row, dimmed, until you follow another link. When the row is too narrow, the tabs that do not fit move into a More menu at its end, as on GitHub. The current tab always stays in view.

### Patch Changes

- 64ec4b4: GitHub alerts such as `> [!NOTE]` now come from the [`marked-github-markdown-alerts`](https://www.npmjs.com/package/marked-github-markdown-alerts) package on npm instead of a copy of its source inside this package. Alerts render the same as before.
- 7dccec8: A footnote reference inside an image's alt text no longer gives its footnote a back arrow that goes nowhere. As on GitHub, the alt text leaves the reference out, and the footnote keeps its number and stays in the list.
- 6dbd2f8: Code colours, diagrams and saves no longer wait for the page's images. Before, a document with a slow or remote image, such as a README with badges, showed plain code until every image had loaded, and a save made in that time showed only after it. Now the colours arrive a few milliseconds after the page shows.
- a195226: Code in a list or a quote gets its colours, and a Mermaid diagram in a list gets drawn, as soon as the first page shows. Before, the preview started its highlighter and diagram helpers early only for code blocks at the start of a line, so in these documents the colours and diagrams arrived later.
- b6340c7: A paragraph full of `*` and `_` no longer freezes the preview or replaces the page with "The file could not be rendered". Before, a 24 KB paragraph of `*a_` repeated took about 9 seconds to show, a 128 KB paragraph of words joined by underscores took about 10, and a 7 KB run of asterisks failed with "Maximum call stack size exceeded". Each now renders in about a tenth of a second or less. A paragraph with more than 500 `*` and `_` shows them as written, without bold or italics, and its code spans stay as they are. The busiest paragraph in 69,000 real documents has 49.
- 6d79c9c: A long document with an unclosed inline tag such as `<span>` in many paragraphs renders instead of showing "The document is nested too deeply to preview." The preview now measures how deep the browser would nest the page. Raw HTML that a browser really nests more than 512 elements deep is still refused. That includes an unclosed `<b>`, `<i>` or `<em>` in each of hundreds of paragraphs, because the browser opens each of them again inside the next paragraph.
- f807087: A document with many long formulas no longer turns into a page of tens of megabytes. Twenty formulas of 10,000 characters made a 30 MB page that took over a second to render. Now, once a document's typeset math passes 8 MB, the formulas after that show as their source, and the same document makes a 9.5 MB page in about half a second. Documents with less math render as before.
- f53764f: Scroll sync stays in step around raw HTML that leaves a `<table>` open. The browser shows the blocks after such a table above it, and the lines around the table scrolled the preview to the wrong place. The preview now skips the lines it cannot place.
- 20739ba: A line of quote markers before a tag, such as `> > > > <div>`, no longer freezes the preview. Before, each extra marker doubled the time the nesting check took, so 24 markers took half a second and 100 never finished. A numbered or bulleted list item that opens an HTML block, such as `1. <div>`, no longer gets a document refused as nested too deeply when the deep-looking lines after it are part of that block.
- 0229c99: A large document nested more than 100 levels deep now gets its "nested too deeply" notice at once. Before, a 4 MB list of nested items kept the preview busy for about 8 seconds and 640 MB of memory before the notice, and a 9 MB pyramid of quotes could run out of memory. Documents that render today render as before.
- dc60732: A raw `<pre>` that starts with a blank line keeps it. In a document whose raw HTML leaves a tag open, the preview dropped one of the blank lines at the top of such a block.
- c3ee7df: Raw HTML can no longer take the id of a footnote, a footnote reference or a heading. A footnote number and its back arrow always go to the footnote and the reference, even when the document has an element with `id="fn-1"`. A heading that comes after an element with its id gets the next free id, as a second heading with the same text does, so its permalink and the outline still reach it. Links to an id that only raw HTML uses work as before.
- ae27f6d: A list item that holds only a no-break space no longer gives the page two blocks that start on the same line. The empty list and the text after it now share one line marker, so every line of the file has at most one place in the preview to scroll to.
- ec39040: A file that a program rewrites in two parts, with a short pause between them, no longer shows its first half for a moment. When a save leaves the file shorter than the page on screen, the preview now waits 40 ms for the file to stop changing instead of 5 ms. Editors that save by writing a new file and renaming it over the old one are not affected.
- 1a4941a: Links in a document are always underlined. The terminal's palette sets their colour, and in a theme with no colours, such as Rex's Silver Point Dark, that is the colour of the text, so a link looked like plain text until you pointed at it. The tabs and the outline stay plain.
- b6edbd7: A `q` typed right after opening the outline goes into its filter field instead of quitting.
- 19d2e1c: Updates `@zenbu-labs/pixel` from 0.4.1 to 0.4.32, and React from 18 to 19, which that version of pixel needs.
- d1d84f6: Scrolling a page with wide code blocks or tables no longer hitches every screen or so. Scrolling is also smoother in Linux sessions that have no display or no GPU compositing, such as over SSH.

## 1.0.2

### Patch Changes

- 6e6964e: When the Electron build that draws the preview is missing, the command says why and prints the one command that downloads it, with its full path. npm 12 and pnpm skip a dependency's install script unless it is allowed, and npx keeps reusing an install made that way. In a terminal it also offers to download it right away.
- a9cdf0a: The npm page describes the package as on GitHub and lists keywords, so npm search finds it for Markdown preview, Neovim, Mermaid and the terminals it runs in.
- eb22454: In a terminal that cannot show images, such as st, the command says so and names the terminals that work, instead of showing an empty box. Inside tmux without image passthrough it prints the line to add to `~/.tmux.conf`.

## 1.0.1

### Patch Changes

- 6f1a3c7: The preview starts again after `npm install` and `npx`. The package asked for any `@zenbu-labs/pixel` 0.4 release, and npm installed 0.4.26, which needs React 19 and crashed on start next to this package's React 18. pixel is now pinned to 0.4.1, the version the package was built and tested with.

## 1.0.0

### Major Changes

- eafcae5: 1.0. The command line, the Neovim plugin and the page are stable, and later changes to them follow semantic versioning. Raw HTML and URLs are now handled as on GitHub, so a document that relied on a tag or attribute GitHub drops looks different than it did in 0.2.0.

### Minor Changes

- 6228494: Emoji shortcodes such as `:tada:` show as emoji, using GitHub's names. Code spans, code blocks, HTML blocks, HTML attributes and URLs keep the shortcode as written, and a heading with a shortcode keeps the same link anchor as on GitHub.
- 4dc749a: The file named on the command line renders as Markdown whatever its extension, so `notes.txt` or `README` gets live reload and scroll sync too. Links to `.mdown`, `.mkdn`, `.mkd` and `.mdx` files open in the preview like `.md` and `.markdown`. Root-relative links and images such as `[licence](/LICENSE)` or `<img src="/docs/logo.png">` point at the root of the git repository that holds the document, as on GitHub. A path that exists from the filesystem root still opens as given.
- 36b02c4: Footnotes render as on GitHub: each `[^1]` reference is a numbered superscript link, and the notes are listed at the end of the page with links back to every reference.
- a332c42: YAML front matter at the top of a file shows as a table of its keys and values, as on GitHub, instead of a rule and a heading. Front matter that is not a YAML mapping shows as a YAML code block.
- 4dc749a: Raw HTML and URLs are handled as on GitHub, which can change how a document from 0.2.0 looks. Raw HTML keeps only the tags and attributes GitHub keeps. Other tags, such as `<button>`, `<form>`, `<svg>` or `<font>`, are removed and their text stays, and the `style`, `class`, `data-*` and event attributes are removed. `<title>`, `<textarea>`, `<style>`, `<xmp>`, `<iframe>`, `<noembed>`, `<noframes>`, `<script>` and `<plaintext>` show as text. Comments are hidden. A link with a `javascript:`, `vbscript:` or `data:` URL shows only its text, an image with one shows without a source, and a bare `ftp://` URL is plain text. A link to `#user-content-<heading>` jumps to that heading.
- 851d5d8: Math renders as on GitHub: `$…$` and `` $`…`$ `` inline, `$$` blocks and `math` code blocks as display formulas. Dollar amounts such as `$5 and $10` stay text. A save typesets only the formulas that changed.
- 67056a3: A `mermaid` code block shows as a diagram, drawn in the terminal's light or dark theme. A document opens without waiting for its diagrams. A save draws only the diagrams that changed and keeps the old drawing on screen until the new one is ready. A diagram with a syntax error, one over 50,000 characters, or one that takes more than 10 seconds to draw shows as its code.
- 4dc749a: More of the page looks as on GitHub. Keyboard keys, collapsible sections, definition lists, highlighted text and left or right aligned images are styled. Nested numbered lists count in roman numerals at the second level and letters at the third. Code blocks fenced as `diff` or `patch` show added lines in green, removed lines in red, hunk headers in cyan and file headers muted. Images written as `<img>` tags on lines of their own stack one below the other.
- 4dc749a: The page has controls as on GitHub. A link icon appears to the left of a heading under the pointer, and clicking it scrolls the heading to the top. A copy button at the top right of a code block copies its code and shows a check mark for two seconds. A document with two or more headings has an outline button at the top right that lists the headings, indented by level, and scrolls to the one you click.
- 4dc749a: A save updates only the blocks of the page that changed, so the preview keeps its scroll position and unchanged blocks keep their state, such as an open section or a loaded image. A save of a 42 KB README shows in about 20 ms, on an Apple M5 MacBook and on a ThinkPad from 2017 alike. A document whose raw HTML is not balanced, such as a `<div>` that is never closed, still reloads on each save. An image file that changes on disk shows again only when its block changes or the page reloads.
- 89ca2a8: `terminal-markdown-render --skill` prints a usage guide for AI agents. The guide ships in the package, so it matches the installed version.
- 9b989a3: Images meant for one theme follow the terminal's background, as on GitHub. An image whose URL ends in `#gh-dark-mode-only` or `#gh-light-mode-only` shows only in that theme, and a `<picture>` with `prefers-color-scheme` sources picks the one for the terminal's theme.

### Patch Changes

- 09fd21c: A file that starts with a byte-order mark renders like any other, so a heading on its first line stays a heading. UTF-16 files with a byte-order mark show their text instead of garbage.
- 4dc749a: A file that cannot be shown gets a page that names it and says why: it does not exist, permission is denied, it is a directory, or it could not be rendered. The preview used to stay blank. A directory or a broken symlink on the command line is reported as "not a file" instead of "no such file", and `--size` without `--split` in a terminal fails with a message instead of being ignored.
- 4dc749a: Documents open and update sooner. The page shows before its code is colored, and the colors follow. All code blocks of a document are highlighted in one pass, code blocks that did not change keep their colors on a save, and highlighting for a page that a newer save replaced stops. What renders math, front matter, emoji shortcodes and raw HTML loads only when a document needs it, and the permalink and copy icons are defined once per page. A document whose raw HTML is not balanced still waits for its colors, because it reloads to show each save.
- e59bc34: When the previewed file is a symlink and it is pointed at another file, scroll sync with editors follows the new file.
- 4dc749a: Headings get the same ids as on GitHub in more cases. A heading with inline HTML drops the tags: `## <a name="install"></a>Install` links as `#install`, and `## <code>foo()</code> API` as `#foo-api`. A heading made only of punctuation or emoji, such as `# !!!`, has no permalink, and the headings after it keep GitHub's anchors.
- 4dc749a: Documents that used to hang, crash or use gigabytes of memory now render or get a notice. A 2.5 MB file packed with links and a file with tens of thousands of blocks render. A document nested too deeply shows a notice instead of freezing the preview. A code block over 100,000 characters, or one that takes more than 10 seconds to color, shows uncolored. A link to `/dev/zero` or another path that is not a regular file shows a notice, and so does a Markdown file over 32 MiB. A link with a malformed percent escape or `%00`, such as `[x](100%.md)`, behaves like a link to a missing file instead of closing the preview. A program that sends an endless line to the scroll sync socket is disconnected, and at most 64 editors connect at once.
- d0edc9a: The preview quits when the `terminal-markdown-render` process is killed, even with `kill -9`, instead of leaving browser processes running in the background.
- 4dc749a: On systems that report file changes, a save shows as soon as the file stops changing, instead of at the next check of the file. Any change to the file counts, not only a new modification time, so a file moved away and back, or made readable again, shows at once. A save made while a document is opening is shown once it has opened, and so is a file created just after the preview said it does not exist.

## 0.2.0

### Minor Changes

- 540903d: Two-way scroll sync with Neovim through the Neovim plugin bundled in the repository.
