use super::*;
use glam::DVec2;
use serde::Deserialize;
fn lm() -> Landmarks {
    Landmarks {
        eye_l: Point { x: 38., y: 24. },
        eye_r: Point { x: 22., y: 24. },
        mouth: Point { x: 30., y: 33. },
        chin: Point { x: 30., y: 40. },
        crown: Point { x: 30., y: 4. },
        eye_frames: None,
        torso_frame: None,
        mouth_frame: None,
        modes: Default::default(),
    }
}
#[test]
fn segmentation_preserves_each_alpha_exactly_once() {
    let rgba = vec![255; 64 * 64 * 4];
    let parts = separate(&rgba, 64, 64, &lm(), 0., None);
    for i in 0..64 * 64 {
        assert_eq!(parts.iter().map(|p| p[i] as u32).sum::<u32>(), 255);
    }
}
#[test]
fn border_flood_preserves_enclosed_same_color() {
    let mut rgba = vec![255; 9 * 9 * 4];
    for y in 2..7 {
        for x in 2..7 {
            let i = (y * 9 + x) * 4;
            rgba[i..i + 3].fill(0);
        }
    }
    rgba[(4 * 9 + 4) * 4..(4 * 9 + 4) * 4 + 3].fill(255);
    let mask = foreground(&rgba, 9, 9, 20.);
    assert_eq!(mask[0], 0);
    assert_eq!(mask[4 * 9 + 4], 255);
}
#[test]
fn mesh_does_not_cross_a_hole() {
    let mut mask = vec![255; 32 * 32];
    for y in 10..22 {
        for x in 10..22 {
            mask[y * 32 + x] = 0;
        }
    }
    let mesh = mesh_for(&mask, 32, 32, 14);
    assert!(!mesh.triangles.is_empty());
    // B4: the mesh extends `MESH_SUPPORT_RADIUS` px into the hole (transparent margin for the
    // anti-aliased edge) but never across the rest of it.
    let support = mesh_support_mask(&mask, 32, 32);
    for t in mesh.triangles.as_chunks::<3>().0 {
        let p = (mesh.vertices[t[0]].v() + mesh.vertices[t[1]].v() + mesh.vertices[t[2]].v()) / 3.;
        assert!(support[p.y as usize * 32 + p.x as usize] > 0);
    }
    let mut hole_drawn = 0;
    for t in mesh.triangles.as_chunks::<3>().0 {
        let tri = [
            mesh.vertices[t[0]],
            mesh.vertices[t[1]],
            mesh.vertices[t[2]],
        ];
        crate::rig::raster::rasterize_triangle(tri, 32, 32, |x, y, _| {
            if (13..19).contains(&x) && (13..19).contains(&y) {
                hole_drawn += 1;
            }
        });
    }
    assert_eq!(hole_drawn, 0, "mesh covers the hole centre");
}
#[test]
fn contour_mesh_covers_boundary_and_passes_extreme_pose_quality() {
    let mut mask = vec![0u8; 64 * 64];
    for y in 8..56 {
        for x in 14..50 {
            mask[y * 64 + x] = 255;
        }
    }
    let landmarks = lm();
    let mesh = art_mesh_for_part(&mask, 64, 64, 14, "face", &landmarks);
    let report = check_mesh_quality(&mesh, &mask, 64, 64, "face", &landmarks);
    assert!(report.triangle_count > 10);
    assert_eq!(report.hole_crossings, 0);
    assert_eq!(report.flipped_at_extremes, 0);
    assert!(mesh
        .vertices
        .iter()
        .any(|v| (v.x - landmarks.chin.x).abs() < 4.0 && (v.y - landmarks.chin.y).abs() < 4.0));
}
#[test]
fn rest_pose_and_rotation_keep_pivot() {
    let l = lm();
    let p = Point { x: 20., y: 30. };
    let q = deform(p, "face", &l, &Pose::default());
    assert!((p.x - q.x).abs() < 1e-9);
    assert!((p.y - q.y).abs() < 1e-9);
    let pivot = Point { x: 30., y: 40. };
    let q = deform(
        pivot,
        "face",
        &l,
        &Pose {
            angle_z: 15.,
            ..Pose::default()
        },
    );
    assert_eq!(q.x, pivot.x);
    assert_eq!(q.y, pivot.y);
}
#[test]
fn invalid_payload_rejected() {
    assert!(check_size(100000, 1).is_err());
    assert!(decode_bytes("AAAA", 2).is_err());
}
#[test]
fn fill_stays_inside_canvas_and_keeps_visible_separated() {
    let mut mask = vec![0; 9];
    mask[0] = 255;
    let occ = fill_occlusion(&[255; 36], &mask, 3, 3, 1, Some("eye_r"));
    assert_eq!(occ.combined_mask.iter().filter(|a| **a > 0).count(), 3);
    assert_eq!(occ.rgba.len(), 36);
    assert_eq!(occ.filled_pixels, 2);
    assert_eq!(occ.fill_kind, "neighbor");
    assert!(occ.warning.is_some());
    for (i, (&m, &fm)) in mask.iter().zip(occ.fill_mask.iter()).enumerate() {
        assert!(!(m > 0 && fm > 0));
        assert_eq!(occ.combined_mask[i], m.max(fm));
    }
    assert_eq!(
        effective_part_mask(&mask, Some(&occ.fill_mask)),
        occ.combined_mask
    );
}
#[test]
fn eroded_fill_occlusion_avoids_outer_dark_outline() {
    let w = 11usize;
    let h = 11usize;
    let mut rgba = vec![0u8; w * h * 4];
    let mut mask = vec![0u8; w * h];
    for y in 2..9 {
        for x in 2..9 {
            let i = y * w + x;
            mask[i] = 255;
            let is_rim = x == 2 || x == 8 || y == 2 || y == 8;
            let rgb = if is_rim {
                [10, 10, 10]
            } else {
                [240, 200, 180]
            };
            rgba[i * 4..i * 4 + 4].copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
        }
    }
    let occ = fill_occlusion(&rgba, &mask, w, h, 2, Some("face"));
    assert!(occ.filled_pixels > 0);
    // Check expanded ring pixel (1, 5) just outside the dark rim: must sample interior skin, not dark outline!
    let probe = 5 * w + 1;
    assert_eq!(occ.fill_mask[probe], 255);
    assert!(
        occ.rgba[probe * 4] >= 220,
        "expected interior skin RGB, got {:?}",
        &occ.rgba[probe * 4..probe * 4 + 4]
    );
    // Original visible pixels remain completely intact.
    let rim = 5 * w + 2;
    assert_eq!(occ.rgba[rim * 4], 10);
}
#[test]
fn hair_sway_profile_scales_by_role_and_strand() {
    let l = lm();
    let pt = Point { x: 30., y: 30. };
    let pose = Pose {
        hair: 1.0,
        ..Pose::default()
    };
    let front = deform(pt, "hair_front", &l, &pose);
    let front2 = deform(pt, "hair_front_2", &l, &pose);
    let side = deform(pt, "hair_side_L", &l, &pose);
    let back = deform(pt, "hair_back", &l, &pose);
    assert!(front2.x > front.x);
    assert!(side.x > back.x);
}
#[test]
fn part_overlap_margins_scale_with_resolution_and_cover_opposing_motion() {
    let scale_lm = |s: f64| Landmarks {
        eye_l: Point {
            x: 38.0 * s,
            y: 24.0 * s,
        },
        eye_r: Point {
            x: 22.0 * s,
            y: 24.0 * s,
        },
        mouth: Point {
            x: 30.0 * s,
            y: 33.0 * s,
        },
        chin: Point {
            x: 30.0 * s,
            y: 40.0 * s,
        },
        crown: Point {
            x: 30.0 * s,
            y: 4.0 * s,
        },
        eye_frames: None,
        torso_frame: None,
        mouth_frame: None,
        modes: Default::default(),
    };
    let m_1024 = part_overlap_margins(&scale_lm(16.0), 1024, 1024);
    let m_2048 = part_overlap_margins(&scale_lm(32.0), 2048, 2048);
    assert!(m_1024.neck_collar_x > 14 && m_1024.hair_side_front_seam > 14);
    assert!(m_2048.neck_collar_x > m_1024.neck_collar_x);
    assert!(m_2048.hair_back_underlap > m_1024.hair_back_underlap);

    let lm_1024 = scale_lm(16.0);
    // Verify opposing head-body displacement at mid-collar stays within neck_collar_x/y.
    let collar_pt = Point {
        x: lm_1024.chin.x,
        y: lm_1024.chin.y + 120.0,
    };
    let opposing = Pose {
        angle_x: -30.0,
        angle_y: -30.0,
        angle_z: -20.0,
        body_angle_x: 10.0,
        body_angle_y: 10.0,
        body_angle_z: 10.0,
        breath: 1.0,
        ..Pose::default()
    };
    let neck_p = deform(collar_pt, "neck", &lm_1024, &opposing);
    let clothes_p = deform(collar_pt, "clothes", &lm_1024, &opposing);
    assert!(
        (neck_p.x - clothes_p.x).abs() <= m_1024.neck_collar_x as f64,
        "neck_p.x={} clothes_p.x={} margin={}",
        neck_p.x,
        clothes_p.x,
        m_1024.neck_collar_x
    );
    assert!(
        (neck_p.y - clothes_p.y).abs() <= m_1024.neck_collar_y as f64,
        "neck_p.y={} clothes_p.y={} margin={}",
        neck_p.y,
        clothes_p.y,
        m_1024.neck_collar_y
    );

    // Verify opposing hair_side vs hair_front sway at temple/cheek stays within hair_side_front_seam.
    let cheek_hair_pt = Point {
        x: lm_1024.eye_r.x - 100.0,
        y: lm_1024.chin.y,
    };
    let sway_pose = Pose {
        hair: 1.0,
        hair_side: -1.0,
        ..Pose::default()
    };
    let front_p = deform(cheek_hair_pt, "hair_front", &lm_1024, &sway_pose);
    let side_p = deform(cheek_hair_pt, "hair_side_R", &lm_1024, &sway_pose);
    assert!(
        (front_p.x - side_p.x).abs() <= m_1024.hair_side_front_seam as f64,
        "front_p.x={} side_p.x={} seam={}",
        front_p.x,
        side_p.x,
        m_1024.hair_side_front_seam
    );
}
#[test]
fn recommended_fill_radius_matches_shared_rust_ts_parity_fixture() {
    #[derive(Deserialize)]
    struct RoleCase {
        id: String,
        role: PartRole,
    }
    #[derive(Deserialize)]
    struct PartCase {
        id: String,
        role: Option<PartRole>,
        radius: usize,
    }
    #[derive(Deserialize)]
    struct FrameCase {
        label: String,
        width: usize,
        height: usize,
        landmarks: Landmarks,
        parts: Vec<PartCase>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        role_inference: Vec<RoleCase>,
        frames: Vec<FrameCase>,
    }
    let fixture: Fixture = serde_json::from_str(include_str!(
        "../../../tests/fixtures/fill-radius-parity.json"
    ))
    .expect("parse fill-radius parity fixture");
    assert!(!fixture.role_inference.is_empty() && !fixture.frames.is_empty());
    for c in &fixture.role_inference {
        assert_eq!(infer_part_role(&c.id, None), c.role, "role of {}", c.id);
    }
    let mut checked = 0;
    for f in &fixture.frames {
        for p in &f.parts {
            let got = recommended_fill_radius(&p.id, p.role, &f.landmarks, f.width, f.height);
            assert_eq!(got, p.radius, "{} / {} ({:?})", f.label, p.id, p.role);
            checked += 1;
        }
    }
    // Variable multi-hair IDs must resolve through roles, not the fixed 18-ID table.
    let ids: Vec<&str> = fixture.frames[0]
        .parts
        .iter()
        .map(|p| p.id.as_str())
        .collect();
    for id in [
        "hair_front_2",
        "hair_side_L_2",
        "hair_side_R_3",
        "hair_back_3",
    ] {
        assert!(ids.contains(&id), "fixture must cover {id}");
        assert!(!IDS.contains(&id));
    }
    assert!(checked > 0);
}
#[test]
fn large_curved_torso_mesh_is_dense_and_hole_free() {
    // Large C-shaped off-shoulder silhouette (720x520) matching wide sleeve/collar geometry.
    let w = 720usize;
    let h = 520usize;
    let mut mask = vec![0u8; w * h];
    for y in 40..500 {
        for x in 40..680 {
            // Carve U-shaped neck cutout in upper-center
            let in_neck_bay = y < 220 && (x as f64 - 360.0).abs() < 85.0;
            // Curved shoulder outer contour
            let dx = (x as f64 - 360.0) / 315.0;
            let top_curve = 65.0 + 110.0 * dx * dx;
            if !in_neck_bay && (y as f64) >= top_curve {
                mask[y * w + x] = 255;
            }
        }
    }
    let mesh = mesh_for(&mask, w, h, 14);
    let l = Landmarks {
        eye_l: Point { x: 400., y: 120. },
        eye_r: Point { x: 320., y: 120. },
        mouth: Point { x: 360., y: 165. },
        chin: Point { x: 360., y: 195. },
        crown: Point { x: 360., y: 40. },
        eye_frames: None,
        torso_frame: None,
        mouth_frame: None,
        modes: Default::default(),
    };
    let report = check_mesh_quality(&mesh, &mask, w, h, "clothes", &l);
    assert!(
        report.triangle_count >= 120,
        "expected >=120 tris, got {}",
        report.triangle_count
    );
    assert_eq!(report.hole_crossings, 0);
    assert_eq!(report.flipped_at_extremes, 0);
}
#[test]
fn new_body_eye_brow_mouth_hair_params_deform_correctly() {
    let l = lm();
    let eye_pt = Point { x: 38., y: 24. };
    let gazed = deform(
        eye_pt,
        "eyeL_iris",
        &l,
        &Pose {
            eye_ball_x: 1.,
            eye_ball_y: 1.,
            ..Pose::default()
        },
    );
    assert!(gazed.x > eye_pt.x && gazed.y < eye_pt.y);

    let brow_pt = Point { x: 38., y: 18. };
    let brow_up = deform(
        brow_pt,
        "browL",
        &l,
        &Pose {
            brow_l_y: 1.,
            ..Pose::default()
        },
    );
    assert!(brow_up.y < brow_pt.y);

    let shoulder = Point { x: 48., y: 52. };
    assert_eq!(
        deform(shoulder, "clothes", &l, &Pose::default()).x,
        shoulder.x
    );
    let breathed = deform(
        shoulder,
        "clothes",
        &l,
        &Pose {
            breath: 1.,
            ..Pose::default()
        },
    );
    assert!(breathed.y < shoulder.y);

    let hair_side = Point { x: 30., y: 30. };
    let moved_side = deform(
        hair_side,
        "hair_side_L",
        &l,
        &Pose {
            hair_side: 1.,
            ..Pose::default()
        },
    );
    let unmoved_front = deform(
        hair_side,
        "hair_front",
        &l,
        &Pose {
            hair_side: 1.,
            ..Pose::default()
        },
    );
    assert!(moved_side.x > hair_side.x);
    assert!((unmoved_front.x - hair_side.x).abs() < 1e-9);

    // Glasses stay anchored to head rotation without eye blink collapse; hairpins sway softly with hair.
    let glasses_pt = Point { x: 38., y: 24. };
    let glasses_blink = deform(
        glasses_pt,
        "acc_glasses",
        &l,
        &Pose {
            eye_l: 0.,
            hair: 1.,
            ..Pose::default()
        },
    );
    assert!((glasses_blink.y - glasses_pt.y).abs() < 1e-9);
    assert!((glasses_blink.x - glasses_pt.x).abs() < 1e-9);
    let pin_pt = Point { x: 40., y: 26. };
    let pin_sway = deform(
        pin_pt,
        "acc_hairpin",
        &l,
        &Pose {
            hair: 1.,
            ..Pose::default()
        },
    );
    assert!(pin_sway.x > pin_pt.x);
    let collar_breathed = deform(
        shoulder,
        "clothes_collar",
        &l,
        &Pose {
            breath: 1.,
            ..Pose::default()
        },
    );
    assert!((collar_breathed.y - breathed.y).abs() < 1e-9);
}
#[test]
fn closed_eyelid_keeps_smooth_brow_to_lid_curve_without_cheek_droop() {
    let l = lm();
    let closed = Pose {
        eye_l: 0.,
        ..Pose::default()
    };
    let top_corner = Point { x: 43., y: 20. };
    let mid_lid = Point { x: 38., y: 22.5 };
    let low_corner = Point { x: 43., y: 25. };
    let d_top = deform(top_corner, "eyeL_upper", &l, &closed);
    let d_mid = deform(mid_lid, "eyeL_upper", &l, &closed);
    let d_low = deform(low_corner, "eyeL_upper", &l, &closed);
    // T10: lid texels move down monotonically; below the lash line (default frame) they
    // translate with the lash, whose travel shrinks toward the thin aperture corners, so the
    // outer corner moves at most a tenth of an eye distance (no droop onto the cheek).
    let dist = 16.0;
    assert!(d_top.y >= top_corner.y);
    assert!(d_mid.y >= mid_lid.y && d_mid.y <= l.eye_l.y + dist * 0.2);
    assert!(d_low.y >= low_corner.y - 1e-6, "{d_low:?}");
    assert!(
        d_low.y - low_corner.y <= dist * 0.1,
        "outer corner droops onto cheek: {d_low:?}"
    );
    assert!(d_mid.y >= d_top.y);
}
#[test]
fn art_mesh_builds_role_aware_radial_iris_arch_eyelid_and_thin_ribbon_without_orphans() {
    let l = lm();
    let w = 64usize;
    let h = 64usize;
    // 1. Circular iris -> expects center pupil vertex & zero orphan vertices.
    let mut iris_mask = vec![0u8; w * h];
    for y in 16..33 {
        for x in 30..47 {
            let dx = x as f64 - 38.0;
            let dy = y as f64 - 24.0;
            if dx * dx + dy * dy <= 49.0 {
                iris_mask[y * w + x] = 255;
            }
        }
    }
    let iris_mesh = art_mesh_for_part(&iris_mask, w, h, 14, "eyeL_iris", &l);
    assert!(!iris_mesh.triangles.is_empty());
    assert_eq!(iris_mesh.uv.len(), iris_mesh.vertices.len());
    let mut used = vec![false; iris_mesh.vertices.len()];
    for &idx in &iris_mesh.triangles {
        used[idx] = true;
    }
    assert!(
        used.into_iter().all(|b| b),
        "iris ArtMesh must contain zero orphan vertices"
    );
    assert!(
        iris_mesh
            .vertices
            .iter()
            .any(|v| (v.x - 38.5).abs() < 1.2 && (v.y - 24.5).abs() < 1.2),
        "iris ArtMesh should place pupil center vertex"
    );

    // 2. Thin curved hairline accessory / brow -> must never drop to 0 triangles.
    let mut thin_pin = vec![0u8; w * h];
    for x in 18..42 {
        let y = 14 + ((x as isize - 30).abs() / 6) as usize;
        thin_pin[y * w + x] = 255;
        thin_pin[(y + 1) * w + x] = 255;
    }
    let pin_mesh = art_mesh_for_part(&thin_pin, w, h, 14, "acc_hairpin", &l);
    let pin_report = check_mesh_quality(&pin_mesh, &thin_pin, w, h, "acc_hairpin", &l);
    assert!(
        pin_report.triangle_count >= 6,
        "thin hairpin collapsed to {} tris",
        pin_report.triangle_count
    );
    assert_eq!(pin_report.hole_crossings, 0);
    assert_eq!(pin_report.flipped_at_extremes, 0);

    // 3. Curved eyelid -> smooth contour + arch strips with 0 extreme-pose flips.
    let mut lid_mask = vec![0u8; w * h];
    for x in 28..49 {
        let dx = (x as f64 - 38.0) / 10.0;
        let yc = 20.0 + 3.0 * dx * dx;
        for y in 0..h {
            if (y as f64 - yc).abs() <= 2.2 {
                lid_mask[y * w + x] = 255;
            }
        }
    }
    let lid_mesh = art_mesh_for_part(&lid_mask, w, h, 14, "eyeL_upper", &l);
    let lid_report = check_mesh_quality(&lid_mesh, &lid_mask, w, h, "eyeL_upper", &l);
    assert!(lid_report.triangle_count >= 12);
    assert_eq!(lid_report.hole_crossings, 0);
    assert_eq!(lid_report.flipped_at_extremes, 0);
}

