use svg_renderer_rust::path_bounds;

#[test]
fn path_bounds_reuse_the_bounded_curve_parser_without_rasterization() {
    assert_eq!(
        path_bounds("M2 3H12V8H2Z", &mut 10_000).unwrap(),
        [2., 3., 12., 8.]
    );
    let curve = path_bounds("M0 0C0 10 10 10 10 0", &mut 10_000).unwrap();
    assert!(curve[0] <= 0. && curve[2] >= 10. && curve[3] >= 7.5 && curve[3] < 7.53);
    let arc = path_bounds("M0 0A10 10 0 0 1 20 0", &mut 10_000).unwrap();
    assert!(arc[1] <= -10. && arc[1] > -10.03);
    assert!(path_bounds("M0 0L1 1", &mut 1).is_err());
    assert!(path_bounds("M0 0A1 1 0 2 1 3 4", &mut 10_000).is_err());
}
