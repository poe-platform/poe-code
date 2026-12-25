//! Raster filter surfaces are isolated from the remaining vector PDF content.
use super::super::super::png_pixels::Raster;
use super::*;

// Offset-only graphs retain one source drawing. Each result is a translation
// and clip, so named inputs do not require copies of raster surfaces.
#[derive(Clone, Copy)]
pub(super) struct Offset {
    pub delta: [f64; 2],
    pub clip: Option<[f64; 4]>,
    subregion: [f64; 4],
    pub source_alpha: bool,
}
impl Offset {
    pub(super) fn read(
        filter: &BTreeMap<String, String>,
        primitives: &[&SvgEl],
        bbox: Option<[f64; 4]>,
        viewport: [f64; 2],
        region: [f64; 4],
        work: &mut usize,
    ) -> Result<Self, String> {
        let object = match filter.get("primitiveUnits").map(String::as_str) {
            None | Some("userSpaceOnUse") => false,
            Some("objectBoundingBox") => true,
            _ => return Err("Unsupported SVG filter primitive units".into()),
        };
        let units = if object {
            bbox.ok_or("Missing SVG filter object bounds")?
        } else {
            [0., 0., viewport[0], viewport[1]]
        };
        let source = Self {
            delta: [0.; 2],
            clip: Some(region),
            subregion: region,
            source_alpha: false,
        };
        let mut previous = source;
        let mut results = BTreeMap::new();
        for primitive in primitives {
            *work = work
                .checked_sub(256)
                .ok_or("SVG filter offsets exceed limit")?;
            let attrs = attributes(primitive);
            let input = match attrs.get("in").map(String::as_str) {
                Some("SourceGraphic") => source,
                Some("SourceAlpha") => Self {
                    source_alpha: true,
                    ..source
                },
                Some("BackgroundImage" | "BackgroundAlpha" | "FillPaint" | "StrokePaint") => {
                    return Err("Unsupported SVG offset input".into());
                }
                Some(name) => *results.get(name).unwrap_or(&previous),
                None => previous,
            };
            let mut delta = [0.; 2];
            for (axis, key) in ["dx", "dy"].iter().enumerate() {
                let values = svg_numbers(attrs.get(*key).map_or("0", String::as_str))?;
                let [value] = values.as_slice() else {
                    return Err("Invalid SVG offset".into());
                };
                delta[axis] = *value
                    * if object {
                        units[axis + 2] - units[axis]
                    } else {
                        1.
                    };
            }
            let mut subregion = input.subregion;
            let mut size = [subregion[2] - subregion[0], subregion[3] - subregion[1]];
            for (i, key) in ["x", "y", "width", "height"].iter().enumerate() {
                if let Some(value) = attrs.get(*key) {
                    let axis = i % 2;
                    let extent = units[axis + 2] - units[axis];
                    let value = if object {
                        length(Some(value), 0., 1.)? * extent
                    } else {
                        length(Some(value), 0., extent)?
                    };
                    if i < 2 {
                        subregion[i] = value + if object { units[axis] } else { 0. };
                    } else {
                        size[axis] = value;
                    }
                }
            }
            subregion[2] = subregion[0] + size[0];
            subregion[3] = subregion[1] + size[1];
            let total = [input.delta[0] + delta[0], input.delta[1] + delta[1]];
            if delta
                .iter()
                .chain(&total)
                .chain(&subregion)
                .any(|v| !v.is_finite())
                || size.iter().any(|v| *v < 0.)
            {
                return Err("Invalid SVG offset or subregion".into());
            }
            // Primitive subregions clip both input and output. Keep the declared
            // subregion separately: later primitives inherit it, not painted bounds.
            let clip = input
                .clip
                .and_then(|b| intersect(b, subregion))
                .and_then(|b| {
                    intersect(
                        [
                            b[0] + delta[0],
                            b[1] + delta[1],
                            b[2] + delta[0],
                            b[3] + delta[1],
                        ],
                        subregion,
                    )
                })
                .and_then(|b| intersect(b, region));
            previous = Self {
                delta: total,
                clip,
                subregion,
                source_alpha: input.source_alpha,
            };
            if let Some(name) = attrs.get("result").filter(|name| !name.is_empty()) {
                *work = work
                    .checked_sub(name.len())
                    .ok_or("SVG filter results exceed limit")?;
                results.insert(name.clone(), previous);
            }
        }
        Ok(previous)
    }
}

fn intersect(a: [f64; 4], b: [f64; 4]) -> Option<[f64; 4]> {
    let result = [
        a[0].max(b[0]),
        a[1].max(b[1]),
        a[2].min(b[2]),
        a[3].min(b[3]),
    ];
    (result[2] > result[0] && result[3] > result[1]).then_some(result)
}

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
