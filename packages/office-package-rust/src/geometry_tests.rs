use super::*;

const LIMIT: usize = 16 * 1024 * 1024;
fn element(source: &str) -> Element {
    xml::parse(source, None, None)
        .unwrap()
        .nodes
        .into_iter()
        .find_map(|n| match n {
            Node::Element(e) => Some(e),
            _ => None,
        })
        .unwrap()
}
fn preset(name: &str, adjustments: &str) -> Element {
    element(&format!(
        r#"<a:prstGeom xmlns:a="{MAIN}" prst="{name}"><a:avLst>{adjustments}</a:avLst></a:prstGeom>"#
    ))
}
fn custom(body: &str) -> Element {
    element(&format!(
        r#"<a:custGeom xmlns:a="{MAIN}">{body}</a:custGeom>"#
    ))
}

#[test]
fn poi_test_preset_geometries_all_187_original_definitions() {
    // Apache POI TestPresetGeometries.testRead, extended to unequal aspect ratios.
    assert_eq!(presets().unwrap().len(), 187);
    for name in presets().unwrap().keys() {
        for [w, h] in [[100., 100.], [250., 60.], [60., 250.]] {
            let geometry = read(&preset(name, ""), w, h, &mut { LIMIT })
                .unwrap_or_else(|error| panic!("{name} {w}x{h}: {error}"));
            assert!(!geometry.paths.is_empty(), "{name}");
            assert!(
                geometry.paths.iter().all(|p| !p.path.segments.is_empty()),
                "{name}"
            );
            assert!(geometry.text_bounds.iter().all(|v| v.is_finite()), "{name}");
        }
    }
    assert!(std::ptr::eq(presets().unwrap(), presets().unwrap()));
}

#[test]
fn poi_test_formula_parser_reference_values() {
    // TestFormulaParser.testParse, same expressions and results as upstream.
    let mut guides = Guides {
        values: BTreeMap::new(),
        width: 100.,
        height: 200.,
    };
    for (name, expression, expected) in [
        ("adj1", "val 100", 100.),
        ("adj2", "val 200", 200.),
        ("adj3", "val -1", -1.),
        ("a1", "*/ adj1 2 adj2", 1.),
        ("a2", "+- adj2 a1 adj1", 101.),
        ("a3", "+/ adj1 adj2 adj2", 1.5),
        ("a4", "?: adj3 adj1 adj2", 200.),
        ("a5", "abs -2", 2.),
    ] {
        let value = guides.formula(expression, &mut { LIMIT }).unwrap();
        guides.values.insert(name.into(), value);
        assert_eq!(guides.value(name).unwrap(), expected);
    }
    assert_eq!(guides.value("1.5e2").unwrap(), 150.);
    assert_eq!(guides.value(" -.25 ").unwrap(), -0.25);
    // Java-only hexadecimal/suffixed doubles aren't DrawingML coordinate literals.
    for value in ["0x1p3", "12d", "NaN", "Infinity", "1e999"] {
        assert!(guides.value(value).is_err(), "{value}");
    }
    let long = "1".repeat(50_000) + "x";
    assert!(guides.value(&long).is_err());
    assert!(guides
        .formula(&format!("val {long}"), &mut 1024)
        .unwrap_err()
        .contains("limit"));
}

#[test]
fn guide_math_handles_angles_clamping_degenerate_division_and_errors() {
    let g = Guides {
        values: BTreeMap::new(),
        width: 100.,
        height: 200.,
    };
    for (formula, expected) in [
        ("sin 10 cd4", 10.),
        ("cos 10 cd2", -10.),
        ("tan 10 cd8", 10.),
        ("at2 0 1", 5400000.),
        ("cat2 10 3 4", 6.),
        ("sat2 10 3 4", 8.),
        ("mod 2 3 6", 7.),
        ("sqrt 9", 3.),
        ("max 2 3", 3.),
        ("min 2 3", 2.),
        ("pin 0 -10 100", 0.),
        ("pin 0 120 100", 100.),
        ("pin 10 5 0", 10.),
        ("*/ 1 2 0", 0.),
        ("+/ 1 2 0", 0.),
        ("?: 0 4 5", 5.),
        ("?: 1 4 5", 4.),
        ("val wd32", 3.125),
        ("val ssd16", 6.25),
        ("val hd8", 25.),
    ] {
        assert!(
            (g.formula(formula, &mut { LIMIT }).unwrap() - expected).abs() < 1e-8,
            "{formula}"
        );
    }
    for formula in [
        "sqrt -1",
        "val 1e999",
        "unknown 1",
        "val",
        "val 1 2",
        "val 1 2 3 4",
        "val absent",
        "",
    ] {
        assert!(g.formula(formula, &mut { LIMIT }).is_err(), "{formula}");
    }
}

