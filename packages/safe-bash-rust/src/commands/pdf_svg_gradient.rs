//! SVG paint servers become vector PDF shading forms, with independent alpha shadings.
use super::*;

#[derive(Clone)]
struct Stop {
    offset: f64,
    color: [f64; 4],
}
pub(super) struct Gradient {
    bounds: [f64; 4],
    matrix: [f64; 6],
    coords: Vec<f64>,
    stops: Vec<Stop>,
}
impl Gradient {
    pub(super) fn read(
        source: &str,
        definitions: &BTreeMap<String, &SvgEl>,
        viewport: [f64; 2],
        object: [f64; 4],
        bounds: [f64; 4],
        work: &mut usize,
    ) -> Result<Option<Self>, String> {
        let mut node = mask::reference(source, definitions, "gradient")?;
        let radial = node.name.rsplit(':').next() == Some("radialGradient");
        let mut attrs = BTreeMap::new();
        let mut stop_nodes = Vec::new();
        let mut seen = Vec::new();
        loop {
            *work = work.checked_sub(256).ok_or("SVG gradients exceed limit")?;
            let pointer = node as *const SvgEl;
            if seen.contains(&pointer) {
                return Err("Cyclic SVG gradient reference".into());
            }
            if seen.len() >= 32 {
                return Err("SVG gradient reference nesting exceeds limit".into());
            }
            seen.push(pointer);
            let own = attributes(node);
            for (key, value) in &own {
                if matches!(
                    key.as_str(),
                    "gradientUnits" | "gradientTransform" | "spreadMethod" | "color-interpolation"
                ) || radial == (node.name.rsplit(':').next() == Some("radialGradient"))
                {
                    attrs.entry(key.clone()).or_insert_with(|| value.clone());
                }
            }
            if stop_nodes.is_empty() {
                stop_nodes.extend(node.children.iter().filter_map(|c| match c {
                    SvgChild::El(n) if n.name.rsplit(':').next() == Some("stop") => Some(n),
                    _ => None,
                }));
            }
            let Some(href) = own.get("href") else {
                break;
            };
            let id = href
                .strip_prefix('#')
                .ok_or("Expected local SVG gradient href")?;
            node = definitions
                .get(id)
                .ok_or("Missing SVG gradient definition")?;
            if !matches!(
                node.name.rsplit(':').next(),
                Some("linearGradient" | "radialGradient")
            ) {
                return Err("Expected SVG gradient definition".into());
            }
        }
        let spread = attrs.get("spreadMethod").map_or("pad", String::as_str);
        if !matches!(spread, "pad" | "repeat" | "reflect") || (radial && spread != "pad") {
            return Err("Unsupported SVG gradient spread method".into());
        }
        if attrs
            .get("color-interpolation")
            .is_some_and(|v| v != "sRGB" && v != "auto")
        {
            return Err("Unsupported SVG gradient color interpolation".into());
        }
        let mut stops = Vec::new();
        let mut previous = 0.;
        for node in stop_nodes {
            *work = work
                .checked_sub(256)
                .ok_or("SVG gradient stops exceed limit")?;
            let a = attributes(node);
            let offset = length(a.get("offset"), 0., 1.)?.clamp(previous, 1.);
            previous = offset;
            let paint = a.get("stop-color").map_or("black", String::as_str);
            let paint = if paint.eq_ignore_ascii_case("currentColor") {
                a.get("color").map_or("black", String::as_str)
            } else {
                paint
            };
            let rgba = match paint.trim().to_ascii_lowercase().as_str() {
                "gray" | "grey" => [128, 128, 128, 255],
                _ => parse_color(paint)?,
            };
            let mut color = rgba.map(|v| f64::from(v) / 255.);
            color[3] *= opacity::value(&a, "stop-opacity")?;
            stops.push(Stop { offset, color });
        }
        let Some(first) = stops.first().cloned() else {
            return Ok(None);
        };
        let last = stops.last().unwrap().clone();
        let object_units = match attrs.get("gradientUnits").map(String::as_str) {
            None | Some("objectBoundingBox") => true,
            Some("userSpaceOnUse") => false,
            _ => return Err("Unsupported SVG gradientUnits".into()),
        };
        if object_units && (object[2] <= object[0] || object[3] <= object[1]) {
            return Ok(None);
        }
        let size = if object_units { [1.; 2] } else { viewport };
        let diagonal = size[0].hypot(size[1]) / 2_f64.sqrt();
        let n = |key, default, axis| length(attrs.get(key), default, axis);
        let mut transform = Vec::new();
        if let Some(value) = attrs
            .get("gradientTransform")
            .filter(|v| !v.trim().is_empty() && v.trim() != "none")
        {
            transforms(value, &mut transform)?;
        }
        let mut matrix = bounds::matrix(
            &transform,
            if object_units {
                [
                    object[2] - object[0],
                    0.,
                    0.,
                    object[3] - object[1],
                    object[0],
                    object[1],
                ]
            } else {
                [1., 0., 0., 1., 0., 0.]
            },
        )?;
        if matrix[0] * matrix[3] - matrix[1] * matrix[2] == 0. {
            return Ok(None);
        }
        let mut domain = [-0.000001, 1.000001];
        let mut coords = if radial {
            let cx = n("cx", size[0] / 2., size[0])?;
            let cy = n("cy", size[1] / 2., size[1])?;
            let r = n("r", diagonal / 2., diagonal)?;
            let fr = n("fr", 0., diagonal)?;
            if r < 0. || fr < 0. {
                return Err("Negative SVG gradient radius".into());
            }
            // SVG 2 permits a focal circle outside the end circle. Preserve
            // the cone (including its unpainted region) instead of clamping it.
            let fx = n("fx", cx, size[0])?;
            let fy = n("fy", cy, size[1])?;
            if r == 0. {
                vec![]
            } else if fr == r && fx == cx && fy == cy {
                domain = [0., 2.];
                stops = vec![
                    Stop {
                        offset: 0.,
                        color: first.color,
                    },
                    Stop {
                        offset: 1.,
                        color: first.color,
                    },
                    Stop {
                        offset: 1.,
                        color: last.color,
                    },
                ];
                vec![cx, cy, 0., cx, cy, 2. * r]
            } else {
                // Keep a small constant-color interval beyond each endpoint
                // for hard stops, without emitting a negative circle radius.
                // SVG 2 permits shrinking circles as well as expanding ones.
                if r > fr {
                    domain[0] = f64::max(domain[0], -fr / (r - fr));
                } else if r < fr {
                    domain[1] = f64::min(domain[1], -fr / (r - fr));
                }
                let point = |t: f64| {
                    [
                        fx + t * (cx - fx),
                        fy + t * (cy - fy),
                        (fr + t * (r - fr)).max(0.),
                    ]
                };
                point(domain[0])
                    .into_iter()
                    .chain(point(domain[1]))
                    .collect()
            }
        } else {
            let x1 = n("x1", 0., size[0])?;
            let y1 = n("y1", 0., size[1])?;
            let x2 = n("x2", size[0], size[0])?;
            let y2 = n("y2", 0., size[1])?;
            if x1 == x2 && y1 == y2 {
                vec![]
            } else {
                if spread != "pad" {
                    // Project the visible paint bounds into gradient space. Only emit
                    // periods which can reach the page, with the same resource bound
                    // as the PDF stitching-function reader.
                    let [a, b, c, d, e, f] = matrix;
                    let determinant = a * d - b * c;
                    let dx = x2 - x1;
                    let dy = y2 - y1;
                    let squared = dx * dx + dy * dy;
                    let mut range = [f64::INFINITY, f64::NEG_INFINITY];
                    for [px, py] in [
                        [bounds[0], bounds[1]],
                        [bounds[0], bounds[3]],
                        [bounds[2], bounds[1]],
                        [bounds[2], bounds[3]],
                    ] {
                        let x = (d * (px - e) - c * (py - f)) / determinant;
                        let y = (a * (py - f) - b * (px - e)) / determinant;
                        let t = ((x - x1) * dx + (y - y1) * dy) / squared;
                        if !t.is_finite() {
                            return Err("SVG gradient exceeds numeric range".into());
                        }
                        range[0] = range[0].min(t.floor());
                        range[1] = range[1].max(t.ceil());
                    }
                    if range[1] - range[0] > 1023.
                        || range.iter().any(|v| v.abs() > 4503599627370496.)
                    {
                        return Err("SVG gradient repetitions exceed limit".into());
                    }
                    let mut period = stops.clone();
                    period.insert(
                        0,
                        Stop {
                            offset: 0.,
                            color: first.color,
                        },
                    );
                    period.push(Stop {
                        offset: 1.,
                        color: last.color,
                    });
                    stops.clear();
                    for cycle in range[0] as i64..range[1] as i64 {
                        for j in 0..period.len() {
                            *work = work
                                .checked_sub(64)
                                .ok_or("SVG gradient repetitions exceed limit")?;
                            let reverse = spread == "reflect" && cycle.rem_euclid(2) == 1;
                            let stop = &period[if reverse { period.len() - 1 - j } else { j }];
                            stops.push(Stop {
                                offset: cycle as f64
                                    + if reverse {
                                        1. - stop.offset
                                    } else {
                                        stop.offset
                                    },
                                color: stop.color,
                            });
                        }
                    }
                    domain = range;
                }
                vec![
                    x1 + domain[0] * (x2 - x1),
                    y1 + domain[0] * (y2 - y1),
                    x1 + domain[1] * (x2 - x1),
                    y1 + domain[1] * (y2 - y1),
                ]
            }
        };
        if coords.is_empty() {
            matrix = [1., 0., 0., 1., 0., 0.];
            coords = vec![0., 0., 1., 0.];
            domain = [0., 1.];
            stops = vec![
                Stop {
                    offset: 0.,
                    color: last.color,
                },
                Stop {
                    offset: 1.,
                    color: last.color,
                },
            ];
        } else if spread == "pad" {
            stops.insert(
                0,
                Stop {
                    offset: domain[0],
                    color: first.color,
                },
            );
            stops.push(Stop {
                offset: domain[1],
                color: last.color,
            });
        }
        if coords.iter().chain(domain.iter()).any(|v| !v.is_finite()) {
            return Err("SVG gradient exceeds numeric range".into());
        }
        Ok(Some(Self {
            bounds,
            matrix,
            coords,
            stops,
        }))
    }