/// B4: at rest an ArtMesh covers every texel with alpha > 0 (anti-aliased edges, faint strokes,
/// isolated specks, thin strands, holes) plus its 8-neighbours, each pixel centre exactly once
/// under the renderer's top-left rule — for every mesh role.
#[test]
fn art_mesh_covers_every_alpha_texel_once_for_every_role() {
    let (w, h) = (96usize, 96usize);
    let mut mask = vec![0u8; w * h];
    for y in 0..h {
        for x in 0..w {
            let (fx, fy) = (x as f64 + 0.5, y as f64 + 0.5);
            // Disk with a 3px anti-aliased falloff and a hole with its own AA ring.
            let r = ((fx - 34.0).powi(2) + (fy - 40.0).powi(2)).sqrt();
            let disk = ((22.0 - r) / 3.0).clamp(0.0, 1.0) * ((r - 6.0) / 2.0).clamp(0.0, 1.0);
            // A comb of 1–2px strands (hair tips) with faint alpha, 3px apart.
            let strand = if (62..86).contains(&x) && x % 4 == 0 && y > 10 + x / 4 && y < 80 {
                if y > 70 {
                    0.04
                } else {
                    0.6
                }
            } else {
                0.0
            };
            // A faint 1px diagonal stroke.
            let stroke = if (x as i64 - y as i64) == 20 && (8..40).contains(&y) {
                0.02
            } else {
                0.0
            };
            let a = disk.max(strand).max(stroke);
            mask[y * w + x] = (a * 255.0).round() as u8;
        }
    }
    // Isolated specks of alpha 1–3.
    for (i, &(x, y)) in [(5usize, 5usize), (90, 6), (8, 88), (70, 90)]
        .iter()
        .enumerate()
    {
        mask[y * w + x] = 1 + i as u8 % 3;
    }
    let l = Landmarks {
        eye_l: Point { x: 44., y: 36. },
        eye_r: Point { x: 24., y: 36. },
        mouth: Point { x: 34., y: 50. },
        chin: Point { x: 34., y: 60. },
        crown: Point { x: 34., y: 18. },
        eye_frames: None,
        torso_frame: None,
        mouth_frame: None,
        modes: Default::default(),
    };
    let target = mesh_coverage_target(&mask, w, h);
    let mut parity_meshes = Vec::new();
    for id in [
        "face",
        "hair_front",
        "eyeL_iris",
        "eyeL_white",
        "eyeL_upper",
        "browL",
        "clothes",
        "",
    ] {
        let mesh = if id.is_empty() {
            mesh_for(&mask, w, h, 14)
        } else {
            art_mesh_for_part(&mask, w, h, 14, id, &l)
        };
        parity_meshes.push(serde_json::json!({
            "id": id,
            "vertices": mesh.vertices.iter().map(|v| [v.x, v.y]).collect::<Vec<_>>(),
            "triangles": mesh.triangles,
        }));
        let mut count = vec![0u32; w * h];
        for t in mesh.triangles.as_chunks::<3>().0 {
            let tri = [
                mesh.vertices[t[0]],
                mesh.vertices[t[1]],
                mesh.vertices[t[2]],
            ];
            crate::rig::raster::rasterize_triangle(tri, w, h, |x, y, _| count[y * w + x] += 1);
        }
        assert!(count.iter().all(|&c| c <= 1), "{id}: overlapping triangles");
        let missed_alpha = (0..w * h).filter(|&i| mask[i] > 0 && count[i] == 0).count();
        let missed_target = (0..w * h).filter(|&i| target[i] && count[i] == 0).count();
        assert_eq!(
            missed_alpha, 0,
            "{id}: {missed_alpha} alpha > 0 texels outside the mesh"
        );
        assert_eq!(
            missed_target, 0,
            "{id}: {missed_target} edge-footprint texels outside the mesh"
        );
        // No last-resort triangle spanning a gap was needed.
        let q = check_mesh_quality(
            &mesh,
            &mask,
            w,
            h,
            if id.is_empty() { "generic" } else { id },
            &l,
        );
        assert_eq!(q.hole_crossings, 0, "{id}: hole-crossing triangles");
    }
    // Rust/TS parity fixture (`tests/pipeline.test.ts` rebuilds the same meshes with `engine.ts`).
    let doc = serde_json::json!({
        "description": "B4 Rust/TS ArtMesh parity: core::art_mesh_for_part / mesh_for over a mask with AA edges, a hole, faint strands, a faint stroke and specks (alpha > 0 pixels as [index, alpha]); TS meshForPart / meshFor must return the same vertices and triangles and cover every alpha > 0 texel.",
        "width": w,
        "height": h,
        "alpha": mask.iter().enumerate().filter(|(_, &a)| a > 0).map(|(i, &a)| [i as u32, a as u32]).collect::<Vec<_>>(),
        "landmarks": l,
        "meshes": parity_meshes,
    });
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/mesh-coverage-parity.json");
    if std::env::var("FLAT2RIG_BLESS").is_ok() {
        std::fs::write(&path, serde_json::to_string(&doc).unwrap() + "\n").unwrap();
    }
    let fixture = std::fs::read_to_string(&path)
        .expect("mesh parity fixture present")
        .replace("\r\n", "\n");
    assert_eq!(
        fixture,
        serde_json::to_string(&doc).unwrap() + "\n",
        "mesh parity fixture drifted (re-bless with FLAT2RIG_BLESS=1)"
    );
}

