//! The files the binary carries. scripts/build-native.mjs writes gen/ and must run before this compiles.

use tmdr_core::sys::{Asset, Assets};

pub struct LiveAssets;

impl Assets for LiveAssets {
    fn text(&self, asset: Asset) -> &'static str {
        match asset {
            Asset::EngineJs => include_str!("../../../gen/engine.js"),
            Asset::PageJs => include_str!("../../../gen/page.js"),
            Asset::LexerJs => include_str!("../../../gen/lexer.js"),
            Asset::MermaidJs => include_str!("../../../gen/mermaid.min.js"),
            Asset::EngineHtml => include_str!("../../../gen/engine.html"),
            Asset::Skill => include_str!("../../../gen/SKILL.md"),
            Asset::Protocol => include_str!("../../../../../src/engine/protocol.ts"),
            Asset::GhosttyScript => include_str!("../../../gen/ghostty.js"),
            Asset::ItermList => include_str!("../../../gen/iterm2-list.applescript"),
            Asset::ItermSplit => include_str!("../../../gen/iterm2-split.applescript"),
        }
    }
}
