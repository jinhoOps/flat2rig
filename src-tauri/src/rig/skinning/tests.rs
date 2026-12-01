use super::barrier::inspect_mesh_jacobians;
use super::*;
use crate::core::{deform_mesh_vertex, is_local_facial_part};
use crate::rig::islands::extract_part_islands;
use crate::rig::seams::extract_seam_graph;

fn lm_256() -> Landmarks {
    Landmarks::new(
        Point { x: 158.0, y: 100.0 },
        Point { x: 98.0, y: 100.0 },
        Point { x: 128.0, y: 146.0 },
        Point { x: 128.0, y: 196.0 },
        Point { x: 128.0, y: 36.0 },
    )
}

#[test]
fn with_auto_glue_toggles_and_restores_thread_local_flag() {
    assert!(auto_glue_enabled());
    let inside = with_auto_glue(false, || {
        assert!(!auto_glue_enabled());
        42
    });
    assert_eq!(inside, 42);
    assert!(auto_glue_enabled());
}

#[test]
fn build_rig_meshes_without_auto_glue_returns_plain_unweighted_meshes() {
    let (w, h) = (256usize, 256usize);
    let lm = lm_256();
    let ids: Vec<String> = ["hair_back", "face"].map(String::from).to_vec();
    // hair_back is two islands, which Auto-Glue meshes separately.
    let block = |x0: usize, x1: usize, y0: usize, y1: usize, m: &mut [u8]| {
        for y in y0..y1 {
            m[y * w + x0..y * w + x1].fill(255);
        }
    };
    let mut hair = vec![0u8; w * h];
    block(40, 90, 40, 220, &mut hair);
    block(166, 216, 40, 220, &mut hair);
    let mut face = vec![0u8; w * h];
    block(95, 161, 60, 196, &mut face);
    let masks = vec![hair, face];

    let plain = build_rig_meshes(&ids, &masks, &masks, &lm, w, h, false);
    for ((id, mask), mesh) in ids.iter().zip(&masks).zip(&plain) {
        assert!(mesh.skin_weights.is_none() && mesh.vertex_islands.is_none());
        let expected = art_mesh_for_part(mask, w, h, 14, id, &lm);
        assert_eq!(mesh.triangles, expected.triangles);
        let pose = Pose {
            angle_z: 30.0,
            hair: 1.0,
            ..Pose::default()
        };
        let xy = |p: Point| (p.x, p.y);
        assert_eq!(
            xy(deform_mesh_vertex(mesh, 0, id, &lm, &pose, None)),
            xy(crate::core::deform(mesh.vertices[0], id, &lm, &pose))
        );
    }
    let glued = build_rig_meshes(&ids, &masks, &masks, &lm, w, h, true);
    assert!(glued.iter().all(|m| m.skin_weights.is_some()));
}

#[test]
fn solving_twice_gives_the_same_bits() {
    let (w, h) = (256usize, 256usize);
    let lm = lm_256();
    let ids: Vec<String> = [
        "hair_back",
        "neck",
        "clothes",
        "face",
        "hair_side_L",
        "hair_front",
    ]
    .map(String::from)
    .to_vec();
    let rects = [
        (64, 192, 30, 230),
        (114, 142, 170, 215),
        (72, 184, 200, 248),
        (84, 172, 50, 190),
        (168, 196, 60, 228),
        (76, 172, 32, 96),
    ];
    let masks: Vec<Vec<u8>> = rects
        .iter()
        .map(|&(x0, x1, y0, y1)| {
            let mut m = vec![0u8; w * h];
            for y in y0..y1 {
                m[y * w + x0..y * w + x1].fill(255);
            }
            m
        })
        .collect();
    let mut visible = masks.clone();
    for p in 0..masks.len() {
        for upper in &masks[p + 1..] {
            for (v, u) in visible[p].iter_mut().zip(upper) {
                if *u > 0 {
                    *v = 0;
                }
            }
        }
    }
    // Every map instance gets its own hash seed, so an unordered iteration shows up here.
    let first = build_rig_meshes(&ids, &visible, &masks, &lm, w, h, true);
    for _ in 0..3 {
        let again = build_rig_meshes(&ids, &visible, &masks, &lm, w, h, true);
        for (a, b) in first.iter().zip(&again) {
            assert_eq!(a.skin_weights, b.skin_weights);
        }
    }
}

