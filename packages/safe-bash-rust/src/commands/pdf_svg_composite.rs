//! Flood and composites are pointwise. Retain one pixel per named result,
//! not one raster surface per primitive.
use super::super::super::png_pixels::Raster;
use super::*;

enum Operation {
    Flood([u8; 4]),
    In(usize, usize),
    Arithmetic(usize, usize, [f64; 4]),
    Multiply(usize, usize),
}

pub(super) struct Composite {
    operation: Operation,
    region: [f64; 4],
    linear: bool,
}

pub(super) fn read(
    filter: &BTreeMap<String, String>,
    primitives: &[&SvgEl],
    bbox: Option<[f64; 4]>,
    viewport: [f64; 2],
    region: [f64; 4],
    work: &mut usize,
) -> Result<Vec<Composite>, String> {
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
    let mut composites: Vec<Composite> = Vec::new();
    let mut results = BTreeMap::new();
    for primitive in primitives {
        *work = work.checked_sub(256).ok_or("SVG composites exceed limit")?;
        let attrs = attributes(primitive);
        let mut linear = match attrs
            .get("color-interpolation-filters")
            .or_else(|| filter.get("color-interpolation-filters"))
            .map(String::as_str)
        {
            None | Some("linearRGB") => true,
            Some("sRGB") => false,
            _ => return Err("Unsupported SVG filter color interpolation".into()),
        };
        let mut subregion = region;
        let operation = match primitive.name.rsplit(':').next() {
            Some("feFlood") => {
                linear = false;
                let mut color =
                    parse_color(attrs.get("flood-color").map_or("black", String::as_str))?;
                color[3] =
                    (f64::from(color[3]) * opacity::value(&attrs, "flood-opacity")?).round() as u8;
                Operation::Flood(color)
            }
            Some(kind @ ("feComposite" | "feBlend")) => {
                let previous = if composites.is_empty() {
                    0
                } else {
                    composites.len() + 1
                };
                let input = |key| -> Result<usize, String> {
                    match attrs.get(key).map(String::as_str) {
                        Some("SourceGraphic") => Ok(0),
                        Some("SourceAlpha") => Ok(1),
                        Some(
                            "BackgroundImage" | "BackgroundAlpha" | "FillPaint" | "StrokePaint",
                        ) => Err("Unsupported SVG composite input".into()),
                        Some(name) => Ok(*results.get(name).unwrap_or(&previous)),
                        None => Ok(previous),
                    }
                };
                let first = input("in")?;
                let second = input("in2")?;
                let bounds = |i: usize| i.checked_sub(2).map_or(region, |i| composites[i].region);
                let a = bounds(first);
                let b = bounds(second);
                subregion = [
                    a[0].min(b[0]),
                    a[1].min(b[1]),
                    a[2].max(b[2]),
                    a[3].max(b[3]),
                ];
                match (
                    kind,
                    attrs
                        .get(if kind == "feBlend" {
                            "mode"
                        } else {
                            "operator"
                        })
                        .map(String::as_str),
                ) {
                    ("feBlend", Some("multiply")) => Operation::Multiply(first, second),
                    ("feComposite", Some("in")) => {
                        // In changes only alpha, retaining the input color space.
                        linear = first.checked_sub(2).is_some_and(|i| composites[i].linear);
                        Operation::In(first, second)
                    }
                    ("feComposite", Some("arithmetic")) => {
                        let mut coefficients = [0.; 4];
                        for (i, key) in ["k1", "k2", "k3", "k4"].iter().enumerate() {
                            let values = svg_numbers(attrs.get(*key).map_or("0", String::as_str))?;
                            let [value] = values.as_slice() else {
                                return Err("Invalid SVG arithmetic coefficient".into());
                            };
                            if !value.is_finite() {
                                return Err("Invalid SVG arithmetic coefficient".into());
                            }
                            coefficients[i] = *value;
                        }
                        // The constant term can paint outside both input regions.
                        subregion = region;
                        Operation::Arithmetic(first, second, coefficients)
                    }
                    _ => return Err("Unsupported SVG filter composite".into()),
                }
            }
            _ => return Err("Unsupported SVG filter composite".into()),
        };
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
            return Err("Invalid SVG composite subregion".into());
        }
        composites.push(Composite {
            operation,
            region: subregion,
            linear,
        });
        if let Some(name) = attrs.get("result").filter(|n| !n.is_empty()) {
            *work = work
                .checked_sub(name.len())
                .ok_or("SVG filter results exceed limit")?;
            results.insert(name.clone(), composites.len() + 1);
        }
    }
    Ok(composites)
}

