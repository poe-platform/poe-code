use safe_bash_rust::document::svg_pages_to_pdf;

fn page(width: usize, height: usize) -> Result<String, String> {
    Ok(format!(
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{width}pt" height="{height}pt"><text x="10" y="20">Searchable</text></svg>"#
    ))
}
#[test]
fn batches_mixed_page_sizes_without_a_shell() {
    let pdf = svg_pages_to_pdf([page(612, 792), page(1008, 612)], 4 * 1024 * 1024).unwrap();
    let source = String::from_utf8_lossy(&pdf);
    assert!(source.starts_with("%PDF-"));
    assert!(source.contains("/MediaBox [ 0 0 612 792 ]"), "Missing expected page size");
    assert!(source.contains("/MediaBox [ 0 0 1008 612 ]"), "Missing expected page size");
    assert!(source.contains("/ToUnicode"));
}
#[test]
fn reports_page_failures_and_never_returns_partial_output() {
    let error = svg_pages_to_pdf(
        [page(612, 792), Err("Worksheet changed".into())],
        4 * 1024 * 1024,
    )
    .unwrap_err();
    assert!(error.contains("Worksheet changed"), "{error}");
    let error =
        svg_pages_to_pdf([page(612, 792), Ok("broken SVG".into())], 4 * 1024 * 1024).unwrap_err();
    assert!(error.contains("page 2"), "{error}");
    assert!(svg_pages_to_pdf([], 4 * 1024 * 1024).is_err());
    assert!(svg_pages_to_pdf([page(612, 792)], 20).is_err());
}
#[test]
fn stops_consuming_pages_after_an_error() {
    let pages = [Err("Stopped".into()), page(612, 792)];
    let mut count = 0;
    let error =
        svg_pages_to_pdf(pages.into_iter().inspect(|_| count += 1), 4 * 1024 * 1024).unwrap_err();
    assert!(error.contains("Stopped"));
    assert_eq!(count, 1);
}