#[test]
fn solve_rig_skinning_glues_seams_protects_bangs_retains_tips_and_has_zero_inversions() {
    let (w, h) = (256usize, 256usize);
    let n = w * h;
    let lm = lm_256();
    let ids: Vec<String> = [
        "hair_back",
        "neck",
        "clothes",
        "face",
        "eyeL_iris",
        "hair_side_L",
        "hair_front",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();

    let mut masks = vec![vec![0u8; n]; ids.len()];
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            // hair_back: wide curtain behind head & shoulders
            if (64..=192).contains(&x) && (30..=230).contains(&y) {
                masks[0][i] = 255;
            }
            // neck: column under chin
            if (114..=142).contains(&x) && (170..=215).contains(&y) {
                masks[1][i] = 255;
            }
            // clothes: torso below y=200
            if (72..=184).contains(&x) && (200..=248).contains(&y) {
                masks[2][i] = 255;
            }
            // face: oval around landmarks
            if ((x as f64 - 128.0) / 48.0).hypot((y as f64 - 120.0) / 72.0) <= 1.0 {
                masks[3][i] = 255;
            }
            // eyeL_iris: local facial part (must NOT receive skin_weights)
            if ((x as f64 - 158.0) / 10.0).hypot((y as f64 - 100.0) / 10.0) <= 1.0 {
                masks[4][i] = 255;
            }
            // hair_side_L: left curtain touching both hair_back, face, and clothes
            if (168..=196).contains(&x) && (60..=228).contains(&y) {
                masks[5][i] = 255;
            }
            // hair_front: bangs over face + long right lock over clothes (Sutteang-like!)
            if ((84..=172).contains(&x) && (32..=96).contains(&y))
                || ((76..=96).contains(&x) && (60..=226).contains(&y))
            {
                masks[6][i] = 255;
            }
        }
    }

    // Visible masks = non-overlapping top-most owner for seam graph extraction.
    let mut vis = vec![vec![0u8; n]; ids.len()];
    for i in 0..n {
        if let Some(top) = (0..ids.len()).rfind(|&p| masks[p][i] > 0) {
            vis[top][i] = 255;
        }
    }
    let roles: Vec<PartRole> = ids.iter().map(|id| infer_part_role(id, None)).collect();
    let graph = extract_seam_graph(&ids, &roles, &vis, w, h);
    let pis = extract_part_islands(&ids, &masks, w, h);
    let mut meshes: Vec<Mesh> = ids
        .iter()
        .enumerate()
        .map(|(p, id)| art_mesh_for_part_islands(&masks[p], w, h, 14, id, &lm, Some(&pis[p])))
        .collect();

    let report = solve_rig_skinning(&ids, &masks, &pis, &graph, &mut meshes, &lm, w, h);
    assert!(report.enabled);
    assert_eq!(report.inverted_triangles, 0, "report={report:?}");
    assert!(
        report.min_det_j >= MIN_JACOBIAN_DET,
        "min_det_j={} < {}",
        report.min_det_j,
        MIN_JACOBIAN_DET
    );
    let min_tip = report.min_tip_amplitude_retention.unwrap_or(0.0);
    assert!(min_tip >= 0.70, "tip retention too low: {min_tip}");

    // eyeL_iris must NOT receive skin_weights.
    assert!(meshes[4].skin_weights.is_none());

    // Check rigid weight normalization across EVERY solved mesh (zero badSum anywhere).
    for (p, mesh) in meshes.iter().enumerate() {
        if is_local_facial_part(&ids[p]) {
            assert!(mesh.skin_weights.is_none());
            continue;
        }
        let sw = mesh.skin_weights.as_ref().expect("non-facial skin_weights");
        assert_eq!(sw.len(), mesh.vertices.len() * 6);
        for vi in 0..mesh.vertices.len() {
            let s = sw[vi * 6] + sw[vi * 6 + 1] + sw[vi * 6 + 2];
            assert!(
                (s - 1.0).abs() < 1e-5,
                "unnormalized rigid sum on {} v{vi}: {s}",
                ids[p]
            );
            for c in 0..6 {
                assert!((0.0..=1.0).contains(&sw[vi * 6 + c]));
            }
        }
    }

    // Check bangs protection on hair_front (p=6).
    let hf_mesh = &meshes[6];
    let hf_sw = hf_mesh
        .skin_weights
        .as_ref()
        .expect("hair_front skin_weights");
    for vi in 0..hf_mesh.vertices.len() {
        let w0 = hf_sw[vi * 6];
        // Bangs over forehead (x in 105..155, y < 85) must stay locked to head (w_head > 0.90).
        let pt = hf_mesh.vertices[vi];
        if (105.0..=155.0).contains(&pt.x) && pt.y < 85.0 {
            assert!(
                w0 > 0.90,
                "bangs vertex ({}, {}) pulled off head: w_head={w0}",
                pt.x,
                pt.y
            );
        }
    }

    // Verify deform_mesh_vertex obeys with_auto_glue(false).
    let v_test = 0usize;
    let pose = Pose {
        angle_x: 30.0,
        body_angle_x: -10.0,
        hair_back: 1.0,
        ..Pose::default()
    };
    let p_auto = deform_mesh_vertex(&meshes[0], v_test, "hair_back", &lm, &pose, None);
    let p_off = with_auto_glue(false, || {
        deform_mesh_vertex(&meshes[0], v_test, "hair_back", &lm, &pose, None)
    });
    let p_ana =
        crate::core::deform_with_shapes(meshes[0].vertices[v_test], "hair_back", &lm, &pose, None);
    assert!((p_off.x - p_ana.x).abs() < 1e-12 && (p_off.y - p_ana.y).abs() < 1e-12);
    let _ = p_auto;
}