#[test]
fn adjusted_presets_keep_text_regions_and_independent_paint() {
    let source = preset("triangle", "");
    let original = read(&source, 100., 80., &mut { LIMIT }).unwrap();
    let adjusted = read(
        &preset("triangle", r#"<a:gd name="adj" fmla="val 25000"/>"#),
        100.,
        80.,
        &mut { LIMIT },
    )
    .unwrap();
    assert_ne!(original.paths[0].path, adjusted.paths[0].path);
    assert_eq!(
        original.paths[0].path.segments[1],
        PathSegment::LineTo([50., 0.])
    );
    assert_eq!(
        adjusted.paths[0].path.segments[1],
        PathSegment::LineTo([25., 0.])
    );
    assert!(original.text_bounds[0] > 0. && original.text_bounds[1] > 0.);
    let cube = read(&preset("cube", ""), 100., 80., &mut { LIMIT }).unwrap();
    assert!(cube.paths.iter().any(|p| p.fill == Fill::DarkenLess));
    assert!(cube.paths.iter().any(|p| p.fill == Fill::LightenLess));
    assert!(cube.paths.iter().any(|p| !p.stroke));
}

#[test]
fn custom_paths_keep_guides_scales_curves_contours_and_text_rect() {
    let source = custom(
        r#"<a:avLst><a:gd name="adj" fmla="val 12700"/></a:avLst>
        <a:gdLst><a:gd name="twice" fmla="*/ adj 2 1"/></a:gdLst><a:rect l="adj" t="adj" r="twice" b="twice"/>
        <a:pathLst><a:path w="100" h="50" fill="darken" stroke="0"><a:moveTo><a:pt x="0" y="0"/></a:moveTo>
        <a:lnTo><a:pt x="100" y="50"/></a:lnTo><a:close/><a:moveTo><a:pt x="10" y="10"/></a:moveTo>
        <a:quadBezTo><a:pt x="25" y="10"/><a:pt x="40" y="10"/></a:quadBezTo>
        <a:cubicBezTo><a:pt x="50" y="10"/><a:pt x="60" y="20"/><a:pt x="70" y="30"/></a:cubicBezTo></a:path>
        <a:path fill="none"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="twice" y="adj"/></a:lnTo></a:path></a:pathLst>"#,
    );
    let result = read(&source, 200., 100., &mut { LIMIT }).unwrap();
    assert_eq!(result.text_bounds, [1., 1., 2., 2.]);
    assert_eq!(result.paths[0].fill, Fill::Darken);
    assert!(!result.paths[0].stroke);
    assert_eq!(result.paths[0].path.rule, FillRule::EvenOdd);
    assert_eq!(
        result.paths[0].path.segments,
        vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([200., 100.]),
            PathSegment::Close,
            PathSegment::MoveTo([20., 20.]),
            PathSegment::CurveTo([40., 20., 60., 20., 80., 20.]),
            PathSegment::CurveTo([100., 20., 120., 40., 140., 60.])
        ]
    );
    assert_eq!(
        result.paths[1].path.segments[1],
        PathSegment::LineTo([2., 1.])
    );
}