pub(super) fn apply(
    composites: &[Composite],
    raster: &mut Raster,
    bounds: [f64; 4],
    region: [f64; 4],
    work: &mut usize,
) -> Result<(), String> {
    let cost = raster
        .pixels
        .len()
        .checked_mul(composites.len())
        .and_then(|n| n.checked_mul(32))
        .ok_or("SVG composites exceed work limit")?;
    *work = work
        .checked_sub(cost)
        .ok_or("SVG composites exceed work limit")?;
    let mut results = vec![[0; 4]; composites.len() + 2];
    let to_linear: [u8; 256] = std::array::from_fn(|i| transfer::convert(i as u8, true));
    let to_srgb: [u8; 256] = std::array::from_fn(|i| transfer::convert(i as u8, false));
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
        results[0] = *pixel;
        results[1] = [0, 0, 0, pixel[3]];
        for (j, composite) in composites.iter().enumerate() {
            let input = |index: usize| {
                let mut value = results[index];
                let input_linear = index.checked_sub(2).is_some_and(|i| composites[i].linear);
                if input_linear != composite.linear {
                    let table = if composite.linear {
                        &to_linear
                    } else {
                        &to_srgb
                    };
                    for channel in &mut value[..3] {
                        *channel = table[usize::from(*channel)];
                    }
                }
                value
            };
            let mut value = match composite.operation {
                Operation::Flood(color) => color,
                Operation::In(first, second) => {
                    let mut value = results[first];
                    value[3] =
                        ((u32::from(value[3]) * u32::from(results[second][3]) + 127) / 255) as u8;
                    value
                }
                Operation::Arithmetic(first, second, [k1, k2, k3, k4]) => {
                    let premultiply = |index: usize| {
                        let mut value = input(index);
                        for c in 0..3 {
                            value[c] =
                                ((u32::from(value[c]) * u32::from(value[3]) + 127) / 255) as u8;
                        }
                        value
                    };
                    let a = premultiply(first);
                    let b = premultiply(second);
                    let calculate = |c: usize| {
                        let a = f64::from(a[c]) / 255.;
                        let b = f64::from(b[c]) / 255.;
                        (k1 * a * b + k2 * a + k3 * b + k4).clamp(0., 1.) * 255.
                    };
                    let alpha = calculate(3).round() as u8;
                    let mut value = [0, 0, 0, alpha];
                    if alpha != 0 {
                        for (c, channel) in value[..3].iter_mut().enumerate() {
                            let premultiplied = calculate(c).round().min(f64::from(alpha));
                            *channel = (premultiplied * 255. / f64::from(alpha)).round() as u8;
                        }
                    }
                    value
                }
                Operation::Multiply(first, second) => {
                    let a = input(first).map(|v| f64::from(v) / 255.);
                    let b = input(second).map(|v| f64::from(v) / 255.);
                    let alpha = a[3] + b[3] - a[3] * b[3];
                    let mut value = [0, 0, 0, (alpha * 255.).round() as u8];
                    if alpha > 0. {
                        for c in 0..3 {
                            // Multiply the overlap; retain each input where the
                            // other is transparent, then unassociate the result.
                            let color = a[c] * a[3] * (1. - b[3])
                                + b[c] * b[3] * (1. - a[3])
                                + a[c] * b[c] * a[3] * b[3];
                            value[c] = (color / alpha * 255.).round() as u8;
                        }
                    }
                    value
                }
            };
            let [left, top, right, bottom] = composite.region;
            if value[3] == 0 || x < left || x >= right || y < top || y >= bottom {
                value = [0; 4];
            }
            results[j + 2] = value;
        }
        *pixel = results[composites.len() + 1];
        if composites.last().is_some_and(|p| p.linear) {
            for channel in &mut pixel[..3] {
                *channel = to_srgb[usize::from(*channel)];
            }
        }
    }
    raster.alpha = true;
    raster.gray = false;
    Ok(())
}
