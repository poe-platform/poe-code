//! Terminal raster defaults over the shared SVG renderer.
use crate::font::Font;
use std::sync::OnceLock;
pub use svg_renderer_rust::raster::{GlyphBitmap, Image, rasterize_glyph};

pub fn render(svg: &str) -> Result<Image, &'static str> {
    static FONTS: OnceLock<Result<[Font<'static>; 5], &'static str>> = OnceLock::new();
    let fonts = FONTS
        .get_or_init(|| {
            Ok([
                Font::new(include_bytes!("../assets/jetbrains-mono-400-normal.ttf"))?,
                Font::new(include_bytes!("../assets/jetbrains-mono-700-normal.ttf"))?,
                Font::new(include_bytes!("../assets/jetbrains-mono-400-italic.ttf"))?,
                Font::new(include_bytes!("../assets/jetbrains-mono-700-italic.ttf"))?,
                Font::new(include_bytes!("../assets/terminal-glyph-fallback.ttf"))?,
            ])
        })
        .as_ref()
        .map_err(|error| *error)?;
    svg_renderer_rust::raster::render(
        svg,
        svg_renderer_rust::raster::Options {
            scale: 4.0,
            fonts,
            ..Default::default()
        },
    )
}