#[test]
fn poi_arc_requires_current_point_and_handles_radial_angles() {
    // TestXSLFArcTo.test and testPointFails, plus asymmetric ellipse checks.
    let path = r#"<a:pathLst><a:path w="100" h="100">BODY<a:arcTo wR="1" hR="1" stAng="1" swAng="1"/></a:path></a:pathLst>"#;
    assert!(read(&custom(&path.replace("BODY", "")), 100., 100., &mut {
        LIMIT
    })
    .is_err());
    let source = path.replace(
        "BODY",
        r#"<a:moveTo><a:pt x="1" y="1"/></a:moveTo><a:lnTo><a:pt x="2" y="2"/></a:lnTo>"#,
    );
    assert!(read(&custom(&source), 100., 100., &mut { LIMIT }).is_ok());
    let mut path = Path::default();
    let mut pen = [100., 0.];
    arc(&mut path, &mut pen, 100., 50., 0., 90., &mut { LIMIT }).unwrap();
    assert!(pen[0].abs() < 1e-10 && (pen[1] - 50.).abs() < 1e-10);
    let mut pen = [0., 0.];
    let radial = (100f64 / 50.).atan();
    arc(&mut path, &mut pen, 100., 50., 45., 90., &mut { LIMIT }).unwrap();
    assert!((pen[0] + 200. * radial.cos()).abs() < 1e-10 && pen[1].abs() < 1e-10);
    for sweep in [360., -360.] {
        let mut path = Path::default();
        let mut pen = [100., 0.];
        arc(&mut path, &mut pen, 100., 50., 0., sweep, &mut { LIMIT }).unwrap();
        assert_eq!(path.segments.len(), 4);
        assert!((pen[0] - 100.).abs() < 1e-10 && pen[1].abs() < 1e-10);
    }
}

#[test]
fn invalid_and_exhausted_geometry_fails_without_allocating_unbounded_paths() {
    for body in [
        "",
        "<a:pathLst/>",
        "<a:pathLst><a:path/></a:pathLst>",
        r#"<a:pathLst><a:path w="0" h="100"><a:moveTo><a:pt x="0" y="0"/></a:moveTo></a:path></a:pathLst>"#,
        r#"<a:pathLst><a:path><a:moveTo><a:pt x="NaN" y="0"/></a:moveTo></a:path></a:pathLst>"#,
        r#"<a:pathLst><a:path><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:arcTo wR="-1" hR="1" stAng="0" swAng="1"/></a:path></a:pathLst>"#,
        r#"<a:pathLst><a:path><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:arcTo wR="1" hR="1" stAng="0" swAng="21600001"/></a:path></a:pathLst>"#,
    ] {
        assert!(
            read(&custom(body), 100., 100., &mut { LIMIT }).is_err(),
            "{body}"
        );
    }
    let source = preset("ellipse", "");
    let mut short = 511;
    assert!(read(&source, 100., 100., &mut short).is_err());
    assert_eq!(short, 0);
    assert!(read(&source, 100., 100., &mut 0)
        .unwrap_err()
        .contains("limit"));
    assert!(read(&preset("not-a-shape", ""), 100., 100., &mut { LIMIT }).is_err());
    for dimension in [f64::NAN, f64::INFINITY, -1., 1e15] {
        assert!(read(&source, dimension, 100., &mut { LIMIT }).is_err());
    }
}