#[test]
fn deform_with_shapes_matches_rest_and_transforms_contours() {
    let l = lm();
    let eye_pt = Point { x: 40., y: 22. };
    let neutral = RegionDeformParams::neutral();
    let shape_neutral = ShapeDeformInput {
        eye_l: Some(neutral),
        eye_r: Some(neutral),
        mouth: Some(neutral),
    };
    let rest_4 = deform(eye_pt, "eyeL_upper", &l, &Pose::default());
    let rest_5 = deform_with_shapes(
        eye_pt,
        "eyeL_upper",
        &l,
        &Pose::default(),
        Some(&shape_neutral),
    );
    assert!((rest_4.x - rest_5.x).abs() < 1e-6);
    assert!((rest_4.y - rest_5.y).abs() < 1e-6);

    let widened = ShapeDeformInput {
        eye_l: Some(RegionDeformParams {
            width: 1.25,
            upper_curve_delta: 0.4,
            corner: 0.3,
            ..neutral
        }),
        ..ShapeDeformInput::default()
    };
    let moved = deform_with_shapes(eye_pt, "eyeL_upper", &l, &Pose::default(), Some(&widened));
    assert!(moved.x > eye_pt.x);
    assert!(moved.y < eye_pt.y);

    let mouth_corner = Point { x: 36., y: 36. };
    let pursed = ShapeDeformInput {
        mouth: Some(RegionDeformParams {
            width: 0.6,
            ..neutral
        }),
        ..ShapeDeformInput::default()
    };
    let pursed_pt = deform_with_shapes(
        mouth_corner,
        "mouth_upper",
        &l,
        &Pose::default(),
        Some(&pursed),
    );
    assert!(pursed_pt.x < mouth_corner.x);
}

