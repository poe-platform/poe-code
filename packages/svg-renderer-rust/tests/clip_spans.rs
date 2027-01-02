use svg_renderer_rust::raster::{Options, render_budgeted};

#[test]
fn fragmented_clip_intersections_fit_a_linear_scan_budget() {
    // Each strip covers half its cell. Reapplying the same clip must leave
    // half-pixel coverage, without comparing every strip to every other strip.
    let mut path = String::new();
    for index in 0..512 {
        let x = index as f64 / 512.;
        let width = 0.5 / 512.;
        path.push_str(&format!("M{x} 0h{width}v1h-{width}z"));
    }
    for rule in ["nonzero", "evenodd"] {
        let source = format!("<svg width='1' height='1'><defs><clipPath id='c'><path d='{path}' clip-rule='{rule}'/></clipPath></defs><g clip-path='url(#c)'><path d='{path}' fill-rule='{rule}' clip-path='url(#c)'/></g></svg>");
        let mut remaining = 1_000_000;
        let image = render_budgeted(&source, Options::default(), &mut remaining).unwrap();
        assert_eq!(image.rgba, [0, 0, 0, 128]);
        assert!(remaining < 1_000_000);
        assert!(render_budgeted(&source, Options::default(), &mut 100).is_err());
    }
}
