//! Raster filter surfaces are isolated from the remaining vector PDF content.
use super::super::super::png_pixels::Raster;
use super::*;

pub(super) struct Blur {
    sigma: [f64; 2],
    source_alpha: bool,
    linear: bool,
    flood: Option<([u8; 4], f64)>,
}
impl Blur {
    pub(super) fn read(
        filter: &BTreeMap<String, String>,
        primitives: &[&SvgEl],
        bbox: Option<[f64; 4]>,
    ) -> Result<Self, String> {
        if !matches!(primitives.len(), 1 | 3)
            || primitives[0].name.rsplit(':').next() != Some("feGaussianBlur")
        {
            return Err("Unsupported SVG filter primitives".into());
        }
        let blur = attributes(primitives[0]);
        for primitive in primitives {
            let attrs = attributes(primitive);
            if ["x", "y", "width", "height"]
                .iter()
                .any(|k| attrs.contains_key(*k))
            {
                return Err("Unsupported SVG filter primitive subregion".into());
            }
        }
        if blur.get("edgeMode").is_some_and(|v| v != "none") {
            return Err("Unsupported SVG blur edge mode".into());
        }
        let values = svg_numbers(blur.get("stdDeviation").map_or("0", String::as_str))?;
        let mut sigma = match values.as_slice() {
            [x] => [*x; 2],
            [x, y] => [*x, *y],
            _ => return Err("Invalid SVG blur deviation".into()),
        };
        if sigma.iter().any(|n| !n.is_finite() || *n < 0.) {
            return Err("Invalid SVG blur deviation".into());
        }
        match filter.get("primitiveUnits").map(String::as_str) {
            None | Some("userSpaceOnUse") => {}
            Some("objectBoundingBox") => {
                let b = bbox.ok_or("Missing SVG filter object bounds")?;
                sigma[0] *= b[2] - b[0];
                sigma[1] *= b[3] - b[1];
            }
            _ => return Err("Unsupported SVG filter primitive units".into()),
        }
        let source_alpha = match blur.get("in").map(String::as_str) {
            None | Some("SourceGraphic") => false,
            Some("SourceAlpha") => true,
            _ => return Err("Unsupported SVG blur input".into()),
        };
        let linear = match blur
            .get("color-interpolation-filters")
            .or_else(|| filter.get("color-interpolation-filters"))
            .map(String::as_str)
        {
            None | Some("linearRGB") => true,
            Some("sRGB") => false,
            _ => return Err("Unsupported SVG filter color interpolation".into()),
        };
        let flood = if primitives.len() == 3 {
            if primitives[1].name.rsplit(':').next() != Some("feFlood")
                || primitives[2].name.rsplit(':').next() != Some("feComposite")
            {
                return Err("Unsupported SVG filter primitives".into());
            }
            let flood = attributes(primitives[1]);
            let composite = attributes(primitives[2]);
            if composite.get("operator").map(String::as_str) != Some("in")
                || !blur.contains_key("result")
                || composite.get("in2") != blur.get("result")
                || composite
                    .get("in")
                    .is_some_and(|name| Some(name) != flood.get("result"))
            {
                return Err("Unsupported SVG filter composite".into());
            }
            Some((
                parse_color(flood.get("flood-color").map_or("black", String::as_str))?,
                opacity::value(&flood, "flood-opacity")?,
            ))
        } else {
            None
        };
        Ok(Self {
            sigma,
            source_alpha,
            linear,
            flood,
        })
    }
    pub(super) fn apply(&self, raster: &mut Raster, work: &mut usize) -> Result<(), String> {
        if self.source_alpha {
            for pixel in &mut raster.pixels {
                pixel[..3].fill(0);
            }
        }
        raster.svg_blur(self.sigma.map(|n| n * 2.), self.linear, work)?;
        if let Some((color, opacity)) = self.flood {
            for pixel in &mut raster.pixels {
                pixel[..3].copy_from_slice(&color[..3]);
                pixel[3] =
                    (f64::from(pixel[3]) * f64::from(color[3]) / 255. * opacity).round() as u8;
            }
        }
        Ok(())
    }
}

pub(super) fn surface([width, height]: [f64; 2], work: &mut usize) -> Result<(), String> {
    let pixels = width * height * 4.;
    if !pixels.is_finite() || pixels <= 0. || pixels > 16_000_000. {
        return Err("SVG filter surface exceeds pixel limit".into());
    }
    // PDF/PNG staging, premultiplied convolution buffers and image planes.
    let bytes = (pixels as usize)
        .checked_mul(64)
        .ok_or("SVG filter surface exceeds memory limit")?;
    *work = work
        .checked_sub(bytes)
        .ok_or("SVG filter surface exceeds memory limit")?;
    Ok(())
}
