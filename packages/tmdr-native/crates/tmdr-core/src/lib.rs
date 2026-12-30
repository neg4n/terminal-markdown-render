//! tmdr's native renderer: everything but the operating system and the web engine, which `sys` names as traits.
//! DESIGN.md in packages/tmdr-native says how the modules work together.

pub mod app;
pub mod cli;
pub mod commands;
pub mod engine;
pub mod frames;
pub mod hostfs;
pub mod run_loop;
pub mod screen;
#[cfg(test)]
mod sim_tests;
pub mod smoke;
pub mod split;
pub mod syncsock;
pub mod sys;
pub mod term;
pub mod text;
