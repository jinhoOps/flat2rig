//! Rig core: geometry, ArtMeshes, part roles and the deformation field shared with `src/engine.ts`.

mod coupling;
mod deform;
mod eye;
mod fill;
mod geometry;
mod mesh;
mod mesh_quality;
mod mouth;
mod pose;
mod roles;
mod segment;
mod skin;
#[cfg(test)]
mod tests;
mod torso;

pub use coupling::*;
pub use deform::*;
pub use eye::*;
pub use fill::*;
pub use geometry::*;
pub use mesh::*;
pub use mesh_quality::*;
pub use mouth::*;
pub use pose::*;
pub use roles::*;
pub use segment::*;
pub use skin::*;
pub use torso::*;
