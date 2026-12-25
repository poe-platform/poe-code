//! Rectangular morphology uses separable sliding extrema, independent of radius.
use super::super::super::png_pixels::Raster;
use super::*;
use std::collections::VecDeque;
use std::rc::Rc;

pub(super) fn apply(
    filter: &BTreeMap<String, String>,
    primitives: &[&SvgEl],
    bbox: Option<[f64; 4]>,
    viewport: [f64; 2],
    region: [f64; 4],
    bounds: [f64; 4],
    raster: &mut Raster,
    work: &mut usize,
) -> Result<(), String> {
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
    let step = [
        (bounds[2] - bounds[0]) / raster.width as f64,
        (bounds[3] - bounds[1]) / raster.height as f64,
    ];
    let source = (Rc::new(std::mem::take(&mut raster.pixels)), region);
    let mut previous = source.clone();
    let mut results = BTreeMap::new();
    for primitive in primitives {
        // Charge scratch planes, retained results, queues and linear-time work
        // before allocating. A huge radius never increases this cost.
        let cost = source
            .0
            .len()
            .checked_mul(192)
            .and_then(|n| n.checked_add(256))
            .ok_or("SVG morphology exceeds memory or work limit")?;
        *work = work
            .checked_sub(cost)
            .ok_or("SVG morphology exceeds memory or work limit")?;
        let attrs = attributes(primitive);
        let erode = match attrs.get("operator").map(String::as_str) {
            None | Some("erode") => true,
            Some("dilate") => false,
            _ => return Err("Unsupported SVG morphology operator".into()),
        };
        let (input, source_alpha) = match attrs.get("in").map(String::as_str) {
            Some("SourceGraphic") => (&source, false),
            Some("SourceAlpha") => (&source, true),
            Some("BackgroundImage" | "BackgroundAlpha" | "FillPaint" | "StrokePaint") => {
                return Err("Unsupported SVG morphology input".into());
            }
            Some(name) => (results.get(name).unwrap_or(&previous), false),
            None => (&previous, false),
        };
        let values = svg_numbers(attrs.get("radius").map_or("0", String::as_str))?;
        let mut radius = match values.as_slice() {
            [x] => [*x; 2],
            [x, y] => [*x, *y],
            _ => return Err("Invalid SVG morphology radius".into()),
        };
        if object {
            radius[0] *= units[2] - units[0];
            radius[1] *= units[3] - units[1];
        }
        if radius.iter().any(|v| !v.is_finite() || *v < 0.) {
            return Err("Invalid SVG morphology radius".into());
        }
        let mut subregion = input.1;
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
            return Err("Invalid SVG morphology subregion".into());
        }
        let inside = |i: usize| {
            let x = bounds[0] + (i % raster.width) as f64 * step[0] + step[0] / 2.;
            let y = bounds[1] + (i / raster.width) as f64 * step[1] + step[1] / 2.;
            x >= subregion[0].max(region[0])
                && x < subregion[2].min(region[2])
                && y >= subregion[1].max(region[1])
                && y < subregion[3].min(region[3])
        };
        // librsvg 2.58.0 evaluates morphology in premultiplied sRGB, ignoring
        // color-interpolation-filters (rsvg/src/filters/morphology.rs).
        let mut samples: Vec<[f64; 4]> = input
            .0
            .iter()
            .enumerate()
            .map(|(i, pixel)| {
                if !inside(i) {
                    return [0.; 4];
                }
                let alpha = f64::from(pixel[3]) / 255.;
                std::array::from_fn(|c| {
                    if c == 3 {
                        alpha
                    } else if source_alpha {
                        0.
                    } else {
                        f64::from(pixel[c]) / 255. * alpha
                    }
                })
            })
            .collect();
        if radius != [0.; 2] {
            let mut temp = vec![[0.; 4]; samples.len()];
            for axis in 0..2 {
                if radius[axis] == 0. {
                    continue;
                }
                let (length, lines, stride) = if axis == 0 {
                    (raster.width, raster.height, 1)
                } else {
                    (raster.height, raster.width, raster.width)
                };
                let radius = (radius[axis] / step[axis]).ceil().min(length as f64) as usize;
                let mut queue: VecDeque<usize> = VecDeque::with_capacity(length);
                for line in 0..lines {
                    let base = if axis == 0 { line * raster.width } else { line };
                    for channel in 0..4 {
                        queue.clear();
                        let mut right = 0;
                        for position in 0..length {
                            let end = (position + radius).min(length - 1);
                            while right <= end {
                                let value = samples[base + right * stride][channel];
                                while queue.back().is_some_and(|&j| {
                                    let queued = samples[base + j * stride][channel];
                                    if erode {
                                        queued >= value
                                    } else {
                                        queued <= value
                                    }
                                }) {
                                    queue.pop_back();
                                }
                                queue.push_back(right);
                                right += 1;
                            }
                            let start = position.saturating_sub(radius);
                            while queue.front().is_some_and(|&j| j < start) {
                                queue.pop_front();
                            }
                            // Outside the surface the input is transparent black.
                            // It cannot increase a dilation, but zeroes erosion.
                            temp[base + position * stride][channel] =
                                if erode && (position < radius || radius >= length - position) {
                                    0.
                                } else {
                                    samples[base + queue[0] * stride][channel]
                                };
                        }
                    }
                }
                std::mem::swap(&mut samples, &mut temp);
            }
        }
        let pixels = samples
            .into_iter()
            .enumerate()
            .map(|(i, sample)| {
                if !inside(i) || sample[3] == 0. {
                    return [0; 4];
                }
                std::array::from_fn(|c| {
                    let v = if c == 3 {
                        sample[3]
                    } else {
                        (sample[c] / sample[3]).clamp(0., 1.)
                    };
                    (v * 255.).round() as u8
                })
            })
            .collect();
        previous = (Rc::new(pixels), subregion);
        if let Some(name) = attrs.get("result").filter(|n| !n.is_empty()) {
            *work = work
                .checked_sub(name.len())
                .ok_or("SVG filter results exceed limit")?;
            results.insert(name.clone(), previous.clone());
        }
    }
    drop(results);
    drop(source);
    raster.pixels = Rc::unwrap_or_clone(previous.0);
    raster.alpha = true;
    raster.gray = false;
    Ok(())
}
