use terminal_png_rust::{font::Font, raster::rasterize_glyph};

const REGULAR: &[u8] = include_bytes!("../assets/jetbrains-mono-400-normal.ttf");

#[test]
fn glyph_bitmap_preserves_baseline_holes_and_antialiasing() {
    let font = Font::new(REGULAR).unwrap();
    let bitmap = rasterize_glyph(&font, font.glyph_index('O' as u32), 32.).unwrap();
    assert!(bitmap.top < 0);
    assert!(bitmap.left >= 0);
    let image = bitmap.image;
    let alpha = |x: u32, y: u32| image.rgba[((y * image.width + x) * 4 + 3) as usize];
    assert_eq!(alpha(image.width / 2, image.height / 2), 0);
    assert!(image.rgba.as_chunks::<4>().0.iter().any(|p| p[3] == 255));
    assert!(
        image
            .rgba
            .as_chunks::<4>()
            .0
            .iter()
            .any(|p| p[3] > 0 && p[3] < 255)
    );
    let descender = rasterize_glyph(&font, font.glyph_index('g' as u32), 32.).unwrap();
    assert!(descender.top + descender.image.height as i32 > 0);
}

#[test]
fn glyph_bitmap_handles_spaces_and_scales_outlines() {
    let font = Font::new(REGULAR).unwrap();
    let space = rasterize_glyph(&font, font.glyph_index(' ' as u32), 32.).unwrap();
    assert!(space.image.rgba.is_empty());
    let glyph = font.glyph_index('é' as u32);
    let small = rasterize_glyph(&font, glyph, 16.).unwrap();
    let large = rasterize_glyph(&font, glyph, 32.).unwrap();
    assert!(large.image.height >= small.image.height * 2 - 1);
    assert!(large.image.width >= small.image.width * 2 - 1);
    assert!(rasterize_glyph(&font, glyph, f64::NAN).is_err());
}