#[test]
fn zero_axis_connectors_keep_emu_coordinates_and_explicit_path_scaling() {
    for name in [
        "line",
        "straightConnector1",
        "bentConnector2",
        "bentConnector3",
        "bentConnector4",
        "bentConnector5",
        "curvedConnector2",
        "curvedConnector3",
        "curvedConnector4",
        "curvedConnector5",
    ] {
        for [w, h] in [[100., 0.], [0., 100.], [0., 0.]] {
            let geometry = read(&preset(name, ""), w, h, &mut { LIMIT })
                .unwrap_or_else(|error| panic!("{name} {w}x{h}: {error}"));
            let path = &geometry.paths[0].path;
            assert_eq!(path.segments[0], PathSegment::MoveTo([0., 0.]));
            let end = match path.segments.last().unwrap() {
                PathSegment::LineTo(p) => *p,
                PathSegment::CurveTo(p) => [p[4], p[5]],
                other => panic!("{other:?}"),
            };
            assert_eq!(end, [w, h], "{name}");
        }
    }
    let source = custom(
        r#"<a:pathLst><a:path><a:moveTo><a:pt x="12700" y="25400"/></a:moveTo><a:lnTo><a:pt x="25400" y="12700"/></a:lnTo></a:path><a:path w="100" h="50"><a:moveTo><a:pt x="0" y="0"/></a:moveTo><a:lnTo><a:pt x="100" y="50"/></a:lnTo></a:path></a:pathLst>"#,
    );
    let geometry = read(&source, 100., 0., &mut { LIMIT }).unwrap();
    assert_eq!(
        geometry.paths[0].path.segments[0],
        PathSegment::MoveTo([1., 2.])
    );
    assert_eq!(
        geometry.paths[0].path.segments[1],
        PathSegment::LineTo([2., 1.])
    );
    assert_eq!(
        geometry.paths[1].path.segments[1],
        PathSegment::LineTo([100., 0.])
    );
}

