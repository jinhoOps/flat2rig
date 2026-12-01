//! Part proposals: what every input path (layers or single image) hands to the rig.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::single_image::StyleMatchReport;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartProposalMeta {
    pub id: String,
    pub provenance: String,
    pub confidence: f64,
    pub pixel_count: usize,
    pub diagnostics: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartsProposalOutput {
    pub part_ids: Vec<String>,
    pub masks: Vec<Vec<u8>>,
    pub fill_masks: Vec<Option<Vec<u8>>>,
    pub fill_kinds: Vec<String>,
    /// T9 region type / hidden-colour synthesis per part (`None` = not classified).
    #[serde(default)]
    pub fill_regions: Vec<Option<crate::analysis::region_fill::RegionReport>>,
    pub textures: Vec<Option<String>>,
    pub metas: Vec<PartProposalMeta>,
    pub provider: String,
    pub model_hashes: HashMap<String, String>,
    pub postprocess_version: String,
    pub image_hash: String,
    pub style_match: Option<StyleMatchReport>,
}
