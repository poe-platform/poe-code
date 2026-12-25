//! Tile periods come from input subregions, including transparent margins.
use super::*;

pub(in super::super) struct Tiles(Vec<Stage>);
struct Stage {
    operation: Operation,
    region: [f64; 4],
}
enum Operation {
    Tile(Input, [f64; 4]),
    Offset(Input, [f64; 2]),
    Flood([u8; 4]),
}

impl Tiles {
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
        let mut stages: Vec<Stage> = Vec::new();
        let mut results = BTreeMap::new();
        for primitive in primitives {
            *work = work
                .checked_sub(256)
                .ok_or("SVG tile graph exceeds memory limit")?;
            let attrs = attributes(primitive);
            let previous = if stages.is_empty() {
                Input::SourceGraphic
            } else {
                Input::Result(stages.len() - 1)
            };
            let input = match attrs.get("in").map(String::as_str) {
                Some("SourceGraphic") => Input::SourceGraphic,
                Some("SourceAlpha") => Input::SourceAlpha,
                Some("BackgroundImage" | "BackgroundAlpha" | "FillPaint" | "StrokePaint") => {
                    return Err("Unsupported SVG tile input".into());
                }
                Some(name) => results
                    .get(name)
                    .copied()
                    .map(Input::Result)
                    .unwrap_or(previous),
                None => previous,
            };
            let input_region = match input {
                Input::Result(i) => stages[i].region,
                _ => region,
            };
            let operation = match primitive.name.rsplit(':').next() {
                Some("feTile") => Operation::Tile(input, input_region),
                Some("feFlood") => {
                    let mut color =
                        parse_color(attrs.get("flood-color").map_or("black", String::as_str))?;
                    color[3] = (f64::from(color[3]) * opacity::value(&attrs, "flood-opacity")?)
                        .round() as u8;
                    Operation::Flood(color)
                }
                Some("feOffset") => {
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
                    if delta.iter().any(|n| !n.is_finite()) {
                        return Err("Invalid SVG offset".into());
                    }
                    Operation::Offset(input, delta)
                }
                _ => return Err("Unsupported SVG filter primitives".into()),
            };
            // Unlike pointwise primitives, feTile defaults to the entire filter
            // region, not the bounds of its input tile.
            let mut bounds = if matches!(operation, Operation::Offset(..)) {
                input_region
            } else {
                region
            };
            let mut size = [bounds[2] - bounds[0], bounds[3] - bounds[1]];
            for (i, key) in ["x", "y", "width", "height"].iter().enumerate() {
                if let Some(value) = attrs.get(*key) {
                    let axis = i % 2;
                    let extent = units[axis + 2] - units[axis];
                    let value = if object {
                        length(Some(value), 0., 1.)? * extent + if i < 2 { units[axis] } else { 0. }
                    } else {
                        length(Some(value), 0., extent)?
                    };
                    if i < 2 {
                        bounds[i] = value;
                    } else {
                        size[axis] = value;
                    }
                }
            }
            bounds[2] = bounds[0] + size[0];
            bounds[3] = bounds[1] + size[1];
            if bounds.iter().any(|n| !n.is_finite()) || size.iter().any(|n| *n < 0.) {
                return Err("Invalid SVG tile subregion".into());
            }
            for axis in 0..2 {
                bounds[axis] = bounds[axis].clamp(region[axis], region[axis + 2]);
                bounds[axis + 2] = bounds[axis + 2].clamp(region[axis], region[axis + 2]);
            }
            if let Some(name) = attrs.get("result").filter(|name| !name.is_empty()) {
                *work = work
                    .checked_sub(name.len())
                    .ok_or("SVG tile results exceed memory limit")?;
                results.insert(name.clone(), stages.len());
            }
            stages.push(Stage {
                operation,
                region: bounds,
            });
        }
        Ok(Self(stages))
    }

    pub(super) fn apply(
        &self,
        raster: &mut Raster,
        origin: [f64; 2],
        work: &mut usize,
    ) -> Result<(), String> {
        // Charge all retained RGBA surfaces and per-pixel work before allocating.
        // Sampling a tile is constant work even for a tiny repeat period.
        let cost = raster
            .pixels
            .len()
            .checked_mul(self.0.len())
            .and_then(|n| n.checked_mul(64))
            .ok_or("SVG tiles exceed work limit")?;
        *work = work
            .checked_sub(cost)
            .ok_or("SVG tiles exceed work limit")?;
        let mut results: Vec<Vec<[u8; 4]>> = Vec::with_capacity(self.0.len());
        for stage in &self.0 {
            // An identical input/output region is already clipped. Copying it
            // also avoids wrapping fractional edge samples to the opposite edge.
            let identity =
                matches!(stage.operation, Operation::Tile(_, bounds) if bounds == stage.region);
            let mut pixels = vec![[0; 4]; raster.pixels.len()];
            for (index, output) in pixels.iter_mut().enumerate() {
                let point = [
                    origin[0] + (index % raster.width) as f64 / 2.,
                    origin[1] + (index / raster.width) as f64 / 2.,
                ];
                let coverage =
                    ((point[0] + 0.5).min(stage.region[2]) - point[0].max(stage.region[0])).max(0.)
                        * ((point[1] + 0.5).min(stage.region[3]) - point[1].max(stage.region[1]))
                            .max(0.)
                        * 4.;
                if coverage == 0. {
                    continue;
                }
                *output = match stage.operation {
                    Operation::Flood(color) => color,
                    Operation::Tile(input, bounds) => {
                        let size = [bounds[2] - bounds[0], bounds[3] - bounds[1]];
                        if size.iter().any(|n| *n <= 0.) {
                            continue;
                        }
                        let sample = if identity {
                            [point[0] + 0.25, point[1] + 0.25]
                        } else {
                            [
                                bounds[0] + (point[0] + 0.25 - bounds[0]).rem_euclid(size[0]),
                                bounds[1] + (point[1] + 0.25 - bounds[1]).rem_euclid(size[1]),
                            ]
                        };
                        sample_pixel(raster, &results, input, origin, sample)
                    }
                    Operation::Offset(input, delta) => {
                        let sample = [point[0] + 0.25 - delta[0], point[1] + 0.25 - delta[1]];
                        if sample[0] < stage.region[0]
                            || sample[0] >= stage.region[2]
                            || sample[1] < stage.region[1]
                            || sample[1] >= stage.region[3]
                        {
                            continue;
                        }
                        sample_pixel(raster, &results, input, origin, sample)
                    }
                };
                if !identity {
                    output[3] = (f64::from(output[3]) * coverage).round() as u8;
                }
                if output[3] == 0 {
                    output.fill(0);
                }
            }
            results.push(pixels);
        }
        raster.pixels = results.pop().ok_or("Missing SVG tile output")?;
        Ok(())
    }
}

fn sample_pixel(
    raster: &Raster,
    results: &[Vec<[u8; 4]>],
    input: Input,
    origin: [f64; 2],
    point: [f64; 2],
) -> [u8; 4] {
    let x = ((point[0] - origin[0]) * 2.).floor();
    let y = ((point[1] - origin[1]) * 2.).floor();
    if x < 0. || y < 0. || x >= raster.width as f64 || y >= raster.height as f64 {
        return [0; 4];
    }
    let pixels = match input {
        Input::Result(i) => &results[i],
        _ => &raster.pixels,
    };
    let mut pixel = pixels[y as usize * raster.width + x as usize];
    if matches!(input, Input::SourceAlpha) {
        pixel[..3].fill(0);
    }
    pixel
}