#[test]
fn line_end_paths_follow_endpoint_tangents_and_keep_independent_paint() {
    let line = read(&preset("bentConnector3", ""), 100., 50., &mut { LIMIT }).unwrap();
    let open = element(&format!(
        r#"<a:headEnd xmlns:a="{MAIN}" type="arrow" len="sm" w="lg"/>"#
    ));
    let triangle = element(&format!(r#"<a:tailEnd xmlns:a="{MAIN}" type="triangle"/>"#));
    let ends = line_ends(
        &line.paths[0].path,
        2.,
        [Some(&open), Some(&triangle)],
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(ends.len(), 2);
    assert_eq!(ends[0].fill, Fill::None);
    assert!(ends[0].stroke);
    assert_eq!(
        ends[0].path.segments,
        vec![
            PathSegment::MoveTo([4., -5.]),
            PathSegment::LineTo([0., 0.]),
            PathSegment::LineTo([4., 5.])
        ]
    );
    assert_eq!(ends[1].fill, Fill::Normal);
    assert!(!ends[1].stroke);
    assert_eq!(
        ends[1].path.segments,
        vec![
            PathSegment::MoveTo([94., 53.]),
            PathSegment::LineTo([100., 50.]),
            PathSegment::LineTo([94., 47.]),
            PathSegment::Close
        ]
    );
    // The existing presentation engine keeps thin Office markers visible at 2pt.
    let hairline = line_ends(&line.paths[0].path, 0.75, [Some(&open), None], &mut {
        LIMIT
    })
    .unwrap();
    assert_eq!(hairline[0].path, ends[0].path);
}

#[test]
fn curved_and_repeated_endpoint_controls_have_correct_marker_tangents() {
    let arrow = element(&format!(r#"<a:headEnd xmlns:a="{MAIN}" type="triangle"/>"#));
    let mut path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([0., 0.]),
            PathSegment::CurveTo([0., 0., 0., 100., 100., 100.]),
            PathSegment::LineTo([100., 100.]),
        ],
        ..Path::default()
    };
    let ends = line_ends(&path, 2., [Some(&arrow), Some(&arrow)], &mut { LIMIT }).unwrap();
    assert_eq!(ends[0].path.segments[0], PathSegment::MoveTo([3., 6.]));
    assert_eq!(ends[1].path.segments[0], PathSegment::MoveTo([94., 103.]));
    path.segments = vec![PathSegment::MoveTo([0., 0.]), PathSegment::CurveTo([0.; 6])];
    assert!(line_ends(&path, 2., [Some(&arrow); 2], &mut { LIMIT })
        .unwrap()
        .is_empty());
}

#[test]
fn line_end_types_sizes_and_work_are_bounded() {
    let line = read(&preset("line", ""), 100., 0., &mut { LIMIT }).unwrap();
    for kind in ["none", "arrow", "triangle", "stealth", "diamond", "oval"] {
        let end = element(&format!(r#"<a:tailEnd xmlns:a="{MAIN}" type="{kind}"/>"#));
        let markers =
            line_ends(&line.paths[0].path, 2., [None, Some(&end)], &mut { LIMIT }).unwrap();
        assert_eq!(markers.len(), usize::from(kind != "none"));
        if kind == "oval" {
            assert_eq!(
                markers[0]
                    .path
                    .segments
                    .iter()
                    .filter(|s| matches!(s, PathSegment::CurveTo(_)))
                    .count(),
                4
            );
        }
        if kind == "diamond" {
            assert_eq!(markers[0].path.segments[0], PathSegment::MoveTo([103., 0.]));
        }
        if kind == "stealth" {
            assert_eq!(markers[0].path.segments[3], PathSegment::LineTo([96.4, 0.]));
        }
    }
    for attrs in [
        r#"type="unknown""#,
        r#"type="arrow" len="huge""#,
        r#"type="triangle" w="negative""#,
    ] {
        let end = element(&format!(r#"<a:tailEnd xmlns:a="{MAIN}" {attrs}/>"#));
        assert!(line_ends(&line.paths[0].path, 2., [None, Some(&end)], &mut { LIMIT }).is_err());
        assert!(
            line_ends(&line.paths[0].path, 0., [None, Some(&end)], &mut { LIMIT })
                .unwrap()
                .is_empty()
        );
    }
    let end = element(&format!(r#"<a:tailEnd xmlns:a="{MAIN}" type="triangle"/>"#));
    assert!(line_ends(&line.paths[0].path, 2., [Some(&end); 2], &mut 1).is_err());
    assert!(
        line_ends(&line.paths[0].path, f64::INFINITY, [Some(&end); 2], &mut {
            LIMIT
        })
        .is_err()
    );
}

#[test]
fn compound_bands_keep_transparent_gaps_and_direction() {
    use document_ast_rust::vector::Stroke;
    let path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([100., 0.]),
        ],
        ..Default::default()
    };
    let stroke = Stroke {
        width: 12.,
        ..Default::default()
    };
    // DrawingML: equal double lines; thick/thin double lines in opposite
    // orders; and a thin/thick/thin triple (POI StrokeStyle.LineCompound).
    for (kind, samples) in [
        ("dbl", [true, true, false, false, true, true]),
        ("thickThin", [true, true, true, false, false, true]),
        ("thinThick", [true, false, false, true, true, true]),
        ("tri", [true, false, true, true, false, true]),
    ] {
        let result = compound_line(&path, &stroke, kind, &mut { LIMIT })
            .unwrap()
            .unwrap();
        for (y, expected) in [-5., -2.5, -1., 1., 2.5, 5.].into_iter().zip(samples) {
            // Avoid testing exactly on the asymmetric band boundaries.
            assert_eq!(
                compound_ink(&result, [50., y + 0.1]),
                expected,
                "{kind} y={y}"
            );
        }
        assert!(!compound_ink(&result, [50., -6.1]));
        assert!(!compound_ink(&result, [50., 6.1]));
    }
    assert!(
        compound_line(&path, &stroke, "sng", &mut { LIMIT })
            .unwrap()
            .is_none()
    );
    assert!(compound_line(&path, &stroke, "invalid", &mut { LIMIT }).is_err());
}

fn compound_ink(path: &Path, point: [f64; 2]) -> bool {
    let mut winding = 0i32;
    let mut pen = [0.; 2];
    let mut start = pen;
    for segment in &path.segments {
        let next = match segment {
            PathSegment::MoveTo(p) => {
                pen = *p;
                start = *p;
                continue;
            }
            PathSegment::LineTo(p) => *p,
            PathSegment::Close => start,
            _ => panic!("Compound contours are flattened with bounded accuracy"),
        };
        if (pen[1] <= point[1] && next[1] > point[1]) || (next[1] <= point[1] && pen[1] > point[1])
        {
            let x = pen[0] + (next[0] - pen[0]) * (point[1] - pen[1]) / (next[1] - pen[1]);
            if x > point[0] {
                winding += if next[1] > pen[1] { 1 } else { -1 };
            }
        }
        pen = next;
    }
    winding != 0
}

#[test]
fn compound_caps_and_closed_seams_do_not_bridge_gaps() {
    use document_ast_rust::vector::{LineCap, LineJoin, Stroke};
    let path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([100., 0.]),
        ],
        ..Default::default()
    };
    for cap in [LineCap::Butt, LineCap::Round, LineCap::Square] {
        let stroke = Stroke {
            width: 12.,
            line_cap: cap,
            ..Default::default()
        };
        let result = compound_line(&path, &stroke, "dbl", &mut { LIMIT })
            .unwrap()
            .unwrap();
        assert_eq!(compound_ink(&result, [-1., -4.]), cap != LineCap::Butt);
        assert_eq!(compound_ink(&result, [-1.8, -5.8]), cap == LineCap::Square);
        for x in [-1., 0.1, 99.9, 101.] {
            assert!(!compound_ink(&result, [x, 0.]));
        }
    }
    let rectangle = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([100., 0.]),
            PathSegment::LineTo([100., 100.]),
            PathSegment::LineTo([0., 100.]),
            PathSegment::Close,
        ],
        ..Default::default()
    };
    for join in [LineJoin::Miter, LineJoin::Round, LineJoin::Bevel] {
        let stroke = Stroke {
            width: 12.,
            line_join: join,
            ..Default::default()
        };
        let result = compound_line(&rectangle, &stroke, "dbl", &mut { LIMIT })
            .unwrap()
            .unwrap();
        for p in [[50., 0.], [100., 50.], [50., 100.], [0., 50.], [50., 50.]] {
            assert!(!compound_ink(&result, p), "{join:?} {p:?}");
        }
        for p in [[50., -4.], [96., 50.], [50., 104.], [4., 50.]] {
            assert!(compound_ink(&result, p));
        }
        assert_eq!(compound_ink(&result, [-5., -5.]), join == LineJoin::Miter);
    }
}

#[test]
fn compound_dashes_reuse_centerline_lengths_and_are_bounded() {
    use document_ast_rust::vector::{LineCap, Stroke};
    let path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([100., 0.]),
        ],
        ..Default::default()
    };
    let stroke = Stroke {
        width: 12.,
        dash: vec![10., 10.],
        ..Default::default()
    };
    let result = compound_line(&path, &stroke, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    for x in [5., 25., 45., 65., 85.] {
        for y in [-4., 4.] {
            assert!(compound_ink(&result, [x, y]));
            assert!(!compound_ink(&result, [x + 10., y]));
        }
    }
    let dots = Stroke {
        dash: vec![0., 10.],
        line_cap: LineCap::Round,
        ..stroke.clone()
    };
    let result = compound_line(&path, &dots, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    for y in [-4., 4.] {
        assert!(compound_ink(&result, [10., y]));
        assert!(!compound_ink(&result, [5., y]));
    }
    assert!(compound_line(&path, &stroke, "dbl", &mut 8).is_err());
    let tiny = Stroke {
        dash: vec![1e-100, 1e-100],
        ..stroke
    };
    assert!(compound_line(&path, &tiny, "dbl", &mut { LIMIT }).is_err());
}

#[test]
fn compound_dash_crossing_a_closed_seam_keeps_the_join() {
    use document_ast_rust::vector::{LineCap, Stroke};
    let path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([100., 0.]),
            PathSegment::LineTo([100., 100.]),
            PathSegment::LineTo([0., 100.]),
            PathSegment::Close,
        ],
        ..Default::default()
    };
    let stroke = Stroke {
        width: 12.,
        dash: vec![150., 100.],
        dash_offset: 125.,
        line_cap: LineCap::Round,
        ..Default::default()
    };
    let result = compound_line(&path, &stroke, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    assert!(
        compound_ink(&result, [-5., -5.]),
        "A dash crossing the start point must have a miter there"
    );
    assert!(!compound_ink(&result, [-1., -1.]));
    assert!(!compound_ink(&result, [50., -4.]));
    let line = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([1000000., 0.]),
        ],
        ..Default::default()
    };
    let square = Stroke {
        width: 12.,
        line_cap: LineCap::Square,
        ..Default::default()
    };
    assert!(compound_line(&line, &square, "dbl", &mut { LIMIT }).is_err());
}

