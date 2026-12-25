//! Component transfers are pointwise: named results need one pixel each,
//! rather than a full offscreen image for every primitive.
use super::super::super::png_pixels::Raster;
use super::*;

pub(super) struct Transfer {
    input: usize,
    source_alpha: bool,
    region: [f64; 4],
    linear: bool,
    channels: [[u8; 256]; 4],
}

pub(super) fn convert(value: u8, linear: bool) -> u8 {
    let v = f64::from(value) / 255.;
    let v = if linear {
        if v <= 0.04045 {
            v / 12.92
        } else {
            ((v + 0.055) / 1.055).powf(2.4)
        }
    } else if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1. / 2.4) - 0.055
    };
    (v * 255.).round() as u8
}

pub(super) fn read(
    filter: &BTreeMap<String, String>,
    primitives: &[&SvgEl],
    bbox: Option<[f64; 4]>,
    viewport: [f64; 2],
    region: [f64; 4],
    work: &mut usize,
) -> Result<Vec<Transfer>, String> {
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
    let mut transfers: Vec<Transfer> = Vec::new();
    let mut results = BTreeMap::new();
    for primitive in primitives {
        *work = work
            .checked_sub(4096)
            .ok_or("SVG component transfers exceed limit")?;
        let attrs = attributes(primitive);
        let (input, source_alpha) = match attrs.get("in").map(String::as_str) {
            Some("SourceGraphic") => (0, false),
            Some("SourceAlpha") => (0, true),
            Some("BackgroundImage" | "BackgroundAlpha" | "FillPaint" | "StrokePaint") => {
                return Err("Unsupported SVG component transfer input".into());
            }
            Some(name) => (*results.get(name).unwrap_or(&transfers.len()), false),
            None => (transfers.len(), false),
        };
        let previous = input.checked_sub(1).map(|i| &transfers[i]);
        let linear = match attrs
            .get("color-interpolation-filters")
            .or_else(|| filter.get("color-interpolation-filters"))
            .map(String::as_str)
        {
            None | Some("linearRGB") => true,
            Some("sRGB") => false,
            _ => return Err("Unsupported SVG filter color interpolation".into()),
        };
        let input_linear = previous.is_some_and(|p| p.linear);
        let mut subregion = previous.map_or(region, |p| p.region);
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
        if subregion.iter().any(|v| !v.is_finite()) || size.iter().any(|v| *v < 0.) {
            return Err("Invalid SVG component transfer subregion".into());
        }
        let mut functions: [[u8; 256]; 4] =
            std::array::from_fn(|_| std::array::from_fn(|i| i as u8));
        for child in &primitive.children {
            let SvgChild::El(child) = child else {
                continue;
            };
            let channel = match child.name.rsplit(':').next() {
                Some("feFuncR") => 0,
                Some("feFuncG") => 1,
                Some("feFuncB") => 2,
                Some("feFuncA") => 3,
                Some("title" | "desc" | "metadata") => continue,
                _ => return Err("Unsupported SVG component transfer function".into()),
            };
            *work = work
                .checked_sub(256)
                .ok_or("SVG component transfer functions exceed limit")?;
            let attrs = attributes(child);
            functions[channel] = match attrs.get("type").map(String::as_str) {
                None | Some("identity") => std::array::from_fn(|i| i as u8),
                Some("linear") => {
                    let mut coefficients = [1., 0.];
                    for (i, key) in ["slope", "intercept"].iter().enumerate() {
                        if let Some(value) = attrs.get(*key) {
                            coefficients[i] = value
                                .trim()
                                .parse::<f64>()
                                .map_err(|_| "Invalid SVG transfer coefficient")?;
                            if !coefficients[i].is_finite() {
                                return Err("Invalid SVG transfer coefficient".into());
                            }
                        }
                    }
                    let [slope, intercept] = coefficients;
                    std::array::from_fn(|i| {
                        ((slope * (i as f64 / 255.) + intercept).clamp(0., 1.) * 255.).round() as u8
                    })
                }
                Some("discrete") => {
                    let values = attrs.get("tableValues").map_or("", String::as_str);
                    *work = work
                        .checked_sub(values.len().saturating_mul(32))
                        .ok_or("SVG component transfer table exceeds limit")?;
                    let values = svg_numbers(values)?;
                    if values.iter().any(|v| !v.is_finite()) {
                        return Err("Invalid SVG component transfer table".into());
                    }
                    std::array::from_fn(|i| {
                        if values.is_empty() {
                            i as u8
                        } else {
                            let bin = (i * values.len() / 255).min(values.len() - 1);
                            (values[bin].clamp(0., 1.) * 255.).round() as u8
                        }
                    })
                }
                _ => return Err("Unsupported SVG component transfer function".into()),
            };
        }
        let channels = std::array::from_fn(|c| {
            std::array::from_fn(|i| {
                let value = if c < 3 && input_linear != linear {
                    convert(i as u8, linear)
                } else {
                    i as u8
                };
                functions[c][usize::from(value)]
            })
        });
        transfers.push(Transfer {
            input,
            source_alpha,
            region: subregion,
            linear,
            channels,
        });
        if let Some(name) = attrs.get("result").filter(|n| !n.is_empty()) {
            *work = work
                .checked_sub(name.len())
                .ok_or("SVG filter results exceed limit")?;
            results.insert(name.clone(), transfers.len());
        }
    }
    Ok(transfers)
}

pub(super) fn apply(
    transfers: &[Transfer],
    raster: &mut Raster,
    bounds: [f64; 4],
    region: [f64; 4],
    work: &mut usize,
) -> Result<(), String> {
    let cost = raster
        .pixels
        .len()
        .checked_mul(transfers.len())
        .and_then(|n| n.checked_mul(32))
        .ok_or("SVG component transfers exceed work limit")?;
    *work = work
        .checked_sub(cost)
        .ok_or("SVG component transfers exceed work limit")?;
    let mut results = vec![[0; 4]; transfers.len() + 1];
    let output: [u8; 256] = std::array::from_fn(|i| {
        if transfers.last().is_some_and(|p| p.linear) {
            convert(i as u8, false)
        } else {
            i as u8
        }
    });
    let step = [
        (bounds[2] - bounds[0]) / raster.width as f64,
        (bounds[3] - bounds[1]) / raster.height as f64,
    ];
    for (i, pixel) in raster.pixels.iter_mut().enumerate() {
        let x = bounds[0] + (i % raster.width) as f64 * step[0] + step[0] / 2.;
        let y = bounds[1] + (i / raster.width) as f64 * step[1] + step[1] / 2.;
        if x < region[0] || x >= region[2] || y < region[1] || y >= region[3] {
            *pixel = [0; 4];
            continue;
        }
        results[0] = if pixel[3] == 0 { [0; 4] } else { *pixel };
        for (j, transfer) in transfers.iter().enumerate() {
            let [left, top, right, bottom] = transfer.region;
            let mut value = results[transfer.input];
            if transfer.source_alpha {
                value[..3].fill(0);
            }
            value = std::array::from_fn(|c| transfer.channels[c][usize::from(value[c])]);
            if value[3] == 0 || x < left || x >= right || y < top || y >= bottom {
                value = [0; 4];
            }
            results[j + 1] = value;
        }
        *pixel = results[transfers.len()];
        for channel in &mut pixel[..3] {
            *channel = output[usize::from(*channel)];
        }
    }
    raster.alpha = true;
    raster.gray = false;
    Ok(())
}