    fn shading(&self, alpha: bool, work: &mut usize) -> Result<String, String> {
        let segments: Vec<_> = self
            .stops
            .windows(2)
            .filter(|s| s[0].offset < s[1].offset)
            .collect();
        if segments.is_empty() || segments.len() > 1023 {
            return Err("SVG gradient stops exceed limit".into());
        }
        let mut functions = String::new();
        let mut bounds = Vec::new();
        for (i, s) in segments.iter().enumerate() {
            let values = |stop: &Stop| {
                if alpha {
                    vec![stop.color[3]]
                } else {
                    stop.color[..3].to_vec()
                }
                .into_iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join(" ")
            };
            functions.push_str(&format!(
                "<< /FunctionType 2 /Domain [0 1] /C0 [{}] /C1 [{}] /N 1 >> ",
                values(&s[0]),
                values(&s[1])
            ));
            if i + 1 < segments.len() {
                bounds.push(s[1].offset.to_string());
            }
        }
        let domain = format!(
            "{} {}",
            segments[0][0].offset,
            segments.last().unwrap()[1].offset
        );
        let value = format!(
            "<< /ShadingType {} /ColorSpace /{} /Coords [{}] /Domain [{domain}] /Extend [true true] /Function << /FunctionType 3 /Domain [{domain}] /Functions [{functions}] /Bounds [{}] /Encode [{}] >> >>",
            if self.coords.len() == 4 { 2 } else { 3 },
            if alpha { "DeviceGray" } else { "DeviceRGB" },
            self.coords
                .iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join(" "),
            bounds.join(" "),
            "0 1 ".repeat(segments.len())
        );
        *work = work
            .checked_sub(value.len())
            .ok_or("SVG gradient resources exceed limit")?;
        Ok(value)
    }
}