#[test]
fn compound_curves_keep_bands_at_their_endpoints_and_reject_invalid_paths() {
    use document_ast_rust::vector::Stroke;
    let curve = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::CurveTo([0., 100., 100., 100., 100., 0.]),
        ],
        ..Default::default()
    };
    let original = curve.clone();
    let stroke = Stroke {
        width: 12.,
        ..Default::default()
    };
    let result = compound_line(&curve, &stroke, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    assert_eq!(curve, original);
    assert!(!compound_ink(&result, [50., 75.]));
    assert!(compound_ink(&result, [50., 71.]));
    assert!(compound_ink(&result, [50., 79.]));
    assert!(!compound_ink(&result, [50., 81.1]));
    for i in 1..100 {
        let t = i as f64 / 100.;
        let p = [300. * t * t - 200. * t * t * t, 300. * t * (1. - t)];
        let tangent = [600. * t * (1. - t), 300. * (1. - 2. * t)];
        let length = tangent[0].hypot(tangent[1]);
        assert!(
            !compound_ink(&result, p),
            "The curve's gap must stay open at t={t}"
        );
        for offset in [-4., 4.] {
            assert!(
                compound_ink(
                    &result,
                    [
                        p[0] - tangent[1] / length * offset,
                        p[1] + tangent[0] / length * offset
                    ]
                ),
                "Missing curve band at t={t} offset={offset}"
            );
        }
    }
    for p in [
        Path {
            segments: vec![PathSegment::LineTo([1., 2.])],
            ..Default::default()
        },
        Path {
            segments: vec![PathSegment::MoveTo([f64::NAN, 0.])],
            ..Default::default()
        },
    ] {
        assert!(compound_line(&p, &stroke, "dbl", &mut { LIMIT }).is_err());
    }
}