#[test]
fn tilted_head_frame_aligns_smile_arch_and_sad_u_curves() {
    // Simulate ~12 deg head tilt matching portrait illustrations
    let tilt_lm = Landmarks {
        eye_r: Point { x: 40., y: 36. },
        eye_l: Point { x: 80., y: 44. },
        mouth: Point { x: 56., y: 66. },
        chin: Point { x: 54., y: 84. },
        crown: Point { x: 68., y: 8. },
        eye_frames: None,
        torso_frame: None,
        mouth_frame: None,
        modes: Default::default(),
    };
    let hf = HeadFrame::from_landmarks(&tilt_lm, 128, 128);
    let (eye_lu, eye_lv) = hf.to_local(DVec2::new(tilt_lm.eye_l.x, tilt_lm.eye_l.y));
    // T10: probe the lash line itself (the lid's lower edge, default frame without masks); it
    // lands on the closing line, whose expression curvature is checked here.
    let hf0 = HeadFrame::from_landmarks(&tilt_lm, 0, 0);
    let frame = default_eye_frame(eye_lu, eye_lv, hf0.eye_dist);
    let (lash_c, _) = eye_lines_at(&frame, eye_lu);
    let (lash_k, _) = eye_lines_at(&frame, eye_lu + 10.0);
    let tip = hf.to_world(eye_lu, lash_c);
    let corner = hf.to_world(eye_lu + 10.0, lash_k);

    // Smiling expression arches real upper eyelid upward (^) along HeadFrame -v
    let smile_pose = Pose {
        eye_l: 0.0,
        eye_l_smile: 1.0,
        ..Default::default()
    };
    let smile_shape = ShapeDeformInput {
        eye_l: Some(RegionDeformParams {
            upper_curve_delta: 0.9,
            ..RegionDeformParams::neutral()
        }),
        ..ShapeDeformInput::default()
    };
    let tip_s = deform_with_shapes(
        tip.into(),
        "eyeL_upper",
        &tilt_lm,
        &smile_pose,
        Some(&smile_shape),
    );
    let corner_s = deform_with_shapes(
        corner.into(),
        "eyeL_upper",
        &tilt_lm,
        &smile_pose,
        Some(&smile_shape),
    );
    assert!(
        hf.to_local(DVec2::new(tip_s.x, tip_s.y)).1
            < hf.to_local(DVec2::new(corner_s.x, corner_s.y)).1
    );

    // Sad expression dips real upper eyelid downward into (u) where center v > corner v
    let sad_pose = Pose {
        eye_l: 0.0,
        ..Default::default()
    };
    let sad_shape = ShapeDeformInput {
        eye_l: Some(RegionDeformParams {
            upper_curve_delta: -0.95,
            ..RegionDeformParams::neutral()
        }),
        ..ShapeDeformInput::default()
    };
    let tip_sad = deform_with_shapes(
        tip.into(),
        "eyeL_upper",
        &tilt_lm,
        &sad_pose,
        Some(&sad_shape),
    );
    let corner_sad = deform_with_shapes(
        corner.into(),
        "eyeL_upper",
        &tilt_lm,
        &sad_pose,
        Some(&sad_shape),
    );
    assert!(
        hf.to_local(DVec2::new(tip_sad.x, tip_sad.y)).1
            > hf.to_local(DVec2::new(corner_sad.x, corner_sad.y)).1
    );
}