pub(super) fn grayscale(gradients: &mut [Gradient]) {
    for gradient in gradients {
        for stop in &mut gradient.stops {
            let c = stop.color;
            let gray = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
            stop.color[..3].fill(gray);
        }
    }
}

pub(super) fn objects(
    gradients: Vec<Gradient>,
    first: usize,
    work: &mut usize,
) -> Result<(String, Vec<Vec<u8>>), String> {
    let mut resources = String::new();
    let mut objects = Vec::new();
    for (index, gradient) in gradients.into_iter().enumerate() {
        let id = first + objects.len();
        resources.push_str(&format!("/GR{index} {id} 0 R\n"));
        let bbox = gradient.bounds.map(|v| v.to_string()).join(" ");
        let matrix = format!("{} cm", gradient.matrix.map(|v| v.to_string()).join(" "));
        let alpha = gradient.stops.iter().any(|s| s.color[3] != 1.);
        let shading = gradient.shading(false, work)?;
        let fields = format!(
            "/Type /XObject /Subtype /Form /BBox [{bbox}] /Resources << /Shading << /S {shading} >> {} >> {}",
            if alpha {
                format!(
                    "/ExtGState << /Alpha << /Type /ExtGState /SMask << /S /Luminosity /G {} 0 R >> >> >>",
                    id + 1
                )
            } else {
                String::new()
            },
            if alpha {
                "/Group << /S /Transparency /I true /CS /DeviceRGB >>"
            } else {
                ""
            }
        );
        let mut content = vec!["q".into()];
        if alpha {
            content.push("/Alpha gs".into());
        }
        content.extend([matrix.clone(), "/S sh".into(), "Q".into()]);
        objects.push(mask::stream(&fields, &content, work)?);
        if alpha {
            let shading = gradient.shading(true, work)?;
            objects.push(mask::stream(&format!("/Type /XObject /Subtype /Form /BBox [{bbox}] /Group << /S /Transparency /I true /CS /DeviceRGB >> /Resources << /Shading << /S {shading} >> >>"),&["q".into(),matrix,"/S sh".into(),"Q".into()],work)?);
        }
    }
    Ok((resources, objects))
}
