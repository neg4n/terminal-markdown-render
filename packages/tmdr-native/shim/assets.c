// The files tmdr carries inside its binary, from packages/tmdr-native/gen (built by scripts/build-native.mjs).
// The assembler finds them through the package's include_dirs.
#include <stddef.h>
#include <stdint.h>
#include <string.h>

// The embedded files' hashes: a new file changes this source's input, so its object is rebuilt.
#include "assets-stamp.h"

#define ASSET(sym, file)                                                                                                \
    __asm__(".section __DATA,__const\n"                                                                                 \
            ".globl _" #sym "_start\n"                                                                                  \
            ".p2align 4\n"                                                                                              \
            "_" #sym "_start:\n"                                                                                        \
            ".incbin \"" file "\"\n"                                                                                    \
            ".globl _" #sym "_end\n"                                                                                    \
            "_" #sym "_end:\n"                                                                                          \
            ".byte 0\n"                                                                                                 \
            ".text\n");                                                                                                 \
    extern const uint8_t sym##_start[], sym##_end[];

ASSET(tmdr_engine_js, "engine.js")
ASSET(tmdr_page_js, "page.js")
ASSET(tmdr_lexer_js, "lexer.js")
ASSET(tmdr_mermaid_js, "mermaid.min.js")
ASSET(tmdr_engine_html, "engine.html")
ASSET(tmdr_skill_md, "SKILL.md")
// The protocol's source of truth, so `tmdr --bridge-selftest` can compare its name lists with the runtime's.
ASSET(tmdr_protocol_ts, "../../../src/engine/protocol.ts")
// The scripts pixel's Ghostty and iTerm2 modules run with osascript.
ASSET(tmdr_ghostty_js, "ghostty.js")
ASSET(tmdr_iterm2_list, "iterm2-list.applescript")
ASSET(tmdr_iterm2_split, "iterm2-split.applescript")

// Asset ids, in this order: engine.js, page.js, lexer.js, mermaid.min.js, engine.html, SKILL.md, protocol.ts,
// ghostty.js, iterm2-list.applescript, iterm2-split.applescript.
static const uint8_t *asset_start(uint32_t id, size_t *len) {
    const uint8_t *s = NULL, *e = NULL;
    switch (id) {
    case 0: s = tmdr_engine_js_start; e = tmdr_engine_js_end; break;
    case 1: s = tmdr_page_js_start; e = tmdr_page_js_end; break;
    case 2: s = tmdr_lexer_js_start; e = tmdr_lexer_js_end; break;
    case 3: s = tmdr_mermaid_js_start; e = tmdr_mermaid_js_end; break;
    case 4: s = tmdr_engine_html_start; e = tmdr_engine_html_end; break;
    case 5: s = tmdr_skill_md_start; e = tmdr_skill_md_end; break;
    case 6: s = tmdr_protocol_ts_start; e = tmdr_protocol_ts_end; break;
    case 7: s = tmdr_ghostty_js_start; e = tmdr_ghostty_js_end; break;
    case 8: s = tmdr_iterm2_list_start; e = tmdr_iterm2_list_end; break;
    case 9: s = tmdr_iterm2_split_start; e = tmdr_iterm2_split_end; break;
    default: *len = 0; return NULL;
    }
    *len = (size_t)(e - s);
    return s;
}

uint64_t asset_len(uint32_t id) {
    size_t n;
    asset_start(id, &n);
    return n;
}

// Copies the asset into out; answers how many bytes it copied.
uint64_t asset_copy(uint32_t id, uint8_t *out, size_t cap) {
    size_t n;
    const uint8_t *s = asset_start(id, &n);
    if (!s) return 0;
    if (n > cap) n = cap;
    memcpy(out, s, n);
    return n;
}