#[test]
fn b3_mouth_rig_cover_and_stretch_parity_fixture() {
    let w = 256usize;
    let h = 256usize;
    let base_lm = Landmarks::new(
        Point { x: 158.0, y: 100.0 },
        Point { x: 98.0, y: 100.0 },
        Point { x: 128.0, y: 146.0 },
        Point { x: 128.0, y: 196.0 },
        Point { x: 128.0, y: 36.0 },
    );

    let fill_rect = |x0: usize, y0: usize, x1: usize, y1: usize| -> Vec<u8> {
        let mut m = vec![0u8; w * h];
        for y in y0..y1 {
            for x in x0..x1 {
                m[y * w + x] = 255;
            }
        }
        m
    };

    // 1. Cover-style mouth (Himikan PSD style: tall cavity covered by upper/lower skin covers,
    //    with a small rest-visible sliver at y=144..147).
    let cover_ids = vec![
        "mouth_inner".to_string(),
        "mouth_lower".to_string(),
        "mouth_upper".to_string(),
    ];
    let cover_eff = vec![
        fill_rect(108, 136, 148, 166), // h = 30px
        fill_rect(107, 146, 149, 170), // h = 24px
        fill_rect(108, 132, 148, 146), // h = 14px
    ];
    let cover_vis = vec![
        fill_rect(114, 144, 142, 147), // rest-visible sliver
        fill_rect(107, 146, 149, 170),
        fill_rect(108, 132, 148, 146),
    ];
    let lm_cover = base_lm.with_mouth_frame(&cover_ids, &cover_vis, &cover_eff, w, h);
    let mf_cover = lm_cover.mouth_frame.as_ref().expect("cover mouth_frame");
    assert!(mf_cover.cover_style, "expected cover_style = true");
    assert!(mf_cover.rest_visible, "expected rest_visible = true");
    assert_eq!(
        crate::rig::raster::layer_opacity_with_landmarks(
            "mouth_inner",
            &Pose::default(),
            &lm_cover
        ),
        1.0
    );

    // 2. Stretch-style mouth (auto-segmented thin cavity + thin lip strokes).
    let stretch_eff = vec![
        fill_rect(112, 143, 144, 149), // h = 6px
        fill_rect(114, 147, 142, 149), // h = 2px
        fill_rect(112, 143, 144, 146), // h = 3px
    ];
    let stretch_vis = vec![
        vec![0u8; w * h],
        fill_rect(114, 147, 142, 149),
        fill_rect(112, 143, 144, 146),
    ];
    let lm_stretch = base_lm.with_mouth_frame(&cover_ids, &stretch_vis, &stretch_eff, w, h);
    let mf_stretch = lm_stretch
        .mouth_frame
        .as_ref()
        .expect("stretch mouth_frame");
    assert!(!mf_stretch.cover_style, "expected cover_style = false");
    assert!(!mf_stretch.rest_visible, "expected rest_visible = false");
    assert_eq!(
        crate::rig::raster::layer_opacity_with_landmarks(
            "mouth_inner",
            &Pose::default(),
            &lm_stretch
        ),
        0.0
    );

    // Verify exact identity at rest for cover-style mouth_inner.
    let sample_pts = [
        Point { x: 128.0, y: 138.0 },
        Point { x: 128.0, y: 146.0 },
        Point { x: 128.0, y: 164.0 },
        Point { x: 112.0, y: 150.0 },
        Point { x: 144.0, y: 150.0 },
    ];
    for &pt in &sample_pts {
        let p_rest = deform_with_shapes(pt, "mouth_inner", &lm_cover, &Pose::default(), None);
        assert!((p_rest.x - pt.x).abs() < 1e-9 && (p_rest.y - pt.y).abs() < 1e-9);
    }

    // Verify cover-style mouth=1 does NOT 3x-stretch mouth_inner below chin.
    let open_pose = Pose {
        mouth: 1.0,
        ..Default::default()
    };
    let bot_cover = deform_with_shapes(
        Point { x: 128.0, y: 164.0 },
        "mouth_inner",
        &lm_cover,
        &open_pose,
        None,
    );
    assert!(
        bot_cover.y < base_lm.chin.y - 10.0,
        "cover mouth_inner bottom ({}) must stay well above chin ({})",
        bot_cover.y,
        base_lm.chin.y
    );

    // Build shared Rust/TS parity fixture.
    let cases: Vec<(&str, Pose, Option<ShapeDeformInput>)> = vec![
        ("rest", Pose::default(), None),
        (
            "open_half",
            Pose {
                mouth: 0.5,
                ..Default::default()
            },
            None,
        ),
        (
            "open_full",
            Pose {
                mouth: 1.0,
                ..Default::default()
            },
            None,
        ),
        (
            "open_smile",
            Pose {
                mouth: 1.0,
                mouth_form: 1.0,
                ..Default::default()
            },
            None,
        ),
        (
            "open_frown",
            Pose {
                mouth: 1.0,
                mouth_form: -1.0,
                ..Default::default()
            },
            None,
        ),
        (
            "shape_o",
            Pose {
                mouth: 0.8,
                mouth_form: -0.4,
                ..Default::default()
            },
            Some(ShapeDeformInput {
                mouth: Some(RegionDeformParams {
                    width: 0.72,
                    roundness_delta: 0.65,
                    corner: -0.25,
                    upper_curve_delta: 0.2,
                    lower_curve_delta: 0.3,
                    ..RegionDeformParams::neutral()
                }),
                ..ShapeDeformInput::default()
            }),
        ),
    ];

    let mut samples = Vec::new();
    for (name, pose, shape) in &cases {
        for part_id in ["mouth_inner", "mouth_upper", "mouth_lower"] {
            for &pt in &sample_pts {
                let c = deform_with_shapes(pt, part_id, &lm_cover, pose, shape.as_ref());
                let s = deform_with_shapes(pt, part_id, &lm_stretch, pose, shape.as_ref());
                samples.push(serde_json::json!({
                    "case": name,
                    "partId": part_id,
                    "pt": [pt.x, pt.y],
                    "cover": [c.x, c.y],
                    "stretch": [s.x, s.y],
                }));
            }
        }
    }

    let fixture = serde_json::json!({
        "description": "B3 mouth rig Rust/TS parity: derive_mouth_frame (cover vs stretch) and deform_with_shapes.",
        "w": w,
        "h": h,
        "landmarks": {
            "eyeL": { "x": base_lm.eye_l.x, "y": base_lm.eye_l.y },
            "eyeR": { "x": base_lm.eye_r.x, "y": base_lm.eye_r.y },
            "mouth": { "x": base_lm.mouth.x, "y": base_lm.mouth.y },
            "chin": { "x": base_lm.chin.x, "y": base_lm.chin.y },
            "crown": { "x": base_lm.crown.x, "y": base_lm.crown.y }
        },
        "coverRects": {
            "innerEff": [108, 136, 148, 166],
            "lowerEff": [107, 146, 149, 170],
            "upperEff": [108, 132, 148, 146],
            "innerVis": [114, 144, 142, 147]
        },
        "stretchRects": {
            "innerEff": [112, 143, 144, 149],
            "lowerEff": [114, 147, 142, 149],
            "upperEff": [112, 143, 144, 146]
        },
        "coverFrame": {
            "coverStyle": mf_cover.cover_style,
            "restVisible": mf_cover.rest_visible,
            "centerU": mf_cover.center_u,
            "halfW": mf_cover.half_w,
            "innerTopV": mf_cover.inner_top_v,
            "innerBotV": mf_cover.inner_bot_v,
            "lipSeamV": mf_cover.lip_seam_v,
            "upperOpenSpan": mf_cover.upper_open_span,
            "lowerOpenSpan": mf_cover.lower_open_span
        },
        "stretchFrame": {
            "coverStyle": mf_stretch.cover_style,
            "restVisible": mf_stretch.rest_visible,
            "centerU": mf_stretch.center_u,
            "halfW": mf_stretch.half_w,
            "innerTopV": mf_stretch.inner_top_v,
            "innerBotV": mf_stretch.inner_bot_v,
            "lipSeamV": mf_stretch.lip_seam_v,
            "upperOpenSpan": mf_stretch.upper_open_span,
            "lowerOpenSpan": mf_stretch.lower_open_span
        },
        "samples": samples
    });

    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/mouth-rig-parity.json");
    let got = serde_json::to_string_pretty(&fixture).unwrap();
    if std::env::var_os("FLAT2RIG_BLESS").is_some() {
        std::fs::write(&path, &got).unwrap();
    } else {
        let expected = std::fs::read_to_string(&path)
            .expect("mouth-rig-parity.json")
            .replace("\r\n", "\n");
        assert_eq!(got, expected);
    }
}

