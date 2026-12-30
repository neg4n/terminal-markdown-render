//! tmdr's native renderer: everything but the operating system and the web engine, which `sys` names as traits.
//! PORTING.md in packages/tmdr-native says which module is ported from which Blood file, and how.

pub mod cli;
pub mod engine;
pub mod hostfs;
pub mod sys;
pub mod term;
pub mod text;
