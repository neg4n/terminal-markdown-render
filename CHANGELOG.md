# terminal-markdown-render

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