#[test]
fn compound_degenerate_subpaths_and_short_reversals_stay_bounded() {
    use document_ast_rust::vector::{LineCap, LineJoin, Stroke};
    let stroke = Stroke {
        width: 12.,
        line_cap: LineCap::Round,
        line_join: LineJoin::Miter,
        ..Default::default()
    };
    let path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::MoveTo([100., 100.]),
        ],
        ..Default::default()
    };
    assert!(
        compound_line(&path, &stroke, "dbl", &mut { LIMIT })
            .unwrap()
            .unwrap()
            .segments
            .is_empty(),
        "Moves alone must not paint dots"
    );
    let path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([1., 0.]),
            PathSegment::LineTo([0.01, 0.001]),
        ],
        ..Default::default()
    };
    let result = compound_line(&path, &stroke, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    for segment in result.segments {
        match segment {
            PathSegment::MoveTo(p) | PathSegment::LineTo(p) => assert!(
                p.into_iter().all(|n| n.abs() <= 25.),
                "A short reversal must not create a huge inner miter: {p:?}"
            ),
            _ => {}
        }
    }
    let cusp = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::CurveTo([100., 0., -100., 0., 0., 0.]),
        ],
        ..Default::default()
    };
    assert!(
        compound_line(&cusp, &stroke, "dbl", &mut { LIMIT }).is_ok(),
        "A collinear cubic may reverse direction at its extrema"
    );
}