#[test]
fn infer_part_role_strips_overlay_and_back_suffixes_while_preserving_hair_back() {
    assert_eq!(infer_part_role("face_overlay", None), PartRole::Face);
    assert_eq!(infer_part_role("face_overlay_2", None), PartRole::Face);
    assert_eq!(infer_part_role("clothes_back", None), PartRole::Clothes);
    assert_eq!(infer_part_role("clothes_back_3", None), PartRole::Clothes);
    assert_eq!(infer_part_role("hair_back", None), PartRole::HairBack);
    assert_eq!(infer_part_role("hair_back_2", None), PartRole::HairBack);
    assert_eq!(
        infer_part_role("hair_back_overlay", None),
        PartRole::HairBack
    );
    assert_eq!(
        infer_part_role("hair_side_L_back_2", None),
        PartRole::HairSideL
    );
    assert_eq!(infer_part_role("layer_back_7", None), PartRole::Other);
}

#[test]
fn art_mesh_for_part_islands_eliminates_cross_island_bridges() {
    let (w, h) = (96usize, 96usize);
    let mut mask = vec![0u8; w * h];
    // Left hair curtain (x=10..26, y=20..80) and right curtain (x=70..86, y=20..80)
    for y in 20..80 {
        for x in 10..26 {
            mask[y * w + x] = 255;
        }
        for x in 70..86 {
            mask[y * w + x] = 255;
        }
    }
    let l = Landmarks::new(
        Point { x: 60.0, y: 36.0 },
        Point { x: 36.0, y: 36.0 },
        Point { x: 48.0, y: 50.0 },
        Point { x: 48.0, y: 60.0 },
        Point { x: 48.0, y: 12.0 },
    );
    let mesh = art_mesh_for_part_islands(&mask, w, h, 14, "hair_back", &l, None);
    let vi = mesh.vertex_islands.as_ref().expect("vertex_islands set");
    assert_eq!(vi.len(), mesh.vertices.len());
    assert!(vi.contains(&0) && vi.contains(&1));
    for tri in mesh.triangles.as_chunks::<3>().0 {
        assert_eq!(vi[tri[0]], vi[tri[1]], "cross-island triangle detected");
        assert_eq!(vi[tri[0]], vi[tri[2]], "cross-island triangle detected");
    }
}