/// A pinned head row next to a full torso row (the cliff an eye-core pin makes on a tilted head)
/// and a needle triangle must both end without a fold, and the pins must stay on the head.
#[test]
fn barrier_settles_a_pinned_weight_cliff_and_a_needle_without_moving_pins() {
    let lm = lm_256();
    let (cols, rows, cell) = (9usize, 13usize, 8.0f64);
    let mut vertices = Vec::new();
    for y in 0..rows {
        for x in 0..cols {
            vertices.push(Point {
                x: 60.0 + x as f64 * cell,
                y: 60.0 + y as f64 * cell,
            });
        }
    }
    let mut triangles = Vec::new();
    for y in 0..rows - 1 {
        for x in 0..cols - 1 {
            let a = y * cols + x;
            triangles.extend([a, a + 1, a + cols, a + 1, a + cols + 1, a + cols]);
        }
    }
    // Needle on the right edge, its middle vertex carrying an unrelated weight.
    let edge = 6 * cols + cols - 1;
    let p = vertices[edge];
    vertices.push(Point {
        x: p.x + 0.2,
        y: p.y + 0.5 * cell,
    });
    triangles.extend([edge, vertices.len() - 1, edge + cols]);
    let n = vertices.len();
    let mesh = Mesh {
        uv: vertices.clone(),
        vertices,
        triangles,
        skin_weights: None,
        vertex_islands: None,
    };
    let pinned: Vec<bool> = (0..n).map(|v| v < 6 * cols).collect();
    let mut weights: Vec<[f64; 6]> = (0..n)
        .map(|v| {
            if pinned[v] {
                [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]
            } else {
                [0.0, 0.0, 1.0, 0.0, 0.8, 0.0]
            }
        })
        .collect();
    weights[n - 1] = [0.5, 0.5, 0.0, 0.9, 0.0, 0.0];
    let poses = barrier_extreme_poses();
    let ctxs: Vec<SkinFrameContext> = poses
        .iter()
        .map(|p| SkinFrameContext::new(&lm, p))
        .collect();
    let sway = vec![true; ctxs.len()];
    assert!(inspect_mesh_jacobians(&mesh, &weights, &ctxs, &sway).1 > 0);

    let (min_det, inverted, _) =
        enforce_jacobian_barrier(&mesh, &mut weights, &pinned, &ctxs, &sway, 256);
    assert_eq!(inverted, 0);
    assert!(min_det >= MIN_JACOBIAN_DET, "minDet {min_det}");
    for (w, &pin) in weights.iter().zip(&pinned) {
        assert!((w[0] + w[1] + w[2] - 1.0).abs() < 1e-9);
        assert!(!pin || (w[0] - 1.0).abs() < 1e-9);
    }
}

