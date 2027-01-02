// Test-only access to the existing private render decoder. No copied parser.
// After the owner refactor, keep these checks on the decoder selected by raster shape().
#[allow(dead_code)]
#[path = "../src/path.rs"]
mod path;

use svg_renderer_rust::{PathSegment, path_bounds, path_bounds_transformed, visit_path};

#[test]
fn render_decoder_matches_recorded_browser_endpoints() {
    let mut failures = Vec::new();
    let mut excluded = 0;
    for (name, source, expected, start, offscreen) in
        include!("fixtures/render_precision_endpoints.rs")
    {
        // These two original controls remain outside hairline admission. Their
        // raw parsed coordinates are still directly observed and checked here.
        excluded += usize::from(offscreen);
        let actual = path::parse(source, 0.02, &mut 1_000_000, true).map(|paths| {
            if start {
                paths.first().and_then(|p| p.points.first()).copied()
            } else {
                paths
                    .last()
                    .and_then(|p| {
                        if p.closed {
                            p.points.first()
                        } else {
                            p.points.last()
                        }
                    })
                    .copied()
            }
        });
        let matches = match (expected, &actual) {
            (None, Err(_)) | (None, Ok(None)) => true,
            (Some(want), Ok(Some(got))) => want == *got,
            _ => false,
        };
        if !matches {
            failures.push(format!("{name}: expected {expected:?}, actual {actual:?}"));
        }
    }
    assert_eq!(excluded, 2);
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn relative_and_reflected_paths_match_browser_proven_absolute_controls() {
    let mut failures = Vec::new();
    for (name, source, control, _, _) in include!("fixtures/render_precision_relations.rs") {
        let actual = path::parse(source, 0.02, &mut 1_000_000, true).unwrap();
        let expected = path::parse(control, 0.02, &mut 1_000_000, true).unwrap();
        if actual.len() != expected.len()
            || actual.iter().zip(&expected).any(|(a, b)| {
                a.points != b.points || a.closed != b.closed || a.tangents != b.tangents
            })
        {
            failures.push(name);
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn browser_proven_relative_relations_reach_the_actual_raster_owner() {
    use svg_renderer_rust::raster::{Options, render};
    let mut failures = Vec::new();
    for (name, source, control, viewbox, aspect) in
        include!("fixtures/render_precision_relations.rs")
    {
        let svg = |d| {
            format!(
                "<svg width=\"80\" height=\"60\" viewBox=\"{viewbox}\" preserveAspectRatio=\"{aspect}\"><path d=\"{d}\" fill=\"none\" stroke=\"#d92f87\" stroke-width=\"1\" vector-effect=\"non-scaling-stroke\"/></svg>"
            )
        };
        let actual = render(&svg(source), Options::default());
        let expected = render(&svg(control), Options::default());
        match (actual, expected) {
            (Ok(actual), Ok(expected)) => {
                let differences = actual
                    .rgba
                    .iter()
                    .zip(&expected.rgba)
                    .filter(|(a, b)| a != b)
                    .count();
                eprintln!("RASTER_RELATION {name}: rgba bytes differ {differences}");
                if differences != 0 {
                    failures.push(name);
                }
            }
            (actual, expected) => {
                // Retain existing render rejection boundaries without using
                // them as precision evidence or broadening render admission.
                let actual = actual.err();
                let expected = expected.err();
                eprintln!("RASTER_BOUNDARY {name}: source {actual:?}, control {expected:?}");
                assert!(["cubic-reflection", "quadratic-reflection"].contains(&name));
                assert_eq!(actual, Some("shape exceeds raster complexity budget"));
                assert_eq!(expected, actual);
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn public_f64_visitor_keeps_original_values_including_negative_zero() {
    for (name, source, token) in include!("fixtures/render_precision_f64.rs") {
        let expected = token.parse::<f64>().unwrap();
        let mut first = None;
        visit_path(source, &mut 100_000, |segment, _| {
            if let PathSegment::Move((x, _)) = segment {
                first = Some(x);
            }
            Ok(())
        })
        .unwrap();
        assert_eq!(first.unwrap().to_bits(), expected.to_bits(), "{name}");
    }
}

#[test]
fn both_public_bounds_apis_keep_f64_precision() {
    let source = "M.53125 10L.78125 20";
    let expected = [0.53125, 10., 0.78125, 20.];
    assert_eq!(path_bounds(source, &mut 100_000).unwrap(), expected);
    assert_eq!(
        path_bounds_transformed(source, [1., 0., 0., 1., 0., 0.], &mut 100_000).unwrap(),
        expected
    );
    assert_eq!(
        path_bounds("M16777216 10l1 1l-16777176 10", &mut 100_000).unwrap(),
        [41., 10., 16777217., 21.]
    );
}

#[test]
fn public_callback_and_precharge_contract_stays_exact() {
    let source = "M.53125 10L.78125 20";
    let required = source.len() + 6;
    let mut exact = required;
    visit_path(source, &mut exact, |_, work| {
        *work = work.checked_sub(3).ok_or("callback budget")?;
        Ok(())
    })
    .unwrap();
    assert_eq!(exact, 0);
    assert_eq!(
        visit_path(source, &mut (required - 1), |_, work| {
            *work = work.checked_sub(3).ok_or("callback budget")?;
            Ok(())
        }),
        Err("callback budget")
    );
    assert!(
        visit_path(source, &mut (source.len() - 1), |_, _| panic!(
            "unpaid callback"
        ))
        .is_err()
    );
    let mut failure_budget = required;
    assert_eq!(
        visit_path(source, &mut failure_budget, |_, _| Err("caller failure")),
        Err("caller failure")
    );
}

#[test]
fn current_decoder_exact_and_one_short_work_boundaries_are_recorded() {
    for source in [
        "M.53125 10L.78125 20",
        "M0 0C1 2 3 4 9 10S20 30 40 50",
        "M1 2a3 4 25 0 1 5 6",
    ] {
        let mut left = 1_000_000;
        path::parse(source, 0.02, &mut left, true).unwrap();
        let required = 1_000_000 - left;
        assert!(path::parse(source, 0.02, &mut (required - 1), true).is_err());
        let mut exact = required;
        path::parse(source, 0.02, &mut exact, true).unwrap();
        assert_eq!(exact, 0);
    }
}

#[test]
fn literal_conversion_and_stopped_prefixes_are_precharged() {
    for source in ["M.53125 10L.78125 20", "M10 10L30 10L1e+ 20"] {
        let mut full = 1_000_000;
        path::parse(source, 0.02, &mut full, true).unwrap();
        let required = 1_000_000 - full;
        assert_eq!(required, source.len() * 2 + 2);
        assert!(path::parse(source, 0.02, &mut (required - 1), true).is_err());
        assert!(path::parse(source, 0.02, &mut (source.len() * 2 - 1), true).is_err());
        let mut exact = required;
        path::parse(source, 0.02, &mut exact, true).unwrap();
        assert_eq!(exact, 0);
    }
}
