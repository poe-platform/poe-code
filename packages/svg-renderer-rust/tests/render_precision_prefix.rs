use svg_renderer_rust::{
    pdf,
    raster::{Options, render},
};

#[test]
fn malformed_literal_numbers_preserve_recorded_browser_path_prefixes() {
    let zero = "0".repeat(48) + ".5";
    let inputs = [
        ("empty-zero-overflow", format!("M{zero} 18L60 18"), ""),
        ("empty-trailing-dot", "M1. 18L60 18".into(), ""),
        (
            "prefix-zero-overflow",
            format!("M10 10L30 10L{zero} 20L60 20"),
            "M10 10L30 10",
        ),
        (
            "prefix-trailing-dot",
            "M10 10L30 10L1. 20L60 20".into(),
            "M10 10L30 10",
        ),
        (
            "prefix-exponent-sign",
            "M10 10L30 10L1e+ 20L60 20".into(),
            "M10 10L30 10",
        ),
        (
            "prefix-second-coordinate",
            "M10 10L30 10L40 1e+L60 20".into(),
            "M10 10L30 10",
        ),
        (
            "prefix-implicit",
            "M10 10 30 10 1e+ 20 60 20".into(),
            "M10 10L30 10",
        ),
        ("move-prefix", "M10 10L1e+ 20".into(), "M10 10"),
    ];
    let mut failures = Vec::new();
    for (name, source, control) in inputs {
        let svg = |d: &str| {
            format!(
                "<svg width=\"80\" height=\"60\"><path d=\"{d}\" fill=\"none\" stroke=\"#d92f87\"/></svg>"
            )
        };
        match (
            render(&svg(&source), Options::default()),
            render(&svg(control), Options::default()),
        ) {
            (Ok(a), Ok(b)) if a.rgba == b.rgba => {}
            (a, b) => failures.push(format!(
                "{name} PNG/raster source {:?}, control {:?}",
                a.err(),
                b.err()
            )),
        }
        match (
            pdf::render(&svg(&source), Options::default(), 1_000_000),
            pdf::render(&svg(control), Options::default(), 1_000_000),
        ) {
            (Ok(a), Ok(b)) if a == b => {}
            (a, b) => failures.push(format!(
                "{name} vector PDF source {:?}, control {:?}",
                a.err(),
                b.err()
            )),
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn numeric_range_and_work_limits_remain_hard_errors() {
    for d in ["M10 10L30 10L1e39 20L60 20", "M10 10L1000000000000 20"] {
        let svg = format!("<svg width=\"80\" height=\"60\"><path d=\"{d}\" stroke=\"red\"/></svg>");
        assert!(render(&svg, Options::default()).is_err());
        assert!(pdf::render(&svg, Options::default(), 1_000_000).is_err());
    }
    let svg =
        "<svg width=\"80\" height=\"60\"><path d=\"M10 10L30 10L1e+ 20\" stroke=\"red\"/></svg>";
    assert!(
        render(
            svg,
            Options {
                max_operations: 1,
                ..Options::default()
            }
        )
        .is_err()
    );
}