#[test]
fn skin_frame_context_matches_eval_skin_bases_across_full_envelope() {
    let l = Landmarks::new(
        Point { x: 624.0, y: 352.0 },
        Point { x: 400.0, y: 368.0 },
        Point { x: 516.0, y: 492.0 },
        Point { x: 520.0, y: 560.0 },
        Point { x: 502.0, y: 120.0 },
    );
    let pts = [
        Point { x: 512.0, y: 180.0 },
        Point { x: 340.0, y: 640.0 },
        Point { x: 680.0, y: 820.0 },
    ];
    for pe in &crate::rig::seams::pose_envelope().poses {
        let ctx = SkinFrameContext::new(&l, &pe.pose);
        for &pt in &pts {
            let a = eval_skin_bases(pt, &l, &pe.pose);
            let b = ctx.eval_bases(pt);
            assert!((a.head - b.head).length() < 1e-11, "{}", pe.name);
            assert!((a.neck - b.neck).length() < 1e-11, "{}", pe.name);
            assert!((a.torso - b.torso).length() < 1e-11, "{}", pe.name);
            assert!((a.d_front - b.d_front).length() < 1e-11, "{}", pe.name);
            assert!((a.d_side - b.d_side).length() < 1e-11, "{}", pe.name);
            assert!((a.d_back - b.d_back).length() < 1e-11, "{}", pe.name);
        }
    }
}

