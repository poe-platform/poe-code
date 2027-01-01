use svg_renderer_rust::{pdf, raster::Options};

#[test]
fn vector_pdf_preserves_paths_gradients_clips_and_opacity_groups() {
    let svg = "<svg width='100' height='80'><defs><linearGradient id='g'><stop offset='0' stop-color='red'/><stop offset='1' stop-color='blue'/></linearGradient><clipPath id='c'><rect width='60' height='60'/></clipPath></defs><g transform='translate(10,5)' opacity='0.5' clip-path='url(#c)'><path d='M0 0H80V70H0Z' fill='url(#g)'/><circle cx='30' cy='30' r='10' fill='green'/></g></svg>";
    let bytes = pdf::render(svg, Options::default(), 1_000_000).unwrap();
    let text = String::from_utf8_lossy(&bytes);
    assert!(text.starts_with("%PDF-1.4"));
    assert!(text.contains("/MediaBox [0 0 100 80]"));
    assert!(!text.contains("/Subtype /Image"));
    assert!(text.contains("/ShadingType 2"));
    assert!(text.contains("/S /Transparency"));
    assert!(text.contains("/ca 0.5"));
    assert!(pdf::render(svg, Options::default(), bytes.len() - 1).is_err());
}

#[test]
fn vector_pdf_contains_true_type_outline_paths() {
    use svg_renderer_rust::font::Font;
    let fonts = [Font::new(include_bytes!("fixtures/fonttools/TestTTF-Regular.ttf")).unwrap()];
    let bytes = pdf::render(
        "<svg width='80' height='40'><text x='10' y='25'>AB</text></svg>",
        Options {
            fonts: &fonts,
            ..Options::default()
        },
        100_000,
    )
    .unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("/Subtype /Image"));
    assert!(bytes.len() > 500);
}

#[test]
fn vector_page_retains_fractional_viewport_dimensions() {
    let bytes = pdf::render(
        "<svg width='10.25' height='20.75'><rect width='10.25' height='20.75'/></svg>",
        Options::default(),
        100_000,
    )
    .unwrap();
    assert!(String::from_utf8_lossy(&bytes).contains("/MediaBox [0 0 10.25 20.75]"));
}