#[test]
fn compound_ellipse_seam_keeps_the_centerline_gap_open() {
    use document_ast_rust::vector::{LineJoin, Stroke};
    let ellipse = read(&preset("ellipse", ""), 157.5, 36., &mut { LIMIT }).unwrap();
    let stroke = Stroke {
        width: 13.5,
        line_join: LineJoin::Round,
        ..Default::default()
    };
    let mut path = ellipse.paths[0].path.clone();
    if let PathSegment::CurveTo(p) = path
        .segments
        .iter_mut()
        .rev()
        .find(|p| matches!(p, PathSegment::CurveTo(_)))
        .unwrap()
    {
        p[4] -= 1e-12;
    }
    let result = compound_line(&path, &stroke, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    for i in -50..=50 {
        let theta = i as f64 * 0.01;
        let p = [78.75 * (1. - theta.cos()), 18. + 18. * theta.sin()];
        assert!(
            !compound_ink(&result, p),
            "A closed ellipse has no cap or join across its transparent gap: {p:?}"
        );
    }
}

#[test]
fn compound_smooth_cubic_join_keeps_bands_and_gaps_continuous() {
    use document_ast_rust::vector::{LineJoin, Stroke};
    let curve = read(&preset("curvedConnector3", ""), 157.5, 36., &mut { LIMIT }).unwrap();
    let stroke = Stroke {
        width: 13.5,
        line_join: LineJoin::Round,
        ..Default::default()
    };
    let result = compound_line(&curve.paths[0].path, &stroke, "tri", &mut { LIMIT })
        .unwrap()
        .unwrap();
    for p in [
        [82.21875, 17.90625],
        [82.40625, 17.90625],
        [82.59375, 17.90625],
    ] {
        assert!(
            !compound_ink(&result, p),
            "Cubic join paints across its gap: {p:?}"
        );
    }
    for y in [17.99, 18., 18.01] {
        for x in [73.125, 77.75, 78.75, 79.75, 84.375] {
            assert!(
                compound_ink(&result, [x, y]),
                "A smooth cubic join must keep each band continuous: {x}, {y}"
            );
        }
    }
}

#[test]
fn compound_geometry_survives_small_group_coordinate_spaces() {
    use document_ast_rust::vector::{LineCap, LineJoin, Stroke};
    let scale = 1e-6;
    let stroke = Stroke {
        width: 12. * scale,
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        ..Default::default()
    };
    let line = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([100. * scale, 0.]),
        ],
        ..Default::default()
    };
    let result = compound_line(&line, &stroke, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    assert!(
        compound_ink(&result, [-scale, -4. * scale]),
        "Scaling a group must not turn round caps into flat caps"
    );
    let curve = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::CurveTo([
                0.,
                100. * scale,
                100. * scale,
                100. * scale,
                100. * scale,
                0.,
            ]),
        ],
        ..Default::default()
    };
    let result = compound_line(&curve, &stroke, "dbl", &mut { LIMIT })
        .unwrap()
        .unwrap();
    assert!(!compound_ink(&result, [50. * scale, 75. * scale]));
    for y in [71., 79.] {
        assert!(compound_ink(&result, [50. * scale, y * scale]));
    }
}

#[test]
fn solid_stroke_contours_preserve_caps_joins_width_and_work_limits() {
    use document_ast_rust::vector::{LineCap, Stroke};
    let path = Path {
        segments: vec![
            PathSegment::MoveTo([0., 0.]),
            PathSegment::LineTo([10., 0.]),
            PathSegment::LineTo([10., 10.]),
        ],
        ..Default::default()
    };
    let before = path.clone();
    let mut stroke = Stroke {
        width: 2.,
        ..Default::default()
    };
    let outline = stroke_outline(&path, &stroke, &mut { LIMIT }).unwrap();
    for p in [[0.1, 0.9], [10.9, -0.9], [9.1, 9.9]] {
        assert!(compound_ink(&outline, p), "{p:?}");
    }
    for p in [[-0.1, 0.], [5., 1.1], [10., 10.1]] {
        assert!(!compound_ink(&outline, p), "{p:?}");
    }
    stroke.line_cap = LineCap::Square;
    let outline = stroke_outline(&path, &stroke, &mut { LIMIT }).unwrap();
    assert!(compound_ink(&outline, [-0.9, 0.]));
    assert!(compound_ink(&outline, [10., 10.9]));
    assert_eq!(path, before);
    assert!(stroke_outline(&path, &stroke, &mut 16).is_err());
    stroke.width = -1.;
    assert!(stroke_outline(&path, &stroke, &mut { LIMIT }).is_err());
}