#[test]
fn v03_skinning_parity_fixture_matches_rust_deform_mesh_vertex() {
    let lm = Landmarks::new(
        Point { x: 624.0, y: 352.0 },
        Point { x: 400.0, y: 368.0 },
        Point { x: 516.0, y: 492.0 },
        Point { x: 520.0, y: 560.0 },
        Point { x: 502.0, y: 120.0 },
    );
    let vertex_specs: [(&str, &str, [f64; 2], [f32; 6]); 9] = [
        (
            "headRigid",
            "face",
            [512.0, 260.0],
            [1.0, 0.0, 0.0, 0.0, 0.0, 0.0],
        ),
        (
            "neckMid",
            "neck",
            [518.0, 610.0],
            [0.35, 0.45, 0.20, 0.0, 0.0, 0.0],
        ),
        (
            "neckBase",
            "neck",
            [518.0, 680.0],
            [0.05, 0.25, 0.70, 0.0, 0.0, 0.0],
        ),
        (
            "torsoRigid",
            "clothes",
            [512.0, 820.0],
            [0.0, 0.0, 1.0, 0.0, 0.0, 0.0],
        ),
        (
            "collarBlend",
            "clothes",
            [518.0, 645.0],
            [0.08, 0.22, 0.70, 0.0, 0.0, 0.0],
        ),
        (
            "hairSeamShared",
            "hair_side_L",
            [670.0, 560.0],
            [0.30, 0.0, 0.70, 0.0, 0.45, 0.35],
        ),
        (
            "bangsTipFree",
            "hair_front",
            [512.0, 320.0],
            [1.0, 0.0, 0.0, 0.92, 0.0, 0.0],
        ),
        (
            "backHairTipFree",
            "hair_back",
            [720.0, 840.0],
            [0.15, 0.0, 0.85, 0.0, 0.0, 0.95],
        ),
        (
            "eyeIrisLocal",
            "eyeL_iris",
            [624.0, 352.0],
            [0.0, 0.0, 1.0, 0.0, 0.0, 1.0],
        ),
    ];
    let pose_names = [
        "rest",
        "angleX=30",
        "angleY=-30",
        "angleZ=30",
        "angleZ=-30",
        "opp3:head++-/breath1",
        "opp3:head+-+/breath1",
        "same3:head--+/breath1",
        "hairSign:+++",
        "hairSign:+-+",
        "headHairBody:head++/hair-",
        "headHairBody:head--/hair+",
    ];
    let env = &crate::rig::seams::pose_envelope().poses;
    let selected: Vec<&crate::rig::seams::EnvelopePose> = pose_names
        .iter()
        .map(|&name| env.iter().find(|p| p.name == name).expect(name))
        .collect();

    let mut cases = Vec::new();
    for pe in &selected {
        let mut outputs = Vec::new();
        for &(label, part_id, pt, wts) in &vertex_specs {
            let mesh = Mesh {
                vertices: vec![Point { x: pt[0], y: pt[1] }],
                triangles: Vec::new(),
                uv: vec![Point {
                    x: pt[0] / 1024.0,
                    y: pt[1] / 1024.0,
                }],
                skin_weights: Some(wts.to_vec()),
                vertex_islands: Some(vec![0]),
            };
            let got = deform_mesh_vertex(&mesh, 0, part_id, &lm, &pe.pose, pe.pose.shape.as_ref());
            let batch =
                deform_mesh_vertices_batch(&mesh, part_id, &lm, &pe.pose, pe.pose.shape.as_ref());
            assert!((got.x - batch[0].x).abs() < 1e-11 && (got.y - batch[0].y).abs() < 1e-11);
            outputs.push(serde_json::json!({
                "label": label,
                "out": [got.x, got.y],
            }));
        }
        cases.push(serde_json::json!({
            "pose": pe.name,
            "params": pe.pose,
            "outputs": outputs,
        }));
    }

    let doc = serde_json::json!({
        "description": "v0.3 6-channel skinning Rust/TS parity: representative vertices with [wHead, wNeck, wTorso, wSwayFront, wSwaySide, wSwayBack] evaluated across 12 extreme envelope poses via core::deform_mesh_vertex (eyeL_iris must bypass skinWeights and use local facial deform).",
        "width": 1024,
        "height": 1024,
        "landmarks": lm,
        "vertices": vertex_specs.iter().map(|&(label, id, pt, wts)| serde_json::json!({
            "label": label,
            "partId": id,
            "point": pt,
            "skinWeights": wts,
        })).collect::<Vec<_>>(),
        "cases": cases,
    });

    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/skinning-parity.json");
    let pretty = serde_json::to_string_pretty(&doc).unwrap() + "\n";
    if std::env::var_os("FLAT2RIG_BLESS").is_some() {
        std::fs::write(&path, &pretty).unwrap();
    } else {
        let expected: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(&path).expect("skinning-parity.json present"),
        )
        .unwrap();
        let fc = expected["cases"].as_array().unwrap();
        assert_eq!(fc.len(), cases.len());
        for (ec, gc) in fc.iter().zip(&cases) {
            assert_eq!(ec["pose"], gc["pose"]);
            let eo = ec["outputs"].as_array().unwrap();
            let go = gc["outputs"].as_array().unwrap();
            assert_eq!(eo.len(), go.len());
            for (a, b) in eo.iter().zip(go) {
                assert_eq!(a["label"], b["label"]);
                let ax = a["out"][0].as_f64().unwrap();
                let ay = a["out"][1].as_f64().unwrap();
                let bx = b["out"][0].as_f64().unwrap();
                let by = b["out"][1].as_f64().unwrap();
                assert!(
                    (ax - bx).abs() < 1e-9 && (ay - by).abs() < 1e-9,
                    "drift on {}",
                    a["label"]
                );
            }
        }
    }
}
