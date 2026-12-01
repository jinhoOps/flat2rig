//! Automatic separation of one flat illustration — **experimental and frozen**.
//!
//! The product path is layered input ([`super::layer_input`]). This code is kept working as a demo and
//! offline fallback; it takes fixes that keep it building and deterministic, but no new features and
//! no restructuring. Nothing outside may depend on more than the entry points below, and shared code
//! (`core`, `rig`, the other `analysis` modules) must not grow special cases for it.

mod parts;
mod templates;

pub use parts::{
    propose_parts_auto, propose_parts_auto_with_template_stage, propose_parts_with_sam,
    propose_parts_with_sam_with_options,
};
pub use templates::{with_eval_holdout, StyleMatchReport, TemplateStyleSelection};
