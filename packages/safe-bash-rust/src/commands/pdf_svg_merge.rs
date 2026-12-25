//! Offset/merge graphs retain bounded intermediate surfaces in their color space.
use super::*;

pub(in super::super) struct Merge {
    stages: Vec<Stage>,
    region: [f64; 4],
}
struct Stage {
    operation: Operation,
    region: [f64; 4],
}
enum Operation {
    Offset(Input, [f64; 2]),
    Merge(Vec<Input>, bool),
}
struct Surface {
    pixels: Vec<[u8; 4]>,
    linear: bool,
}

impl Merge {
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
                .ok_or("SVG merge graph exceeds memory limit")?;
            let attrs = attributes(primitive);
            let previous = if stages.is_empty() {
                Input::SourceGraphic
            } else {
                Input::Result(stages.len() - 1)
            };
            let input = |attrs: &BTreeMap<String, String>| -> Result<Input, String> {
                Ok(match attrs.get("in").map(String::as_str) {
                    Some("SourceGraphic") => Input::SourceGraphic,
                    Some("SourceAlpha") => Input::SourceAlpha,
                    Some("BackgroundImage" | "BackgroundAlpha" | "FillPaint" | "StrokePaint") => {
                        return Err("Unsupported SVG merge input".into());
                    }
                    Some(name) => results
                        .get(name)
                        .copied()
                        .map(Input::Result)
                        .unwrap_or(previous),
                    None => previous,
                })
            };
            let operation = match primitive.name.rsplit(':').next() {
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
                    Operation::Offset(input(&attrs)?, delta)
                }
                Some("feMerge") => {
                    let linear = match attrs
                        .get("color-interpolation-filters")
                        .or_else(|| filter.get("color-interpolation-filters"))
                        .map(String::as_str)
                    {
                        None | Some("linearRGB") => true,
                        Some("sRGB") => false,
                        _ => return Err("Unsupported SVG filter color interpolation".into()),
                    };
                    let mut inputs = Vec::new();
                    for child in &primitive.children {
                        let SvgChild::El(node) = child else {
                            continue;
                        };
                        if matches!(
                            node.name.rsplit(':').next(),
                            Some("title" | "desc" | "metadata")
                        ) {
                            continue;
                        }
                        if node.name.rsplit(':').next() != Some("feMergeNode") {
                            return Err("Unsupported SVG merge child".into());
                        }
                        *work = work
                            .checked_sub(64)
                            .ok_or("SVG merge nodes exceed memory limit")?;
                        inputs.push(input(&attributes(node))?);
                    }
                    Operation::Merge(inputs, linear)
                }
                _ => return Err("Unsupported SVG filter primitives".into()),
            };
            // The default subregion is the union of the referenced inputs;
            // built-in sources use the enclosing filter region.
            let bounds = |input: Input| match input {
                Input::Result(i) => stages[i].region,
                _ => region,
            };
            let mut subregion = match &operation {
                Operation::Offset(input, _) => bounds(*input),
                Operation::Merge(inputs, _) => inputs
                    .iter()
                    .map(|i| bounds(*i))
                    .reduce(|a, b| {
                        [
                            a[0].min(b[0]),
                            a[1].min(b[1]),
                            a[2].max(b[2]),
                            a[3].max(b[3]),
                        ]
                    })
                    .unwrap_or(region),
            };
            let mut size = [subregion[2] - subregion[0], subregion[3] - subregion[1]];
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
                        subregion[i] = value;
                    } else {
                        size[axis] = value;
                    }
                }
            }
            subregion[2] = subregion[0] + size[0];
            subregion[3] = subregion[1] + size[1];
            if subregion.iter().any(|n| !n.is_finite()) || size.iter().any(|n| *n < 0.) {
                return Err("Invalid SVG merge subregion".into());
            }
            for axis in 0..2 {
                subregion[axis] = subregion[axis].clamp(region[axis], region[axis + 2]);
                subregion[axis + 2] = subregion[axis + 2].clamp(region[axis], region[axis + 2]);
            }
            if let Some(name) = attrs.get("result").filter(|name| !name.is_empty()) {
                *work = work
                    .checked_sub(name.len())
                    .ok_or("SVG merge results exceed memory limit")?;
                results.insert(name.clone(), stages.len());
            }
            stages.push(Stage {
                operation,
                region: subregion,
            });
        }
        Ok(Self { stages, region })
    }

    pub(super) fn apply(
        &self,
        raster: &mut Raster,
        origin: [f64; 2],
        work: &mut usize,
    ) -> Result<(), String> {
        // Account for every retained surface and every node/pixel visit before
        // allocating. Referencing a result never recursively expands its graph.
        let visits = self
            .stages
            .iter()
            .try_fold(0usize, |n, stage| {
                n.checked_add(match &stage.operation {
                    Operation::Offset(..) => 1,
                    Operation::Merge(inputs, _) => inputs.len().max(1),
                })
            })
            .ok_or("SVG merge exceeds work limit")?;
        let cost = raster
            .pixels
            .len()
            .checked_mul(128)
            .and_then(|n| n.checked_mul(visits))
            .ok_or("SVG merge exceeds work limit")?;
        *work = work
            .checked_sub(cost)
            .ok_or("SVG merge exceeds work limit")?;
        let decode: [u8; 256] = std::array::from_fn(|i| transfer::convert(i as u8, true));
        let encode: [u8; 256] = std::array::from_fn(|i| transfer::convert(i as u8, false));
        let mut results: Vec<Surface> = Vec::new();
        for stage in &self.stages {
            let get = |input: Input, index: usize| match input {
                Input::SourceGraphic => raster.pixels[index],
                Input::SourceAlpha => [0, 0, 0, raster.pixels[index][3]],
                Input::Result(i) => results[i].pixels[index],
            };
            let bounds = |input: Input| match input {
                Input::Result(i) => self.stages[i].region,
                _ => self.region,
            };
            let space = |input: Input| match input {
                Input::Result(i) => results[i].linear,
                _ => false,
            };
            let linear = match &stage.operation {
                Operation::Offset(input, _) => space(*input),
                Operation::Merge(_, linear) => *linear,
            };
            let mut pixels = vec![[0; 4]; raster.pixels.len()];
            for (index, pixel) in pixels.iter_mut().enumerate() {
                let x = origin[0] + (index % raster.width) as f64 / 2.;
                let y = origin[1] + (index / raster.width) as f64 / 2.;
                let covered = coverage(x, y, stage.region);
                if covered == 0. {
                    continue;
                }
                let mut output = [0.; 4];
                let output_coverage = match &stage.operation {
                    Operation::Offset(input, delta) => {
                        let Some(input_region) = intersect(bounds(*input), stage.region) else {
                            continue;
                        };
                        let sx = (x - origin[0] - delta[0]) * 2.;
                        let sy = (y - origin[1] - delta[1]) * 2.;
                        if sx <= -1.
                            || sy <= -1.
                            || sx >= raster.width as f64
                            || sy >= raster.height as f64
                        {
                            continue;
                        }
                        let (ix, iy) = (sx.floor() as isize, sy.floor() as isize);
                        let fx = sx - sx.floor();
                        let fy = sy - sy.floor();
                        for dy in 0..2 {
                            for dx in 0..2 {
                                let (px, py) = (ix + dx, iy + dy);
                                if px < 0
                                    || py < 0
                                    || px >= raster.width as isize
                                    || py >= raster.height as isize
                                {
                                    continue;
                                }
                                let weight = (if dx == 0 { 1. - fx } else { fx })
                                    * (if dy == 0 { 1. - fy } else { fy });
                                let sample = get(*input, py as usize * raster.width + px as usize);
                                let alpha = f64::from(sample[3]) / 255.
                                    * weight
                                    * clipped_coverage(
                                        origin[0] + px as f64 / 2.,
                                        origin[1] + py as f64 / 2.,
                                        bounds(*input),
                                        stage.region,
                                    );
                                for c in 0..3 {
                                    output[c] += f64::from(sample[c]) * alpha;
                                }
                                output[3] += alpha;
                            }
                        }
                        let shifted = std::array::from_fn(|i| input_region[i] + delta[i % 2]);
                        clipped_coverage(x, y, shifted, stage.region)
                    }
                    Operation::Merge(inputs, _) => {
                        for input in inputs {
                            let mut sample = get(*input, index);
                            if space(*input) != linear {
                                let table = if linear { &decode } else { &encode };
                                for c in &mut sample[..3] {
                                    *c = table[usize::from(*c)];
                                }
                            }
                            let alpha = f64::from(sample[3]) / 255.
                                * clipped_coverage(x, y, bounds(*input), stage.region);
                            for c in 0..3 {
                                output[c] = f64::from(sample[c]) * alpha + output[c] * (1. - alpha);
                            }
                            output[3] = alpha + output[3] * (1. - alpha);
                        }
                        1.
                    }
                };
                pixel[3] = (output[3] * output_coverage * 255.).round() as u8;
                if pixel[3] != 0 {
                    for c in 0..3 {
                        pixel[c] = (output[c] / output[3]).round() as u8;
                    }
                }
            }
            results.push(Surface { pixels, linear });
        }
        let mut output = results.pop().ok_or("Empty SVG merge graph")?;
        if output.linear {
            for pixel in &mut output.pixels {
                for c in &mut pixel[..3] {
                    *c = encode[usize::from(*c)];
                }
            }
        }
        raster.pixels = output.pixels;
        raster.gray = false;
        raster.alpha = true;
        Ok(())
    }
}

fn coverage(x: f64, y: f64, region: [f64; 4]) -> f64 {
    ((x + 0.5).min(region[2]) - x.max(region[0])).max(0.)
        * ((y + 0.5).min(region[3]) - y.max(region[1])).max(0.)
        * 4.
}

// Input pixels already include their own region's edge coverage. Apply only
// the additional clipping, so identity stages do not attenuate those edges.
fn clipped_coverage(x: f64, y: f64, input: [f64; 4], clip: [f64; 4]) -> f64 {
    let original = coverage(x, y, input);
    if original == 0. {
        return 0.;
    }
    intersect(input, clip).map_or(0., |region| coverage(x, y, region) / original)
}
