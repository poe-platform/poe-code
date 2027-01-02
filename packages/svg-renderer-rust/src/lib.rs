//! Portable SVG rasterization with caller-owned fonts and bounded image output.
pub mod blend;
pub mod font;
mod path;
pub use path::bounds_transformed as path_bounds_transformed;
pub use path::{Segment as PathSegment, visit as visit_path};
pub mod pdf;
pub mod png;
pub mod raster;
pub mod xml;
mod zlib;

pub mod color;

/// Conservative path bounds. Curves include a 0.02-unit flattening margin;
/// straight paths retain exact bounds. No image or font storage is allocated.
pub fn path_bounds(source: &str, remaining: &mut usize) -> Result<[f64; 4], &'static str> {
    let paths = path::parse(source, 0.01, remaining, false)?;
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for path in paths {
        for (x, y) in path.points {
            bounds[0] = bounds[0].min(x);
            bounds[1] = bounds[1].min(y);
            bounds[2] = bounds[2].max(x);
            bounds[3] = bounds[3].max(y);
        }
    }
    if !bounds[0].is_finite() {
        return Ok([0.; 4]);
    }
    if source.bytes().any(|b| {
        matches!(
            b,
            b'C' | b'c' | b'S' | b's' | b'Q' | b'q' | b'T' | b't' | b'A' | b'a'
        )
    }) {
        bounds[0] -= 0.02;
        bounds[1] -= 0.02;
        bounds[2] += 0.02;
        bounds[3] += 0.02;
    }
    Ok(bounds)
}

mod images;
pub use images::dimensions as image_dimensions;
