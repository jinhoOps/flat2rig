//! Parameter values of one pose and shape overrides.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Pose {
    pub angle_x: f64,
    pub angle_y: f64,
    pub angle_z: f64,
    pub eye_l: f64,
    pub eye_l_smile: f64,
    pub eye_r: f64,
    pub eye_r_smile: f64,
    pub eye_ball_x: f64,
    pub eye_ball_y: f64,
    pub brow_l_y: f64,
    pub brow_l_form: f64,
    pub brow_r_y: f64,
    pub brow_r_form: f64,
    pub mouth_form: f64,
    pub mouth: f64,
    pub body_angle_x: f64,
    pub body_angle_y: f64,
    pub body_angle_z: f64,
    pub breath: f64,
    pub hair: f64,
    pub hair_side: f64,
    pub hair_back: f64,
    /// Eye/mouth shape input carried by envelope expression poses (T10). Not a parameter: never
    /// serialized; `deform` passes it to `deform_with_shapes`.
    #[serde(skip)]
    pub shape: Option<ShapeDeformInput>,
}

impl Default for Pose {
    fn default() -> Self {
        Self {
            angle_x: 0.,
            angle_y: 0.,
            angle_z: 0.,
            eye_l: 1.,
            eye_l_smile: 0.,
            eye_r: 1.,
            eye_r_smile: 0.,
            eye_ball_x: 0.,
            eye_ball_y: 0.,
            brow_l_y: 0.,
            brow_l_form: 0.,
            brow_r_y: 0.,
            brow_r_form: 0.,
            mouth_form: 0.,
            mouth: 0.,
            body_angle_x: 0.,
            body_angle_y: 0.,
            body_angle_z: 0.,
            breath: 0.,
            hair: 0.,
            hair_side: 0.,
            hair_back: 0.,
            shape: None,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegionDeformParams {
    pub width: f64,
    pub roundness_delta: f64,
    pub corner: f64,
    pub upper_curve_delta: f64,
    pub lower_curve_delta: f64,
    pub offset_x: f64,
    pub offset_y: f64,
}

impl RegionDeformParams {
    pub fn neutral() -> Self {
        Self {
            width: 1.0,
            roundness_delta: 0.0,
            corner: 0.0,
            upper_curve_delta: 0.0,
            lower_curve_delta: 0.0,
            offset_x: 0.0,
            offset_y: 0.0,
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShapeDeformInput {
    pub eye_l: Option<RegionDeformParams>,
    pub eye_r: Option<RegionDeformParams>,
    pub mouth: Option<RegionDeformParams>,
}