#[test]
fn tilted_head_rig_skinning_has_zero_inversions_and_normalized_weights() {
    let (w, h) = (256usize, 256usize);
    let n = w * h;
    // ~16 deg tilted landmarks mimicking st-sutteang-b5.
    let lm = Landmarks::new(
        Point { x: 168.0, y: 82.0 },
        Point { x: 116.0, y: 97.0 },
        Point { x: 150.0, y: 117.0 },
        Point { x: 156.0, y: 139.0 },
        Point { x: 125.0, y: 28.0 },
    );
    let ids: Vec<String> = ["hair_back", "neck", "clothes", "face", "hair_front"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let mut masks = vec![vec![0u8; n]; ids.len()];
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if (44..=212).contains(&x) && (22..=250).contains(&y) {
                masks[0][i] = 255;
            }
            if (128..=172).contains(&x) && (124..=175).contains(&y) {
                masks[1][i] = 255;
            }
            if (44..=220).contains(&x) && (126..=254).contains(&y) {
                masks[2][i] = 255;
            }
            if ((x as f64 - 142.0) / 38.0).hypot((y as f64 - 92.0) / 52.0) <= 1.0 {
                masks[3][i] = 255;
            }
            if ((x as f64 - 135.0) / 48.0).hypot((y as f64 - 62.0) / 36.0) <= 1.0
                || ((78..=104).contains(&x) && (72..=248).contains(&y))
            {
                masks[4][i] = 255;
            }
        }
    }
    let mut vis = vec![vec![0u8; n]; ids.len()];
    for i in 0..n {
        if let Some(top) = (0..ids.len()).rfind(|&p| masks[p][i] > 0) {
            vis[top][i] = 255;
        }
    }
    let roles: Vec<PartRole> = ids.iter().map(|id| infer_part_role(id, None)).collect();
    let graph = extract_seam_graph(&ids, &roles, &vis, w, h);
    let pis = extract_part_islands(&ids, &masks, w, h);
    let mut meshes: Vec<Mesh> = ids
        .iter()
        .enumerate()
        .map(|(p, id)| art_mesh_for_part_islands(&masks[p], w, h, 14, id, &lm, Some(&pis[p])))
        .collect();

    let report = solve_rig_skinning(&ids, &masks, &pis, &graph, &mut meshes, &lm, w, h);
    assert_eq!(report.inverted_triangles, 0, "tilted report={report:?}");
    assert!(
        report.min_det_j >= MIN_JACOBIAN_DET,
        "tilted min_det_j={} < {}",
        report.min_det_j,
        MIN_JACOBIAN_DET
    );
    for (p, mesh) in meshes.iter().enumerate() {
        let sw = mesh.skin_weights.as_ref().expect("skin_weights");
        for vi in 0..mesh.vertices.len() {
            let s = sw[vi * 6] + sw[vi * 6 + 1] + sw[vi * 6 + 2];
            assert!((s - 1.0).abs() < 1e-5, "{} v{vi} sum={s}", ids[p]);
        }
        let mq = crate::core::check_mesh_quality(mesh, &masks[p], w, h, &ids[p], &lm);
        assert_eq!(mq.flipped_at_extremes, 0, "mq={mq:?}");
    }
}
