use svg_renderer_rust::{pdf, raster::Options};

#[test]
fn literal_path_relations_preserve_vector_pdf_geometry() {
    let mut failures = Vec::new();
    for (name, source, control, viewbox, aspect) in
        include!("fixtures/render_precision_relations.rs")
    {
        let svg = |d| {
            format!(
                "<svg width=\"80\" height=\"60\" viewBox=\"{viewbox}\" preserveAspectRatio=\"{aspect}\"><path d=\"{d}\" fill=\"none\" stroke=\"#d92f87\" stroke-width=\"1\" vector-effect=\"non-scaling-stroke\"/></svg>"
            )
        };
        let actual = pdf::render(&svg(source), Options::default(), 1_000_000);
        let expected = pdf::render(&svg(control), Options::default(), 1_000_000);
        match (actual, expected) {
            (Ok(actual), Ok(expected)) => {
                assert!(!String::from_utf8_lossy(&actual).contains("/Subtype /Image"));
                if actual != expected {
                    failures.push(name);
                }
            }
            (actual, expected) => {
                assert!(["cubic-reflection", "quadratic-reflection"].contains(&name));
                assert_eq!(actual.err(), Some("shape exceeds raster complexity budget"));
                assert_eq!(
                    expected.err(),
                    Some("shape exceeds raster complexity budget")
                );
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
