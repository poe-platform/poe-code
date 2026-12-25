//! Pointwise SVG channel matrices: retain only one pixel's intermediate results.
use super::super::super::png_pixels::Raster;
use super::*;

pub(super) struct Matrices(Vec<Matrix>);
struct Matrix {
    values: [f64; 20],
    input: Input,
    linear: bool,
    region: [f64; 4],
    clip: bool,
}
enum Input {
    Graphic,
    Alpha,
    Result(usize),
}
impl Matrices {
    pub(super) fn read(
        filter: &BTreeMap<String, String>,
        primitives: &[&SvgEl],
        bbox: Option<[f64; 4]>,
        viewport: [f64; 2],
        region: [f64; 4],
        work: &mut usize,
    ) -> Result<Self, String> {
        let cost = primitives
            .len()
            .checked_mul(std::mem::size_of::<Matrix>() + 64)
            .ok_or("SVG matrices exceed memory limit")?;
        *work = work
            .checked_sub(cost)
            .ok_or("SVG matrices exceed memory limit")?;
        let object = match filter.get("primitiveUnits").map(String::as_str) {
            None | Some("userSpaceOnUse") => false,
            Some("objectBoundingBox") => true,
            _ => return Err("Unsupported SVG filter primitive units".into()),
        };
        let reference = if object {
            bbox.ok_or("Missing SVG filter object bounds")?
        } else {
            [0., 0., viewport[0], viewport[1]]
        };
        let mut results = BTreeMap::new();
        let mut matrices: Vec<Matrix> = Vec::new();
        for node in primitives {
            let attrs = attributes(node);
            if node.name.rsplit(':').next() != Some("feColorMatrix")
                || !matches!(attrs.get("type").map(String::as_str), None | Some("matrix"))
            {
                return Err("Unsupported SVG channel matrix primitive".into());
            }
            let mut values = [0.; 20];
            for i in 0..4 {
                values[i * 6] = 1.;
            }
            if let Some(value) = attrs.get("values") {
                values = svg_numbers(value)?
                    .try_into()
                    .map_err(|_| "Expected 20 SVG matrix values")?;
                if values.iter().any(|v| !v.is_finite()) {
                    return Err("Invalid SVG matrix value".into());
                }
            }
            let input = match attrs.get("in").map(String::as_str) {
                Some("SourceGraphic") => Input::Graphic,
                Some("SourceAlpha") => Input::Alpha,
                None if matrices.is_empty() => Input::Graphic,
                None => Input::Result(matrices.len() - 1),
                Some(name) => Input::Result(*results.get(name).ok_or("Unknown SVG matrix input")?),
            };
            let linear = match attrs
                .get("color-interpolation-filters")
                .or_else(|| filter.get("color-interpolation-filters"))
                .map(String::as_str)
            {
                None | Some("linearRGB") => true,
                Some("sRGB") => false,
                _ => return Err("Unsupported SVG filter color interpolation".into()),
            };
            let default = match input {
                Input::Result(i) => matrices[i].region,
                _ => region,
            };
            let mut subregion = [
                default[0],
                default[1],
                default[2] - default[0],
                default[3] - default[1],
            ];
            for (i, key) in ["x", "y", "width", "height"].iter().enumerate() {
                if attrs.contains_key(*key) {
                    let axis = i % 2;
                    let extent = reference[axis + 2] - reference[axis];
                    subregion[i] = if object {
                        length(attrs.get(*key), 0., 1.)? * extent
                            + if i < 2 { reference[axis] } else { 0. }
                    } else {
                        length(attrs.get(*key), 0., extent)?
                    };
                }
            }
            if subregion.iter().any(|v| !v.is_finite()) || subregion[2] < 0. || subregion[3] < 0. {
                return Err("Invalid SVG matrix subregion".into());
            }
            subregion[2] += subregion[0];
            subregion[3] += subregion[1];
            if subregion.iter().any(|v| !v.is_finite()) {
                return Err("SVG matrix subregion exceeds numeric range".into());
            }
            for axis in 0..2 {
                subregion[axis] = subregion[axis].max(region[axis]);
                subregion[axis + 2] = subregion[axis + 2].min(region[axis + 2]);
            }
            if let Some(name) = attrs.get("result") {
                results.insert(name.clone(), matrices.len());
            }
            matrices.push(Matrix {
                values,
                input,
                linear,
                region: subregion,
                clip: subregion != default,
            });
        }
        Ok(Self(matrices))
    }
    pub(super) fn apply(
        &self,
        raster: &mut Raster,
        bounds: [f64; 2],
        work: &mut usize,
    ) -> Result<(), String> {
        // Twenty multiplies, accumulation, conversion and clipping per pixel,
        // plus one reusable intermediate pixel per primitive, never N surfaces.
        let cost = raster
            .pixels
            .len()
            .checked_mul(64)
            .and_then(|n| n.checked_add(std::mem::size_of::<([u8; 4], bool)>()))
            .and_then(|n| n.checked_mul(self.0.len()))
            .ok_or("SVG matrices exceed work limit")?;
        *work = work
            .checked_sub(cost)
            .ok_or("SVG matrices exceed work limit")?;
        let mut results = vec![([0; 4], false); self.0.len()];
        let decode = std::array::from_fn::<_, 256, _>(|i| {
            let v = i as f64 / 255.;
            let v = if v <= 0.04045 {
                v / 12.92
            } else {
                ((v + 0.055) / 1.055).powf(2.4)
            };
            (v * 255.).round() as u8
        });
        let encode = std::array::from_fn::<_, 256, _>(|i| {
            let v = i as f64 / 255.;
            let v = if v <= 0.0031308 {
                v * 12.92
            } else {
                1.055 * v.powf(1. / 2.4) - 0.055
            };
            (v * 255.).round() as u8
        });
        for (index, pixel) in raster.pixels.iter_mut().enumerate() {
            let x = bounds[0] + (index % raster.width) as f64 / 2.;
            let y = bounds[1] + (index / raster.width) as f64 / 2.;
            for (i, matrix) in self.0.iter().enumerate() {
                let (mut input, linear) = match matrix.input {
                    Input::Graphic => (*pixel, false),
                    Input::Alpha => ([0, 0, 0, pixel[3]], false),
                    Input::Result(j) => results[j],
                };
                if input[3] == 0 {
                    input = [0; 4];
                }
                if linear != matrix.linear {
                    let table = if matrix.linear { &decode } else { &encode };
                    for c in &mut input[..3] {
                        *c = table[usize::from(*c)];
                    }
                }
                let mut output = [0; 4];
                if x + 0.5 > matrix.region[0]
                    && y + 0.5 > matrix.region[1]
                    && x < matrix.region[2]
                    && y < matrix.region[3]
                {
                    for (channel, row) in output.iter_mut().zip(matrix.values.as_chunks::<5>().0) {
                        let value = row[4]
                            + row[..4]
                                .iter()
                                .zip(input)
                                .map(|(m, v)| m * (f64::from(v) / 255.))
                                .sum::<f64>();
                        if value.is_nan() {
                            return Err("SVG matrix exceeds numeric range".into());
                        }
                        *channel = (value.clamp(0., 1.) * 255.).round() as u8;
                    }
                    if matrix.clip {
                        let coverage = ((x + 0.5).min(matrix.region[2]) - x.max(matrix.region[0]))
                            .max(0.)
                            * ((y + 0.5).min(matrix.region[3]) - y.max(matrix.region[1])).max(0.)
                            * 4.;
                        output[3] = (f64::from(output[3]) * coverage).round() as u8;
                    }
                    if output[3] == 0 {
                        output = [0; 4];
                    }
                }
                results[i] = (output, matrix.linear);
            }
            let (mut output, linear) = *results.last().ok_or("Empty SVG matrix filter")?;
            if linear {
                for c in &mut output[..3] {
                    *c = encode[usize::from(*c)];
                }
            }
            *pixel = output;
        }
        raster.gray = false;
        raster.alpha = true;
        Ok(())
    }
}
