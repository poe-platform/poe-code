use super::*;
#[path = "data_geo_clip.rs"]
mod circle_clip;
#[path = "data_geo_seam.rs"]
mod seam_clip;
#[path = "data_geo_spherical.rs"]
mod spherical;
use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, PI};
#[cfg(test)]
mod tests {
    use super::*;
    use crate::data::fixtures::{json, runtime};
    fn parse(s: &str) -> Value {
        mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap()
    }
    #[test]
    fn geographic_projection_center_rotation_and_fit() {
        let mut b = Budget::new(100000, 10000);
        let c = RenderContext::default();
        let p = initialize_projection(
            &parse(r#"{"type":"equirectangular","scale":100,"translate":[0,0]}"#),
            &c,
            &mut b,
        )
        .unwrap();
        let q = p.project(90., 45.).unwrap();
        assert!((q[0] - PI * 50.).abs() < 1e-8);
        assert!((q[1] + PI * 25.).abs() < 1e-8);
        let p=initialize_projection(&parse(r#"{"type":"identity","fit":{"type":"LineString","coordinates":[[0,0],[10,5]]},"size":[200,100]}"#),&c,&mut b).unwrap();
        assert_eq!(p.project(10., 5.), Some([200., 100.]));
        let p = initialize_projection(
            &parse(r#"{"type":"orthographic","scale":100,"translate":[0,0],"rotate":[90,0]}"#),
            &c,
            &mut b,
        )
        .unwrap();
        assert!(
            p.path(
                &runtime(&parse(r#"{"type":"Point","coordinates":[90,0]}"#)),
                &mut b
            )
            .unwrap()
            .is_empty()
        );
    }
    #[test]
    fn projection_fit_admission_and_retained_targets_match_reference() {
        let fixture = parse(include_str!("../test/projection-fit-reference.json"));
        let Value::Array(cases) = fixture.get("cases").unwrap() else {
            panic!()
        };
        let mut mismatches = Vec::new();
        let mut checked = 0;
        for case in cases {
            let spec = case.get("spec").unwrap();
            let mut budget = Budget::new(1_000_000, 10_000);
            let mut context =
                crate::prepare::prepare(spec, &Value::Null, &BTreeMap::new(), &mut budget).unwrap();
            let Value::Array(states) = case.get("states").unwrap() else {
                panic!()
            };
            for (index, state) in states.iter().enumerate() {
                if index > 0 {
                    let Value::Object(signals) = state.get("signals").unwrap() else {
                        panic!()
                    };
                    for (name, value) in signals {
                        context
                            .state
                            .as_ref()
                            .unwrap()
                            .borrow_mut()
                            .signals
                            .get_mut("$")
                            .unwrap()
                            .insert(
                                String::from_utf16_lossy(name),
                                R::from_value(value, &mut budget, 0).unwrap(),
                            );
                    }
                    crate::prepare::refresh(&mut context, spec, &mut budget).unwrap();
                }
                let expected = state.get("expected").unwrap();
                let mut matches = context.data("line").unwrap()[0].field("path").text()
                    == text(expected.get("path").unwrap());
                for name in ["start", "end", "bounds"] {
                    for row in 0..if name == "bounds" { 2 } else { 1 } {
                        let actual = if name == "bounds" {
                            context.signals[name].field(&row.to_string())
                        } else {
                            context.signals[name].clone()
                        };
                        let expected = if name == "bounds" {
                            field(expected, &format!("bounds[{row}]"))
                        } else {
                            field(expected, name)
                        };
                        let Value::Array(expected) = expected else {
                            panic!()
                        };
                        for (column, value) in expected.iter().enumerate() {
                            let actual = actual.field(&column.to_string()).number();
                            matches &= if value.get("value") == Some(&string("NaN")) {
                                actual.is_nan()
                            } else {
                                (actual - number(value)).abs() < 1e-8
                            };
                        }
                    }
                }
                checked += 1;
                if !matches {
                    mismatches.push(format!(
                        "{} / {}",
                        text(get(case, "name")),
                        text(get(state, "name"))
                    ));
                }
            }
        }
        assert_eq!(checked, 20);
        assert!(
            mismatches.is_empty(),
            "projection fit mismatches: {mismatches:?}"
        );
    }

    #[test]
    fn geographic_transforms_emit_paths_coordinates_and_signal() {
        let mut b = Budget::new(100000, 10000);
        let mut c = RenderContext::default();
        c.projections.insert(
            "p".into(),
            initialize_projection(&parse(r#"{"type":"identity"}"#), &c, &mut b).unwrap(),
        );
        let rows = crate::data::fixtures::transform(
            vec![parse(r#"{"lon":3,"lat":4}"#)],
            &[
                parse(r#"{"type":"geopoint","projection":"p","fields":["lon","lat"]}"#),
                parse(r#"{"type":"geojson","fields":["lon","lat"],"signal":"g"}"#),
            ],
            &mut c,
            &mut b,
        )
        .unwrap();
        assert_eq!(field(&rows[0], "x"), Value::Number(3.));
        assert_eq!(
            field(
                &json(c.signals.get("g").unwrap()),
                "features[0].geometry.coordinates"
            ),
            parse("[[3,4]]")
        );
        let rows = crate::data::fixtures::transform(
            vec![parse(
                r#"{"type":"LineString","coordinates":[[0,0],[10,20]]}"#,
            )],
            &[parse(r#"{"type":"geopath","projection":"p"}"#)],
            &mut c,
            &mut b,
        )
        .unwrap();
        assert_eq!(field(&rows[0], "path"), string("M0,0L10,20"));
    }

    #[test]
    fn projection_line_clipping_precedes_resampling() {
        let Value::Array(cases) =
            parse(include_str!("../test/projection-line-clip-reference.json"))
        else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let mut budget = Budget::new(1_000_000, 10_000);
            let projection = Projection::new(case.get("projection").unwrap()).unwrap();
            let geometry = runtime(case.get("geometry").unwrap());
            let actual = projection.path(&geometry, &mut budget).unwrap();
            // This internal string API represents an empty path with no bytes.
            let expected = case
                .get("path")
                .filter(|v| !matches!(v, Value::Null))
                .map(text)
                .unwrap_or_default();
            if actual != expected {
                failures.push(format!(
                    "{}: {actual:?} != {expected:?}",
                    text(case.get("name").unwrap())
                ));
            }
            let mut bounds = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            projection
                .projected_lines(&geometry, &mut budget, &mut |points, _, _, _| {
                    for point in points {
                        bounds[0] = bounds[0].min(point[0]);
                        bounds[1] = bounds[1].min(point[1]);
                        bounds[2] = bounds[2].max(point[0]);
                        bounds[3] = bounds[3].max(point[1]);
                    }
                    Ok(())
                })
                .unwrap();
            for (i, actual) in bounds.iter().enumerate() {
                let expected = field(&case, &format!("bounds[{}][{}]", i / 2, i % 2));
                let expected = if let Some(value) = expected.get("value") {
                    text(value).parse::<f64>().unwrap()
                } else {
                    number(&expected)
                };
                assert!(
                    actual == &expected || (actual - expected).abs() < 1e-8,
                    "{} bounds {i}: {actual} != {expected}",
                    text(case.get("name").unwrap())
                );
            }
        }
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    }

    #[test]
    fn projection_precision_uses_squared_tolerance() {
        let Value::Array(cases) =
            parse(include_str!("../test/projection-precision-reference.json"))
        else {
            panic!()
        };
        let mut failures = Vec::new();
        for case in cases {
            let projection = Projection::new(get(&case, "projection")).unwrap();
            let actual = projection
                .path(
                    &runtime(get(&case, "geometry")),
                    &mut Budget::new(1_000_000, 10_000),
                )
                .unwrap();
            if actual != text(get(&case, "path")) {
                failures.push(text(get(&case, "name")));
            }
        }
        assert!(failures.is_empty(), "{}", failures.join(", "));
    }

    #[test]
    fn geopath_empty_output_is_null() {
        let Value::Array(cases) =
            parse(include_str!("../test/projection-line-clip-reference.json"))
        else {
            panic!()
        };
        for case in cases {
            if case.get("path") != Some(&Value::Null) && text(get(&case, "name")) != "visible" {
                continue;
            }
            let mut context = RenderContext::default();
            context.projections.insert(
                "p".into(),
                Projection::new(get(&case, "projection")).unwrap(),
            );
            let rows = crate::data::transform(
                vec![runtime(get(&case, "geometry"))],
                &[parse(r#"{"type":"geopath","projection":"p"}"#)],
                &mut context,
                &mut Budget::new(100_000, 10_000),
            )
            .unwrap();
            assert_eq!(
                rows[0].field("path"),
                runtime(get(&case, "path")),
                "{}",
                text(get(&case, "name"))
            );
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Projection {
    kind: String,
    scale: f64,
    translate: [f64; 2],
    center: [f64; 2],
    rotate: [f64; 3],
    parallels: [f64; 2],
    clip_angle: f64,
    clip_extent: Option<[f64; 4]>,
    reflect: [f64; 2],
    angle: f64,
    precision: f64,
    point_radius: f64,
}
fn pair(v: Option<&Value>, default: [f64; 2]) -> [f64; 2] {
    if let Some(Value::Array(v)) = v {
        [
            v.first().map(number).unwrap_or(default[0]),
            v.get(1).map(number).unwrap_or(default[1]),
        ]
    } else {
        default
    }
}
fn rect(v: &Value) -> Option<[f64; 4]> {
    if let Value::Array(v) = v
        && v.len() == 2
    {
        let a = pair(v.first(), [0., 0.]);
        let b = pair(v.get(1), [0., 0.]);
        return Some([a[0], a[1], b[0], b[1]]);
    }
    None
}
fn parameter(spec: &Value, name: &str, default: f64) -> f64 {
    spec.get(name).map(number).unwrap_or(default)
}
pub fn initialize_projection(
    spec: &Value,
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Projection> {
    let spec = resolve(spec, context, budget, 0)?;
    let mut projection = Projection::new(&spec)?;
    if let Some(fit) = spec.get("fit")
        && (spec.get("size").is_some() || spec.get("extent").is_some())
    {
        let fit = if let Value::Array(values) = fit {
            object([
                ("type".into(), string("GeometryCollection")),
                ("geometries".into(), Value::Array(values.clone())),
            ])
        } else {
            fit.clone()
        };
        let extent = if let Some(extent) = spec.get("extent") {
            rect(extent).ok_or("Invalid projection fit extent")?
        } else {
            let size = pair(spec.get("size"), [context.width, context.height]);
            [0., 0., size[0], size[1]]
        };
        projection.fit(&R::from_value(&fit, budget, 0)?, extent, budget)?;
    }
    Ok(projection)
}
impl Projection {
    pub fn new(spec: &Value) -> Result<Self> {
        let kind = spec
            .get("type")
            .map(text)
            .unwrap_or("mercator".into())
            .to_lowercase();
        let (scale, center, rotate, parallels, clip_angle) = match kind.as_str() {
            "identity" => (1., [0., 0.], [0., 0., 0.], [0., 60.], 0.),
            "albers" | "albersusa" => (1070., [-0.6, 38.7], [96., 0., 0.], [29.5, 45.5], 0.),
            "azimuthalequalarea" => (124.75, [0., 0.], [0., 0., 0.], [0., 60.], 179.999),
            "azimuthalequidistant" => (79.4188, [0., 0.], [0., 0., 0.], [0., 60.], 179.999),
            "conicconformal" => (109.5, [0., 0.], [0., 0., 0.], [30., 30.], 0.),
            "conicequalarea" => (155.424, [0., 33.6442], [0., 0., 0.], [0., 60.], 0.),
            "conicequidistant" => (131.154, [0., 13.9389], [0., 0., 0.], [0., 60.], 0.),
            "equalearth" => (177.158, [0., 0.], [0., 0., 0.], [0., 60.], 0.),
            "equirectangular" => (152.63, [0., 0.], [0., 0., 0.], [0., 60.], 0.),
            "gnomonic" => (144.049, [0., 0.], [0., 0., 0.], [0., 60.], 60.),
            "mercator" => (961. / (2. * PI), [0., 0.], [0., 0., 0.], [0., 60.], 0.),
            "mollweide" => (169.529, [0., 0.], [0., 0., 0.], [0., 60.], 0.),
            "naturalearth1" => (175.295, [0., 0.], [0., 0., 0.], [0., 60.], 0.),
            "orthographic" => (249.5, [0., 0.], [0., 0., 0.], [0., 60.], 90.000001),
            "stereographic" => (250., [0., 0.], [0., 0., 0.], [0., 60.], 142.),
            "transversemercator" => (159.155, [0., 0.], [0., 0., 0.], [0., 60.], 0.),
            _ => return Err(format!("Unsupported Vega projection: {kind}")),
        };
        let mut rotation = rotate;
        if kind != "albersusa"
            && let Some(Value::Array(values)) = spec.get("rotate")
        {
            for (i, v) in values.iter().take(3).enumerate() {
                rotation[i] = number(v);
            }
        }
        let translate = if kind == "identity" {
            [0., 0.]
        } else {
            [480., 250.]
        };
        let p = Self {
            kind: kind.clone(),
            scale: parameter(spec, "scale", scale),
            translate: pair(spec.get("translate"), translate),
            center: if kind == "albersusa" {
                center
            } else {
                pair(spec.get("center"), center)
            },
            rotate: rotation,
            parallels: pair(spec.get("parallels"), parallels),
            clip_angle: parameter(spec, "clipAngle", clip_angle),
            clip_extent: spec.get("clipExtent").and_then(rect),
            reflect: [
                if kind != "albersusa" && truthy(get(spec, "reflectX")) {
                    -1.
                } else {
                    1.
                },
                if kind != "albersusa" && truthy(get(spec, "reflectY")) {
                    -1.
                } else {
                    1.
                },
            ],
            angle: parameter(spec, "angle", 0.).to_radians(),
            precision: parameter(spec, "precision", 0.5f64.sqrt()),
            point_radius: parameter(spec, "pointRadius", 4.5),
        };
        if !p.scale.is_finite()
            || p.scale < 0.
            || p.translate
                .iter()
                .chain(p.center.iter())
                .chain(p.rotate.iter())
                .chain(p.parallels.iter())
                .any(|v| !v.is_finite())
        {
            return Err("Invalid projection parameters".into());
        }
        Ok(p)
    }
    fn spherical(&self, lon: f64, lat: f64) -> [f64; 2] {
        let lambda = (lon + self.rotate[0]).to_radians();
        let phi = lat.to_radians();
        let (sl, cl) = lambda.sin_cos();
        let (sp, cp) = phi.sin_cos();
        let (sd, cd) = self.rotate[1].to_radians().sin_cos();
        let (sg, cg) = self.rotate[2].to_radians().sin_cos();
        let x = cp * cl;
        let y = cp * sl;
        let z = sp;
        let xx = x * cd - z * sd;
        let zz = x * sd + z * cd;
        [
            (y * cg - zz * sg).atan2(xx),
            (zz * cg + y * sg).clamp(-1., 1.).asin(),
        ]
    }
    fn raw(&self, lambda: f64, phi: f64) -> [f64; 2] {
        let sin = phi.sin();
        let cos = phi.cos();
        let longitude = lambda.cos();
        let a = self.parallels[0].to_radians();
        let b = self.parallels[1].to_radians();
        match self.kind.as_str() {
            "mercator" => [
                lambda,
                (FRAC_PI_4 + phi.clamp(-FRAC_PI_2 + 1e-10, FRAC_PI_2 - 1e-10) / 2.)
                    .tan()
                    .ln(),
            ],
            "transversemercator" => {
                let x = cos * lambda.sin();
                [0.5 * ((1. + x) / (1. - x)).ln(), phi.tan().atan2(longitude)]
            }
            "orthographic" => [cos * lambda.sin(), sin],
            "gnomonic" => [lambda.tan(), phi.tan() / longitude],
            "stereographic" | "azimuthalequalarea" | "azimuthalequidistant" => {
                let dot = cos * longitude;
                let k = match self.kind.as_str() {
                    "stereographic" => 1. / (1. + dot),
                    "azimuthalequalarea" => (2. / (1. + dot)).sqrt(),
                    _ => {
                        let distance = dot.clamp(-1., 1.).acos();
                        if distance.abs() < 1e-12 {
                            1.
                        } else {
                            distance / distance.sin()
                        }
                    }
                };
                [k * cos * lambda.sin(), k * sin]
            }
            "albers" | "albersusa" | "conicequalarea" => {
                let n = (a.sin() + b.sin()) / 2.;
                if n.abs() < 1e-10 {
                    let k = a.cos();
                    return [lambda * k, sin / k];
                }
                let c = a.cos().powi(2) + 2. * n * a.sin();
                let r = (c - 2. * n * sin).max(0.).sqrt() / n;
                [
                    r * (n * lambda).sin(),
                    c.sqrt() / n - r * (n * lambda).cos(),
                ]
            }
            "conicconformal" => {
                let n = if (a - b).abs() < 1e-10 {
                    a.sin()
                } else {
                    (a.cos() / b.cos()).ln()
                        / ((FRAC_PI_4 + b / 2.).tan() / (FRAC_PI_4 + a / 2.).tan()).ln()
                };
                if n.abs() < 1e-10 {
                    return [lambda, (FRAC_PI_4 + phi / 2.).tan().ln()];
                }
                let f = a.cos() * (FRAC_PI_4 + a / 2.).tan().powf(n) / n;
                let r = f
                    / (FRAC_PI_4 + phi.clamp(-FRAC_PI_2 + 1e-10, FRAC_PI_2 - 1e-10) / 2.)
                        .tan()
                        .powf(n);
                [r * (n * lambda).sin(), f - r * (n * lambda).cos()]
            }
            "conicequidistant" => {
                let n = if (a - b).abs() < 1e-10 {
                    a.sin()
                } else {
                    (a.cos() - b.cos()) / (b - a)
                };
                if n.abs() < 1e-10 {
                    return [lambda, phi];
                }
                let g = a.cos() / n + a;
                let r = g - phi;
                [r * (n * lambda).sin(), g - r * (n * lambda).cos()]
            }
            "mollweide" => {
                let target = PI * sin;
                let mut t = phi;
                for _ in 0..20 {
                    let denominator = 2. + 2. * (2. * t).cos();
                    if denominator.abs() < 1e-12 {
                        break;
                    }
                    let delta = (2. * t + (2. * t).sin() - target) / denominator;
                    t -= delta;
                    if delta.abs() < 1e-12 {
                        break;
                    }
                }
                [
                    2. * 2f64.sqrt() / PI * lambda * t.cos(),
                    2f64.sqrt() * t.sin(),
                ]
            }
            "equalearth" => {
                let t = (3f64.sqrt() / 2. * sin).asin();
                let t2 = t * t;
                let t6 = t2 * t2 * t2;
                let denominator = 3f64.sqrt()
                    * (1.340264
                        + 3. * (-0.081106) * t2
                        + t6 * (7. * 0.000893 + 9. * 0.003796 * t2));
                [
                    2. * lambda * t.cos() / denominator,
                    t * (1.340264 - 0.081106 * t2 + t6 * (0.000893 + 0.003796 * t2)),
                ]
            }
            "naturalearth1" => {
                let p2 = phi * phi;
                let p4 = p2 * p2;
                [
                    lambda
                        * (0.8707 - 0.131979 * p2
                            + p4 * (-0.013791 + p4 * (0.003971 * p2 - 0.001529 * p4))),
                    phi * (1.007226
                        + p2 * (0.015085 + p4 * (-0.044475 + 0.028874 * p2 - 0.005916 * p4))),
                ]
            }
            _ => [lambda, phi],
        }
    }
    pub fn project(&self, lon: f64, lat: f64) -> Option<[f64; 2]> {
        if !lon.is_finite() || !lat.is_finite() {
            return None;
        }
        if self.kind == "albersusa" {
            let mut p = self.clone();
            p.kind = "albers".into();
            if lat > 50. && lon < -130. {
                p.rotate = [154., 0., 0.];
                p.center = [-2., 58.5];
                p.parallels = [55., 65.];
                p.scale *= 0.35;
                p.translate = [
                    self.translate[0] - 0.307 * self.scale,
                    self.translate[1] + 0.201 * self.scale,
                ];
            } else if lat < 25. && lon < -130. {
                p.rotate = [157., 0., 0.];
                p.center = [-3., 19.9];
                p.parallels = [8., 18.];
                p.translate = [
                    self.translate[0] - 0.205 * self.scale,
                    self.translate[1] + 0.212 * self.scale,
                ];
            } else if !(-125. ..=-66.).contains(&lon) || !(24. ..=50.).contains(&lat) {
                return None;
            }
            return p.project(lon, lat);
        }
        let (p, center) = if self.kind == "identity" {
            ([lon, lat], [0., 0.])
        } else {
            let s = self.spherical(lon, lat);
            (
                self.raw(s[0], s[1]),
                if self.kind == "transversemercator" {
                    [
                        (FRAC_PI_4 + self.center[0].to_radians() / 2.).tan().ln(),
                        self.center[1].to_radians(),
                    ]
                } else {
                    self.raw(self.center[0].to_radians(), self.center[1].to_radians())
                },
            )
        };
        let x = (p[0] - center[0]) * self.scale * self.reflect[0];
        let y = (p[1] - center[1])
            * self.scale
            * self.reflect[1]
            * if self.kind == "identity" { 1. } else { -1. };
        let (sin, cos) = self.angle.sin_cos();
        let result = [
            self.translate[0] + cos * x + sin * y,
            self.translate[1] + cos * y - sin * x,
        ];
        if result.iter().all(|v| v.is_finite()) {
            Some(result)
        } else {
            None
        }
    }
    fn visible(&self, lon: f64, lat: f64) -> bool {
        if self.kind == "identity" || self.clip_angle <= 0. {
            return true;
        }
        let p = self.spherical(lon, lat);
        p[1].cos() * p[0].cos() + 1e-12 >= self.clip_angle.to_radians().cos()
    }
    pub fn fit(&mut self, geometry: &R, extent: [f64; 4], budget: &mut Budget) -> Result<()> {
        let old_clip = self.clip_extent.take();
        let base_scale = if self.kind == "identity" { 1. } else { 150. };
        self.scale = base_scale;
        self.translate = [0., 0.];
        let mut bounds = [
            f64::INFINITY,
            f64::INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
        ];
        self.projected_lines(geometry, budget, &mut |line, _, _, budget| {
            budget.charge(line.len())?;
            for p in line {
                bounds[0] = bounds[0].min(p[0]);
                bounds[1] = bounds[1].min(p[1]);
                bounds[2] = bounds[2].max(p[0]);
                bounds[3] = bounds[3].max(p[1]);
            }
            Ok(())
        })?;
        if bounds.iter().all(|v| v.is_finite()) {
            let width = bounds[2] - bounds[0];
            let height = bounds[3] - bounds[1];
            let sx = if width > 0. {
                (extent[2] - extent[0]) / width
            } else {
                f64::INFINITY
            };
            let sy = if height > 0. {
                (extent[3] - extent[1]) / height
            } else {
                f64::INFINITY
            };
            let scale = sx.min(sy);
            let scale = if scale.is_finite() { scale } else { 1. };
            self.scale = base_scale * scale;
            self.translate = [
                (extent[0] + extent[2] - scale * (bounds[0] + bounds[2])) / 2.,
                (extent[1] + extent[3] - scale * (bounds[1] + bounds[3])) / 2.,
            ];
        }
        self.clip_extent = old_clip;
        Ok(())
    }
    fn visit_lines<F: FnMut(&[[f64; 2]], bool, bool, &mut Budget) -> Result<()>>(
        &self,
        geometry: &R,
        budget: &mut Budget,
        depth: usize,
        visit: &mut F,
    ) -> Result<()> {
        budget.charge(1)?;
        if depth > 128 {
            return Err("GeoJSON nesting limit exceeded".into());
        }
        if matches!(geometry, R::Null | R::Undefined) {
            return Ok(());
        }
        let kind = geometry.field("type").text();
        let coordinates = &geometry.field("coordinates");
        let line = |v: &R| -> Vec<[f64; 2]> {
            if let R::Array(points) = v {
                let points = points.borrow();
                points
                    .values
                    .iter()
                    .filter_map(|p| {
                        if let R::Array(v) = p {
                            let v = v.borrow();
                            if v.values.len() >= 2 {
                                Some([v.values[0].number(), v.values[1].number()])
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    })
                    .collect()
            } else {
                vec![]
            }
        };
        match kind.as_str() {
            "Feature" => self.visit_lines(&geometry.field("geometry"), budget, depth + 1, visit)?,
            "FeatureCollection" | "GeometryCollection" => {
                let field = if kind == "FeatureCollection" {
                    "features"
                } else {
                    "geometries"
                };
                if let R::Array(values) = geometry.field(field) {
                    for value in values.borrow().values.iter() {
                        self.visit_lines(value, budget, depth + 1, visit)?;
                    }
                }
            }
            "Point" => {
                visit(
                    &[[
                        coordinates.get("0").map_or(f64::NAN, |v| v.number()),
                        coordinates.get("1").map_or(f64::NAN, |v| v.number()),
                    ]],
                    false,
                    true,
                    budget,
                )?;
            }
            "MultiPoint" => {
                for p in line(coordinates) {
                    visit(&[p], false, true, budget)?;
                }
            }
            "LineString" => visit(&line(coordinates), false, false, budget)?,
            "MultiLineString" | "Polygon" => {
                if let R::Array(lines) = coordinates {
                    for value in lines.borrow().values.iter() {
                        visit(&line(value), kind == "Polygon", false, budget)?;
                    }
                }
            }
            "MultiPolygon" => {
                if let R::Array(polygons) = coordinates {
                    for polygon in polygons.borrow().values.iter() {
                        if let R::Array(lines) = polygon {
                            for value in lines.borrow().values.iter() {
                                visit(&line(value), true, false, budget)?;
                            }
                        }
                    }
                }
            }
            "Sphere" => {
                let mut boundary = Vec::new();
                if self.clip_angle > 0. {
                    let r = self.clip_angle.min(179.999).to_radians();
                    for i in 0..=180 {
                        let t = PI + i as f64 * 2. * PI / 180.;
                        let lambda = (r.sin() * t.sin()).atan2(r.cos());
                        let phi = (r.sin() * t.cos()).asin();
                        boundary.push(self.unrotate(lambda, phi));
                    }
                } else {
                    let edge = 180. - 1e-10;
                    for point in [
                        [-edge, 90.],
                        [0., 90.],
                        [edge, 90.],
                        [edge, -90.],
                        [0., -90.],
                        [-edge, -90.],
                        [-edge, 90.],
                    ] {
                        boundary.push(if self.rotate == [0., 0., 0.] {
                            point
                        } else {
                            self.unrotate(point[0].to_radians(), point[1].to_radians())
                        });
                    }
                }
                visit(&boundary, true, false, budget)?;
            }
            "null" => {}
            _ => return Err(format!("Unsupported GeoJSON type: {kind}")),
        }
        Ok(())
    }
    fn unrotate(&self, lambda: f64, phi: f64) -> [f64; 2] {
        let x = phi.cos() * lambda.cos();
        let y = phi.cos() * lambda.sin();
        let z = phi.sin();
        let (sg, cg) = self.rotate[2].to_radians().sin_cos();
        let yy = y * cg + z * sg;
        let zz = z * cg - y * sg;
        let (sd, cd) = self.rotate[1].to_radians().sin_cos();
        [
            (yy.atan2(x * cd + zz * sd).to_degrees() - self.rotate[0] + 180.).rem_euclid(360.)
                - 180.,
            (zz * cd - x * sd).clamp(-1., 1.).asin().to_degrees(),
        ]
    }
    fn antimeridian(&self, line: &[[f64; 2]], budget: &mut Budget) -> Result<Vec<[f64; 2]>> {
        if self.kind == "identity" || self.clip_angle > 0. || line.is_empty() {
            return Ok(line.to_vec());
        }
        let mut output = vec![line[0]];
        for pair in line.windows(2) {
            budget.charge(1)?;
            let a = self.spherical(pair[0][0], pair[0][1]);
            let b = self.spherical(pair[1][0], pair[1][1]);
            if (a[0] - b[0]).abs() > PI {
                let numerator =
                    a[1].cos() * a[0].sin() * b[1].sin() - a[1].sin() * b[1].cos() * b[0].sin();
                let denominator = a[1].cos() * b[1].cos() * (b[0] - a[0]).sin();
                let latitude = (numerator / denominator).atan();
                let edge = (PI - 1e-12) * a[0].signum();
                output.push(self.unrotate(edge, latitude));
                output.push(self.unrotate(-edge, latitude));
            }
            output.push(pair[1]);
        }
        Ok(output)
    }
    fn sample_line(&self, line: &[[f64; 2]], budget: &mut Budget) -> Result<Vec<[f64; 2]>> {
        let tolerance = self.precision * self.precision;
        if self.kind == "identity" || line.len() < 2 || tolerance == 0. {
            budget.charge(line.len())?;
            return Ok(line.to_vec());
        }
        let mut result = vec![line[0]];
        for pair in line.windows(2) {
            let mut pending = vec![(pair[0], pair[1], 0)];
            while let Some((a, b, depth)) = pending.pop() {
                budget.charge(1)?;
                let m = midpoint(a, b);
                let dot = (a[0] - b[0]).to_radians().cos()
                    * a[1].to_radians().cos()
                    * b[1].to_radians().cos()
                    + a[1].to_radians().sin() * b[1].to_radians().sin();
                let refine = match (
                    self.project(a[0], a[1]),
                    self.project(b[0], b[1]),
                    self.project(m[0], m[1]),
                ) {
                    (Some(a), Some(b), Some(m)) => {
                        let dx = b[0] - a[0];
                        let dy = b[1] - a[1];
                        let distance = dx * dx + dy * dy;
                        let mx = m[0] - a[0];
                        let my = m[1] - a[1];
                        distance > 4. * tolerance
                            && ((mx * dy - my * dx).powi(2) / distance > tolerance
                                || ((mx * dx + my * dy) / distance - 0.5).abs() > 0.3
                                || dot < (PI / 6.).cos())
                    }
                    _ => false,
                };
                if depth < 16
                    && refine
                    && !(dot > 1. - 1e-12
                        && (self.spherical(a[0], a[1])[0] - self.spherical(b[0], b[1])[0]).abs()
                            > PI)
                {
                    pending.push((m, b, depth + 1));
                    pending.push((a, m, depth + 1));
                } else {
                    budget.items(result.len() + 1)?;
                    result.push(b);
                }
            }
        }
        Ok(result)
    }
    fn projected_lines(
        &self,
        geometry: &R,
        budget: &mut Budget,
        emit: &mut impl FnMut(&[[f64; 2]], bool, bool, &mut Budget) -> Result<()>,
    ) -> Result<()> {
        let clip_extent = if matches!(self.kind.as_str(), "mercator" | "transversemercator") {
            let origin = self.unrotate(0., 0.);
            let center = self.project(origin[0], origin[1]).unwrap_or(self.translate);
            let radius = PI * self.scale;
            let world = [
                center[0] - radius,
                center[1] - radius,
                center[0] + radius,
                center[1] + radius,
            ];
            Some(match self.clip_extent {
                None => world,
                Some(mut extent) => {
                    let axis = usize::from(self.kind == "transversemercator");
                    extent[axis] = extent[axis].max(world[axis]);
                    extent[axis + 2] = extent[axis + 2].min(world[axis + 2]);
                    extent
                }
            })
        } else {
            self.clip_extent
        };
        let mut process = |line: &[[f64; 2]],
                           closed: bool,
                           point: bool,
                           sphere: bool,
                           prepared: bool,
                           budget: &mut Budget|
         -> Result<()> {
            let clipped = if sphere || prepared {
                line.to_vec()
            } else {
                self.antimeridian(line, budget)?
            };
            let points = self.sample_line(&clipped, budget)?;
            if point {
                if let Some(&p) = points.first()
                    && self.visible(p[0], p[1])
                    && let Some(p) = self.project(p[0], p[1])
                    && clip_extent.is_none_or(|e| {
                        p[0] >= e[0] && p[0] <= e[2] && p[1] >= e[1] && p[1] <= e[3]
                    })
                {
                    emit(&[p], false, true, budget)?;
                }
                return Ok(());
            }
            let mut segment = Vec::new();
            let mut flush =
                |segment: &mut Vec<[f64; 2]>, close: bool, budget: &mut Budget| -> Result<()> {
                    if segment.is_empty() {
                        return Ok(());
                    }
                    if close {
                        let mut polygon = if let Some(extent) = clip_extent {
                            clip_polygon(segment, extent)
                        } else {
                            std::mem::take(segment)
                        };
                        if !sphere && polygon.len() > 1 && polygon.first() == polygon.last() {
                            polygon.pop();
                        }
                        if !polygon.is_empty() {
                            emit(&polygon, true, false, budget)?;
                        }
                    } else {
                        if prepared
                            && segment.len() == 1
                            && clip_extent.is_none_or(|e| {
                                segment[0][0] >= e[0]
                                    && segment[0][0] <= e[2]
                                    && segment[0][1] >= e[1]
                                    && segment[0][1] <= e[3]
                            })
                        {
                            emit(segment, false, false, budget)?;
                        }
                        let mut clipped = Vec::new();
                        for pair in segment.windows(2) {
                            budget.charge(1)?;
                            if let Some((a, b)) = clip_segment(pair[0], pair[1], clip_extent) {
                                if clipped.last().is_some_and(|previous| *previous != a) {
                                    emit(&clipped, false, false, budget)?;
                                    clipped.clear();
                                }
                                if clipped.is_empty() {
                                    clipped.push(a);
                                }
                                clipped.push(b);
                            } else if !clipped.is_empty() {
                                emit(&clipped, false, false, budget)?;
                                clipped.clear();
                            }
                        }
                        if !clipped.is_empty() {
                            emit(&clipped, false, false, budget)?;
                        }
                    }
                    segment.clear();
                    Ok(())
                };
            let mut previous: Option<[f64; 2]> = None;
            for p in points {
                budget.charge(1)?;
                let visible = self.visible(p[0], p[1]);
                if let Some(prev) = previous {
                    let before = self.visible(prev[0], prev[1]);
                    if before != visible {
                        let mut a = prev;
                        let mut b = p;
                        for _ in 0..32 {
                            budget.charge(1)?;
                            let m = midpoint(a, b);
                            if self.visible(m[0], m[1]) == before {
                                a = m
                            } else {
                                b = m
                            }
                        }
                        let m = midpoint(a, b);
                        if let Some(projected) = self.project(m[0], m[1]) {
                            segment.push(projected);
                        }
                        if !visible {
                            flush(&mut segment, closed, budget)?;
                        }
                    }
                    if !sphere && !prepared && self.kind != "identity" && self.clip_angle <= 0. {
                        let a = self.spherical(prev[0], prev[1]);
                        let b = self.spherical(p[0], p[1]);
                        if (a[0] - b[0]).abs() > PI {
                            flush(&mut segment, closed, budget)?;
                        }
                    }
                }
                if visible && let Some(projected) = self.project(p[0], p[1]) {
                    segment.push(projected);
                }
                previous = Some(p);
            }
            flush(&mut segment, closed, budget)?;
            Ok(())
        };
        let mut pending = vec![(geometry.clone(), 0usize)];
        while let Some((geometry, depth)) = pending.pop() {
            budget.charge(1)?;
            if depth > 128 {
                return Err("GeoJSON nesting limit exceeded".into());
            }
            let kind = geometry.field("type").text();
            match kind.as_str() {
                "Feature" => pending.push((geometry.field("geometry"), depth + 1)),
                "FeatureCollection" | "GeometryCollection" => {
                    let children = geometry.field(if kind == "FeatureCollection" {
                        "features"
                    } else {
                        "geometries"
                    });
                    if let Some(children) = children.as_array() {
                        pending.extend(children.iter().rev().cloned().map(|g| (g, depth + 1)));
                    }
                }
                "Polygon" if self.clip_angle > 0. => {
                    for ring in circle_clip::polygon(self, &geometry.field("coordinates"), budget)?
                    {
                        process(&ring, true, false, false, true, budget)?;
                    }
                }
                "MultiPolygon" if self.clip_angle > 0. => {
                    if let Some(polygons) = geometry.field("coordinates").as_array() {
                        for polygon in polygons.iter() {
                            for ring in circle_clip::polygon(self, polygon, budget)? {
                                process(&ring, true, false, false, true, budget)?;
                            }
                        }
                    }
                }
                "Polygon" if self.kind != "identity" => {
                    for ring in seam_clip::polygon(self, &geometry.field("coordinates"), budget)? {
                        process(&ring, true, false, false, true, budget)?;
                    }
                }
                "MultiPolygon" if self.kind != "identity" => {
                    if let Some(polygons) = geometry.field("coordinates").as_array() {
                        for polygon in polygons.iter() {
                            for ring in seam_clip::polygon(self, polygon, budget)? {
                                process(&ring, true, false, false, true, budget)?;
                            }
                        }
                    }
                }
                _ => self.visit_lines(
                    &geometry,
                    budget,
                    depth,
                    &mut |line, closed, point, budget| {
                        if !closed
                            && !point
                            && kind != "Sphere"
                            && self.kind != "identity"
                            && self.clip_angle > 0.
                        {
                            for segment in circle_clip::line(self, line, budget)? {
                                process(&segment, false, false, false, true, budget)?;
                            }
                            Ok(())
                        } else {
                            process(line, closed, point, kind == "Sphere", false, budget)
                        }
                    },
                )?,
            }
        }
        Ok(())
    }

    pub fn path(&self, geometry: &R, budget: &mut Budget) -> Result<String> {
        let mut path = String::new();
        self.projected_lines(geometry, budget, &mut |points, closed, point, budget| {
            if point {
                let p = points[0];
                let r = self.point_radius;
                path.push_str(&format!(
                    "M{},{}m0,{}a{},{} 0 1,1 0,{}a{},{} 0 1,1 0,{}z",
                    fmt(p[0]),
                    fmt(p[1]),
                    fmt(r),
                    fmt(r),
                    fmt(r),
                    fmt(-2. * r),
                    fmt(r),
                    fmt(r),
                    fmt(2. * r)
                ));
            } else {
                budget.charge(points.len())?;
                for (i, p) in points.iter().enumerate() {
                    path.push_str(&format!(
                        "{}{},{}",
                        if i == 0 { 'M' } else { 'L' },
                        fmt(p[0]),
                        fmt(p[1])
                    ));
                }
                if closed {
                    path.push('Z');
                }
            }
            Ok(())
        })?;
        budget.charge(path.len())?;
        Ok(path)
    }
}
fn fmt(value: f64) -> String {
    let value = (value * 1000.).round() / 1000.;
    if value == 0. {
        "0".into()
    } else {
        value.to_string()
    }
}
fn midpoint(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    let to_xyz = |p: [f64; 2]| {
        let lon = p[0].to_radians();
        let lat = p[1].to_radians();
        [lat.cos() * lon.cos(), lat.cos() * lon.sin(), lat.sin()]
    };
    let a = to_xyz(a);
    let b = to_xyz(b);
    let x = a[0] + b[0];
    let y = a[1] + b[1];
    let z = a[2] + b[2];
    [y.atan2(x).to_degrees(), z.atan2(x.hypot(y)).to_degrees()]
}
fn clip_segment(
    a: [f64; 2],
    b: [f64; 2],
    extent: Option<[f64; 4]>,
) -> Option<([f64; 2], [f64; 2])> {
    let Some(e) = extent else {
        return Some((a, b));
    };
    let delta = [b[0] - a[0], b[1] - a[1]];
    let mut lo: f64 = 0.;
    let mut hi: f64 = 1.;
    for (p, q) in [
        (-delta[0], a[0] - e[0]),
        (delta[0], e[2] - a[0]),
        (-delta[1], a[1] - e[1]),
        (delta[1], e[3] - a[1]),
    ] {
        if p == 0. {
            if q < 0. {
                return None;
            }
        } else if p < 0. {
            lo = lo.max(q / p);
        } else {
            hi = hi.min(q / p);
        }
        if lo > hi {
            return None;
        }
    }
    Some((
        [a[0] + lo * delta[0], a[1] + lo * delta[1]],
        [a[0] + hi * delta[0], a[1] + hi * delta[1]],
    ))
}
fn clip_polygon(points: &[[f64; 2]], extent: [f64; 4]) -> Vec<[f64; 2]> {
    let mut polygon = points.to_vec();
    for (axis, bound, low) in [
        (0, extent[0], true),
        (0, extent[2], false),
        (1, extent[1], true),
        (1, extent[3], false),
    ] {
        let input = std::mem::take(&mut polygon);
        if input.is_empty() {
            break;
        }
        let mut a = input[input.len() - 1];
        for b in input {
            let inside = |p: [f64; 2]| {
                if low {
                    p[axis] >= bound
                } else {
                    p[axis] <= bound
                }
            };
            if inside(a) != inside(b) {
                let t = (bound - a[axis]) / (b[axis] - a[axis]);
                polygon.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
            }
            if inside(b) {
                polygon.push(b);
            }
            a = b;
        }
    }
    polygon
}

pub(super) fn transform(
    rows: &mut Vec<R>,
    op: &Value,
    kind: &str,
    context: &mut RenderContext,
    budget: &mut Budget,
) -> Result<()> {
    if kind == "geojson" {
        let fields = names(get(op, "fields"));
        let accessor = op.get("geojson").map(text);
        let mut features = Vec::new();
        let mut points = Vec::new();
        for row in rows.iter() {
            budget.charge(1)?;
            if let Some(accessor) = &accessor {
                features.push((row).field(accessor));
            } else if fields.is_empty() {
                features.push(row.clone());
            }
            if fields.len() == 2 {
                let x = (row).field(&fields[0]);
                let y = (row).field(&fields[1]);
                if x != R::Null && y != R::Null && x.number().is_finite() && y.number().is_finite()
                {
                    points.push(R::array(vec![R::Number(x.number()), R::Number(y.number())]));
                }
            }
        }
        if fields.len() == 2 {
            features.push(R::object([
                ("type".into(), R::string("Feature")),
                (
                    "geometry".into(),
                    R::object([
                        ("type".into(), R::string("MultiPoint")),
                        ("coordinates".into(), R::array(points)),
                    ]),
                ),
            ]));
        }
        let geometry = R::object([
            ("type".into(), R::string("FeatureCollection")),
            ("features".into(), R::array(features)),
        ]);
        if let Some(signal) = op.get("signal") {
            context.signals.insert(text(signal), geometry);
        }
        return Ok(());
    }
    if kind == "graticule" {
        let major = pair(op.get("stepMajor"), [90., 360.]);
        let minor = pair(op.get("stepMinor"), [10., 10.]);
        let common = op.get("step").map(|v| pair(Some(v), [10., 10.]));
        let major = common.unwrap_or(major);
        let minor = common.unwrap_or(minor);
        let default_major = [-180., -90. + 1e-6, 180., 90. - 1e-6];
        let default_minor = [-180., -80. - 1e-6, 180., 80. + 1e-6];
        let common = op.get("extent").and_then(rect);
        let major_extent = common
            .or_else(|| op.get("extentMajor").and_then(rect))
            .unwrap_or(default_major);
        let minor_extent = common
            .or_else(|| op.get("extentMinor").and_then(rect))
            .unwrap_or(default_minor);
        let precision = parameter(op, "precision", 2.5);
        if !precision.is_finite()
            || precision <= 0.
            || major
                .iter()
                .chain(minor.iter())
                .any(|v| !v.is_finite() || *v <= 0.)
        {
            return Err("Graticule steps and precision must be positive".into());
        }
        let mut lines = Vec::new();
        for (step, extent, is_minor) in [(major, major_extent, false), (minor, minor_extent, true)]
        {
            for axis in 0..2 {
                let count = ((extent[axis + 2] - extent[axis]) / step[axis])
                    .ceil()
                    .max(0.) as usize;
                budget.items(count)?;
                let start = (extent[axis] / step[axis]).ceil() * step[axis];
                for i in 0..count {
                    let coordinate = start + i as f64 * step[axis];
                    if coordinate >= extent[axis + 2] {
                        break;
                    }
                    if is_minor
                        && (coordinate / major[axis] - (coordinate / major[axis]).round()).abs()
                            < 1e-8
                    {
                        continue;
                    }
                    let other = 1 - axis;
                    let samples = ((extent[other + 2] - extent[other]) / precision)
                        .ceil()
                        .max(1.) as usize;
                    budget.items(samples + 1)?;
                    budget.charge(samples + 1)?;
                    let mut line = Vec::new();
                    for j in 0..=samples {
                        let mut p = [0.; 2];
                        p[axis] = coordinate;
                        p[other] = (extent[other] + j as f64 * precision).min(extent[other + 2]);
                        line.push(R::array(p.into_iter().map(R::Number).collect()));
                    }
                    lines.push(R::array(line));
                    budget.items(lines.len())?;
                }
            }
        }
        *rows = vec![R::object([
            ("type".into(), R::string("MultiLineString")),
            ("coordinates".into(), R::array(lines)),
        ])];
        return Ok(());
    }
    let default = Projection::new(&object([("type".into(), string("identity"))]))?;
    let mut projection = if let Some(name) = op.get("projection") {
        context
            .projections
            .get(&text(name))
            .ok_or_else(|| format!("Unknown projection: {}", text(name)))?
    } else {
        &default
    }
    .clone();
    let radius_expression = op
        .get("pointRadius")
        .and_then(|v| v.get("expr"))
        .map(|source| Expression::parse(&text(source), budget))
        .transpose()?;
    if radius_expression.is_none()
        && let Some(radius) = op.get("pointRadius")
    {
        projection.point_radius = number(radius);
    }

    let fields = names(get(op, "fields"));
    let output = as_names(
        op,
        if kind == "geopoint" {
            &["x", "y"]
        } else if kind == "geoshape" {
            &["shape"]
        } else {
            &["path"]
        },
    );
    for row in rows {
        budget.charge(1)?;
        if kind == "geopoint" {
            if fields.len() != 2 {
                return Err("Geopoint requires two coordinate fields".into());
            }
            let p = projection.project(
                ((row).field(&fields[0])).number(),
                ((row).field(&fields[1])).number(),
            );
            for i in 0..2 {
                (row).set_field(
                    output_name(&output, i)?,
                    p.map(|p| R::Number(p[i])).unwrap_or(R::Null),
                    budget,
                )?;
            }
        } else {
            let geometry = if let Some(field_name) = op.get("field") {
                (row).field(&text(field_name))
            } else if kind == "geoshape" && row.get("datum").is_some() {
                (row).field("datum")
            } else {
                row.clone()
            };
            if let Some(expression) = &radius_expression {
                let datum = if kind == "geoshape" {
                    row.get("datum").unwrap_or_else(|| row.clone())
                } else {
                    row.clone()
                };
                projection.point_radius = (expression.evaluate_runtime(
                    &variables(context, &datum, expression.dependencies()),
                    budget,
                    &|name, args, budget| context.call_runtime(name, args, budget),
                )?)
                .number();
            }
            if !projection.point_radius.is_finite() {
                return Err("Invalid geographic point radius".into());
            }
            let path = projection.path(&geometry, budget)?;
            let value = if kind == "geopath" && path.is_empty() {
                R::Null
            } else {
                R::string(&path)
            };
            (row).set_field(output_name(&output, 0)?, value, budget)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod recorded_projection_tests {
    use super::*;

    #[test]
    fn all_registered_projections_match_recorded_upstream_points() {
        let cases=mcp_protocol_rust::json::parse(br#"[{"spec":{"type":"albers"},"point":[-122,38],"value":[114.47271736342236,211.7251536741726]},{"spec":{"type":"albers","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[146.254250301515,100.057322380192]},{"spec":{"type":"albersusa"},"point":[-122,38],"value":[114.47271736342236,211.7251536741726]},{"spec":{"type":"albersusa","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[-34.161428283792304,-3.5770884416661204]},{"spec":{"type":"azimuthalequalarea"},"point":[-122,38],"value":[325.5134001249347,107.67533643749883]},{"spec":{"type":"azimuthalequalarea","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[151.9021202487063,49.20578864480997]},{"spec":{"type":"azimuthalequidistant"},"point":[-122,38],"value":[363.08850673770615,142.29234795379006]},{"spec":{"type":"azimuthalequidistant","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[173.2185972154696,62.167120205744766]},{"spec":{"type":"conicconformal"},"point":[-122,38],"value":[327.53673840357476,84.90574318036175]},{"spec":{"type":"conicconformal","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[156.08995896655864,88.97426343178643]},{"spec":{"type":"conicequalarea"},"point":[-122,38],"value":[284.58702363732584,139.29788040878603]},{"spec":{"type":"conicequalarea","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[140.63239651205734,74.99223690266528]},{"spec":{"type":"conicequidistant"},"point":[-122,38],"value":[320.3845453832631,105.98911863064944]},{"spec":{"type":"conicequidistant","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[136.9257298091426,77.05026792893199]},{"spec":{"type":"equalearth"},"point":[-122,38],"value":[188.43093117534704,119.0244078875296]},{"spec":{"type":"equalearth","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[166.32500581256414,20.264689572056255]},{"spec":{"type":"equirectangular"},"point":[-122,38],"value":[155.00468344708872,148.77195058188008]},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[206.21391517964472,18.435334515711908]},{"spec":{"type":"gnomonic"},"point":[-122,38],"value":[710.5265885738344,462.37841461664334]},{"spec":{"type":"gnomonic","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[-287.3823298923123,-226.5089010255756]},{"spec":{"type":"identity"},"point":[-122,38],"value":[-122,38]},{"spec":{"type":"identity","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[12200,-3800]},{"spec":{"type":"mercator"},"point":[-122,38],"value":[154.32777777777778,140.18524332263445]},{"spec":{"type":"mercator","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[206.21391517964472,20.42997363066234]},{"spec":{"type":"mollweide"},"point":[-122,38],"value":[199.69176457500578,128.6730651239517]},{"spec":{"type":"mollweide","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[170.0277284409566,19.693217839534213]},{"spec":{"type":"naturalearth1"},"point":[-122,38],"value":[177.65048203934828,132.45414408142705]},{"spec":{"type":"naturalearth1","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[171.9682150238231,18.69079130008803]},{"spec":{"type":"orthographic"},"point":[-122,38],"value":[313.2663806729307,96.39246190624826]},{"spec":{"type":"orthographic","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[98.13973130943538,16.64603431655783]},{"spec":{"type":"stereographic"},"point":[-122,38],"value":[193.14798404417922,-14.26963048027369]},{"spec":{"type":"stereographic","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[120.29283696114447,51.72542234107847]},{"spec":{"type":"transversemercator"},"point":[-122,38],"value":[351.4644533215672,-94.85484496600981]},{"spec":{"type":"transversemercator","scale":100,"translate":[0,0],"center":[10,20],"rotate":[20,10,5],"reflectX":true,"reflectY":true},"point":[-122,38],"value":[132.68381287131973,170.71854980433022]}]"#,Default::default()).unwrap();
        if let Value::Array(cases) = cases {
            for case in cases {
                let projection = Projection::new(get(&case, "spec")).unwrap();
                let point = pair(case.get("point"), [0., 0.]);
                let actual = projection.project(point[0], point[1]);
                match (actual, get(&case, "value")) {
                    (None, Value::Null) => {}
                    (Some(actual), Value::Array(expected)) => {
                        for i in 0..2 {
                            assert!(
                                (actual[i] - number(&expected[i])).abs() < 1e-7,
                                "{}: {:?} != {:?}",
                                projection.kind,
                                actual,
                                expected
                            );
                        }
                    }
                    _ => panic!("projection point mismatch: {:?}", case),
                }
            }
        }
    }
}

#[cfg(test)]
mod recorded_path_tests {
    use super::*;
    use crate::data::fixtures::runtime;
    #[test]
    fn geometry_paths_match_upstream() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"spec":{"type":"identity","scale":100,"translate":[200,100]},"geometry":{"type":"Point","coordinates":[10,20]},"expected":"M1200,2100m0,4.5a4.5,4.5 0 1,1 0,-9a4.5,4.5 0 1,1 0,9z"},{"spec":{"type":"identity","scale":100,"translate":[200,100]},"geometry":{"type":"LineString","coordinates":[[0,0],[30,40],[70,-20]]},"expected":"M200,100L3200,4100L7200,-1900"},{"spec":{"type":"identity","scale":100,"translate":[200,100]},"geometry":{"type":"Polygon","coordinates":[[[0,0],[0,20],[30,20],[30,0],[0,0]]]},"expected":"M200,100L200,2100L3200,2100L3200,100Z"},{"spec":{"type":"equirectangular","scale":100,"translate":[200,100]},"geometry":{"type":"Point","coordinates":[10,20]},"expected":"M217.453,65.093m0,4.5a4.5,4.5 0 1,1 0,-9a4.5,4.5 0 1,1 0,9z"},{"spec":{"type":"equirectangular","scale":100,"translate":[200,100]},"geometry":{"type":"LineString","coordinates":[[0,0],[30,40],[70,-20]]},"expected":"M200,100L222.632,63.985L236.002,46.606L252.36,30.187L264.106,42.379L274.088,55.108L290.97,81.464L306.218,108.285L322.173,134.907"},{"spec":{"type":"equirectangular","scale":100,"translate":[200,100]},"geometry":{"type":"Polygon","coordinates":[[[0,0],[0,20],[30,20],[30,0],[0,0]]]},"expected":"M200,100L200,65.093L226.18,63.964L252.36,65.093L252.36,100Z"},{"spec":{"type":"mercator","scale":100,"translate":[200,100]},"geometry":{"type":"Point","coordinates":[10,20]},"expected":"M217.453,64.362m0,4.5a4.5,4.5 0 1,1 0,-9a4.5,4.5 0 1,1 0,9z"},{"spec":{"type":"mercator","scale":100,"translate":[200,100]},"geometry":{"type":"LineString","coordinates":[[0,0],[30,40],[70,-20]]},"expected":"M200,100L222.632,63.18L236.002,43.872L252.36,23.709L274.088,53.519L290.97,81.357L306.218,108.295L322.173,135.638"},{"spec":{"type":"mercator","scale":100,"translate":[200,100]},"geometry":{"type":"Polygon","coordinates":[[[0,0],[0,20],[30,20],[30,0],[0,0]]]},"expected":"M200,100L200,64.362L226.18,63.158L252.36,64.362L252.36,100Z"},{"spec":{"type":"orthographic","scale":100,"translate":[200,100]},"geometry":{"type":"Point","coordinates":[10,20]},"expected":"M216.318,65.798m0,4.5a4.5,4.5 0 1,1 0,-9a4.5,4.5 0 1,1 0,9z"},{"spec":{"type":"orthographic","scale":100,"translate":[200,100]},"geometry":{"type":"LineString","coordinates":[[0,0],[30,40],[70,-20]]},"expected":"M200,100L220.999,64.759L238.302,35.721L250.148,45.515L260.806,56.601L270.023,68.714L277.58,81.57L283.298,94.862L287.042,108.276L288.724,121.494L288.302,134.202"},{"spec":{"type":"orthographic","scale":100,"translate":[200,100]},"geometry":{"type":"Polygon","coordinates":[[[0,0],[0,20],[30,20],[30,0],[0,0]]]},"expected":"M200,100L200,65.798L224.22,64.739L246.985,65.798L249.24,82.635L250,100Z"}]"#,Default::default()).unwrap()else{panic!()};
        for case in cases {
            let p = Projection::new(get(&case, "spec")).unwrap();
            let path = p
                .path(
                    &runtime(get(&case, "geometry")),
                    &mut Budget::new(1000000, 100000),
                )
                .unwrap();
            assert_eq!(
                path,
                text(get(&case, "expected")),
                "{} {}",
                p.kind,
                text(get(get(&case, "geometry"), "type"))
            );
        }
    }
}

#[cfg(test)]
mod antimeridian_tests {
    use super::*;
    use crate::data::fixtures::runtime;
    #[test]
    fn split_crossing_lines_at_the_spherical_intersection() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"spec":{"type":"equirectangular","scale":100,"translate":[200,100]},"geometry":{"type":"LineString","coordinates":[[170,10],[-170,30]]},"expected":"M496.706,82.547L514.159,63.454M-114.159,63.454L-96.706,47.64"},{"spec":{"type":"mercator","scale":100,"translate":[200,100]},"geometry":{"type":"LineString","coordinates":[[170,10],[-170,30]]},"expected":"M496.706,82.457L514.159,62.612M-114.159,62.612L-96.706,45.069"}]"#,Default::default()).unwrap()else{panic!()};
        for case in cases {
            let p = Projection::new(get(&case, "spec")).unwrap();
            assert_eq!(
                p.path(
                    &runtime(get(&case, "geometry")),
                    &mut Budget::new(1000000, 100000)
                )
                .unwrap(),
                text(get(&case, "expected"))
            );
        }
    }
}

#[cfg(test)]
mod sphere_tests {
    use super::*;
    use crate::data::fixtures::runtime;
    #[test]
    fn sphere_outlines_match_upstream() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"spec":{"type":"equirectangular","scale":100,"translate":[200,100]},"geometry":{"type":"Sphere"},"expected":"M-114.159,-57.08L200,-57.08L514.159,-57.08L514.159,-17.81L514.159,21.46L514.159,60.73L514.159,100L514.159,139.27L514.159,178.54L514.159,217.81L514.159,257.08L200,257.08L-114.159,257.08L-114.159,217.81L-114.159,178.54L-114.159,139.27L-114.159,100L-114.159,60.73L-114.159,21.46L-114.159,-17.81L-114.159,-57.08Z"},{"spec":{"type":"orthographic","scale":100,"translate":[200,100]},"geometry":{"type":"Sphere"},"expected":"M200,200L196.51,199.939L193.024,199.756L189.547,199.452L186.083,199.027L182.635,198.481L179.209,197.815L175.808,197.03L172.436,196.126L169.098,195.106L165.798,193.969L162.539,192.718L159.326,191.355L156.163,189.879L153.053,188.295L150,186.603L147.008,184.805L144.081,182.904L141.221,180.902L138.434,178.801L135.721,176.604L133.087,174.314L130.534,171.934L128.066,169.466L125.686,166.913L123.396,164.279L121.199,161.566L119.098,158.779L117.096,155.919L115.195,152.992L113.397,150L111.705,146.947L110.121,143.837L108.645,140.674L107.282,137.461L106.031,134.202L104.894,130.902L103.874,127.564L102.97,124.192L102.185,120.791L101.519,117.365L100.973,113.917L100.548,110.453L100.244,106.976L100.061,103.49L100,100L100.061,96.51L100.244,93.024L100.548,89.547L100.973,86.083L101.519,82.635L102.185,79.209L102.97,75.808L103.874,72.436L104.894,69.098L106.031,65.798L107.282,62.539L108.645,59.326L110.121,56.163L111.705,53.053L113.397,50L115.195,47.008L117.096,44.081L119.098,41.221L121.199,38.434L123.396,35.721L125.686,33.087L128.066,30.534L130.534,28.066L133.087,25.686L135.721,23.396L138.434,21.199L141.221,19.098L144.081,17.096L147.008,15.195L150,13.397L153.053,11.705L156.163,10.121L159.326,8.645L162.539,7.282L165.798,6.031L169.098,4.894L172.436,3.874L175.808,2.97L179.209,2.185L182.635,1.519L186.083,0.973L189.547,0.548L193.024,0.244L196.51,0.061L200,0L203.49,0.061L206.976,0.244L210.453,0.548L213.917,0.973L217.365,1.519L220.791,2.185L224.192,2.97L227.564,3.874L230.902,4.894L234.202,6.031L237.461,7.282L240.674,8.645L243.837,10.121L246.947,11.705L250,13.397L252.992,15.195L255.919,17.096L258.779,19.098L261.566,21.199L264.279,23.396L266.913,25.686L269.466,28.066L271.934,30.534L274.314,33.087L276.604,35.721L278.801,38.434L280.902,41.221L282.904,44.081L284.805,47.008L286.603,50L288.295,53.053L289.879,56.163L291.355,59.326L292.718,62.539L293.969,65.798L295.106,69.098L296.126,72.436L297.03,75.808L297.815,79.209L298.481,82.635L299.027,86.083L299.452,89.547L299.756,93.024L299.939,96.51L300,100L299.939,103.49L299.756,106.976L299.452,110.453L299.027,113.917L298.481,117.365L297.815,120.791L297.03,124.192L296.126,127.564L295.106,130.902L293.969,134.202L292.718,137.461L291.355,140.674L289.879,143.837L288.295,146.947L286.603,150L284.805,152.992L282.904,155.919L280.902,158.779L278.801,161.566L276.604,164.279L274.314,166.913L271.934,169.466L269.466,171.934L266.913,174.314L264.279,176.604L261.566,178.801L258.779,180.902L255.919,182.904L252.992,184.805L250,186.603L246.947,188.295L243.837,189.879L240.674,191.355L237.461,192.718L234.202,193.969L230.902,195.106L227.564,196.126L224.192,197.03L220.791,197.815L217.365,198.481L213.917,199.027L210.453,199.452L206.976,199.756L203.49,199.939L200,200Z"}]"#,Default::default()).unwrap()else{panic!()};
        for case in cases {
            let p = Projection::new(get(&case, "spec")).unwrap();
            assert_eq!(
                p.path(
                    &runtime(get(&case, "geometry")),
                    &mut Budget::new(1000000, 100000)
                )
                .unwrap(),
                text(get(&case, "expected")),
                "{}",
                p.kind
            );
        }
    }
}

#[cfg(test)]
mod radius_tests {
    use super::*;
    use crate::data::fixtures::runtime;
    #[test]
    fn radius_expressions_are_evaluated_for_each_datum() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let mut rows = vec![runtime(&parse(
            r#"{"datum":{"type":"Point","coordinates":[0,0],"n":2}}"#,
        ))];
        let op = parse(r#"{"type":"geoshape","pointRadius":{"expr":"datum.n*3"}}"#);
        super::transform(
            &mut rows,
            &op,
            "geoshape",
            &mut RenderContext::default(),
            &mut Budget::new(10000, 1000),
        )
        .unwrap();
        assert!(rows[0].field("shape").text().contains("m0,6a6,6"));
    }
}

#[cfg(test)]
mod measure_tests {
    use super::*;
    use crate::data::fixtures::{json, runtime};
    #[test]
    fn projected_geometry_measures_and_inverse_match_reference() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        let mut context = RenderContext::default();
        context.projections.insert(
            "p".into(),
            Projection::new(&parse(r#"{"type":"identity"}"#)).unwrap(),
        );
        let geometry =
            parse(r#"{"type":"Polygon","coordinates":[[[0,0],[0,20],[10,20],[10,0],[0,0]]]}"#);
        let args = [R::string("p"), runtime(&geometry)];
        let mut budget = Budget::new(100000, 1000);
        assert_eq!(
            expression_call("geoArea", &args, &context, &mut budget)
                .unwrap()
                .map(|v| json(&v)),
            Some(Value::Number(200.))
        );
        assert_eq!(
            expression_call("geoCentroid", &args, &context, &mut budget)
                .unwrap()
                .map(|v| json(&v)),
            Some(parse("[5,10]"))
        );
        assert_eq!(
            expression_call("geoBounds", &args, &context, &mut budget)
                .unwrap()
                .map(|v| json(&v)),
            Some(parse("[[0,0],[10,20]]"))
        );
        for kind in [
            "mercator",
            "equirectangular",
            "orthographic",
            "conicequalarea",
            "equalearth",
            "naturalearth1",
            "mollweide",
        ] {
            let p = Projection::new(&object([("type".into(), string(kind))])).unwrap();
            let point = p.project(30., 40.).unwrap();
            let original = p.invert(point[0], point[1], &mut budget).unwrap().unwrap();
            assert!(
                (original[0] - 30.).abs() < 1e-6 && (original[1] - 40.).abs() < 1e-6,
                "{kind}: {original:?}"
            );
        }
    }
}

impl Projection {
    pub fn invert(&self, x: f64, y: f64, budget: &mut Budget) -> Result<Option<[f64; 2]>> {
        if !x.is_finite() || !y.is_finite() || self.scale == 0. {
            return Ok(None);
        }
        let starts = if self.kind == "albersusa" {
            vec![[-96., 38.], [-150., 64.], [-157., 20.]]
        } else {
            vec![[-self.rotate[0], -self.rotate[1]], [0., 0.]]
        };
        for mut point in starts {
            for _ in 0..60 {
                budget.charge(1)?;
                let Some(p) = self.project(point[0], point[1]) else {
                    break;
                };
                let error = [p[0] - x, p[1] - y];
                if error[0].hypot(error[1]) < 1e-9 {
                    return Ok(Some(point));
                }
                let delta = 1e-5;
                let Some(px) = self.project(point[0] + delta, point[1]) else {
                    break;
                };
                let Some(py) = self.project(point[0], point[1] + delta) else {
                    break;
                };
                let a = (px[0] - p[0]) / delta;
                let b = (py[0] - p[0]) / delta;
                let c = (px[1] - p[1]) / delta;
                let d = (py[1] - p[1]) / delta;
                let determinant = a * d - b * c;
                if determinant.abs() < 1e-14 {
                    break;
                }
                let dx = (d * error[0] - b * error[1]) / determinant;
                let dy = (a * error[1] - c * error[0]) / determinant;
                point[0] -= dx.clamp(-45., 45.);
                point[1] -= dy.clamp(-45., 45.);
                if self.kind != "identity" {
                    point[0] = (point[0] + 180.).rem_euclid(360.) - 180.;
                    point[1] = point[1].clamp(-89.999999, 89.999999);
                }
            }
        }
        Ok(None)
    }
}
pub fn expression_call(
    name: &str,
    args: &[R],
    context: &RenderContext,
    budget: &mut Budget,
) -> Result<Option<R>> {
    if ![
        "geoArea",
        "geoBounds",
        "geoCentroid",
        "geoScale",
        "geoTranslate",
    ]
    .contains(&name)
    {
        return Ok(None);
    }
    let name_arg = args.first().unwrap_or(&R::Null);
    if !name_arg.truthy() {
        return spherical::measure(name, args.get(1).unwrap_or(&R::Null), budget).map(Some);
    }
    let projection = context
        .projections
        .get(&name_arg.text())
        .ok_or_else(|| format!("Unknown projection: {}", name_arg.text()))?;
    if name == "geoScale" {
        return Ok(Some(R::Number(projection.scale)));
    }
    if name == "geoTranslate" {
        return Ok(Some(R::array(
            projection.translate.into_iter().map(R::Number).collect(),
        )));
    }
    let geometry = args.get(1).unwrap_or(&R::Null);
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    let mut point_sum = [0.; 3];
    let mut line_sum = [0.; 3];
    let mut area_sum = [0.; 3];
    projection.projected_lines(geometry, budget, &mut |points, closed, _, budget| {
        let mut points = points.to_vec();
        for p in &points {
            budget.charge(1)?;
            bounds[0] = bounds[0].min(p[0]);
            bounds[1] = bounds[1].min(p[1]);
            bounds[2] = bounds[2].max(p[0]);
            bounds[3] = bounds[3].max(p[1]);
            point_sum[0] += p[0];
            point_sum[1] += p[1];
            point_sum[2] += 1.;
        }
        if closed && points.len() > 1 && points.first() != points.last() {
            points.push(points[0]);
        }
        for pair in points.windows(2) {
            budget.charge(1)?;
            let a = pair[0];
            let b = pair[1];
            let length = (a[0] - b[0]).hypot(a[1] - b[1]);
            line_sum[0] += (a[0] + b[0]) * length / 2.;
            line_sum[1] += (a[1] + b[1]) * length / 2.;
            line_sum[2] += length;
            if closed {
                let cross = a[0] * b[1] - b[0] * a[1];
                area_sum[0] += (a[0] + b[0]) * cross;
                area_sum[1] += (a[1] + b[1]) * cross;
                area_sum[2] += cross;
            }
        }
        Ok(())
    })?;
    let result = match name {
        "geoArea" => R::Number((area_sum[2] / 2.).abs()),
        "geoBounds" => R::array(vec![
            R::array(bounds[..2].iter().copied().map(R::Number).collect()),
            R::array(bounds[2..].iter().copied().map(R::Number).collect()),
        ]),
        _ => {
            let result = if area_sum[2].abs() > 1e-12 {
                [
                    area_sum[0] / (3. * area_sum[2]),
                    area_sum[1] / (3. * area_sum[2]),
                ]
            } else if line_sum[2] > 0. {
                [line_sum[0] / line_sum[2], line_sum[1] / line_sum[2]]
            } else {
                [point_sum[0] / point_sum[2], point_sum[1] / point_sum[2]]
            };
            R::array(result.into_iter().map(R::Number).collect())
        }
    };
    Ok(Some(result))
}

#[cfg(test)]
mod spherical_tests {
    use super::*;
    use crate::data::fixtures::{json, runtime};
    #[test]
    fn spherical_measures_match_reference() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"geometry":{"type":"Point","coordinates":[12,34]},"geoArea":0,"geoBounds":[[12,34],[12,34]],"geoCentroid":[12,34.00000000000001]},{"geometry":{"type":"MultiPoint","coordinates":[[10,10],[30,30]]},"geoArea":0,"geoBounds":[[10,10],[30,30]],"geoCentroid":[19.35165300031996,20.28236664671092]},{"geometry":{"type":"LineString","coordinates":[[170,10],[-170,30]]},"geoArea":0,"geoBounds":[[170,10],[-170,30]],"geoCentroid":[179.35165300031997,20.28236664671092]},{"geometry":{"type":"Polygon","coordinates":[[[0,0],[0,20],[30,20],[30,0],[0,0]]]},"geoArea":0.18277749009182387,"geoBounds":[[0,0],[30,20.646896487046472]],"geoCentroid":[14.999999999999996,10.219544731358424]},{"geometry":{"type":"Polygon","coordinates":[[[0,0],[30,0],[30,20],[0,20],[0,0]]]},"geoArea":12.383593124267348,"geoBounds":[[-180,-90],[180,90]],"geoCentroid":[-165.00000000000003,-10.219544731358424]},{"geometry":{"type":"Polygon","coordinates":[[[0,80],[-120,80],[120,80],[0,80]]]},"geoArea":0.03992494515761891,"geoBounds":[[-180,-90],[180,90]],"geoCentroid":[0,90]},{"geometry":{"type":"Sphere"},"geoArea":12.566370614359172,"geoBounds":[[-180,-90],[180,90]],"geoCentroid":[null,null]}]"#,Default::default()).unwrap()else{panic!()};
        fn check(a: &Value, b: &Value) {
            match (a, b) {
                (Value::Number(a), Value::Number(b)) => assert!((a - b).abs() < 1e-9, "{a} != {b}"),
                (Value::Number(a), Value::Null) => assert!(a.is_nan()),
                (Value::Array(a), Value::Array(b)) => {
                    assert_eq!(a.len(), b.len());
                    for (a, b) in a.iter().zip(b) {
                        check(a, b);
                    }
                }
                _ => assert_eq!(a, b),
            }
        }
        for case in cases {
            for name in ["geoArea", "geoBounds", "geoCentroid"] {
                let actual = expression_call(
                    name,
                    &[R::Null, runtime(&field(&case, "geometry"))],
                    &RenderContext::default(),
                    &mut Budget::new(100000, 1000),
                )
                .unwrap()
                .unwrap();
                check(&json(&actual), get(&case, name));
            }
        }
    }
}

#[cfg(test)]
mod missing_geometry_tests {
    use super::*;
    #[test]
    fn absent_lookup_features_produce_empty_geographic_paths() {
        let mut context = RenderContext::default();
        context.projections.insert(
            "p".into(),
            Projection::new(&object([("type".into(), string("identity"))])).unwrap(),
        );
        let rows = vec![
            R::object([]),
            R::object([("feature".into(), R::Null)]),
            R::object([(
                "feature".into(),
                R::object([
                    ("type".into(), R::string("Feature")),
                    ("geometry".into(), R::Null),
                ]),
            )]),
        ];
        let op = object([
            ("type".into(), string("geoshape")),
            ("projection".into(), string("p")),
            ("field".into(), string("feature")),
        ]);
        let rows =
            crate::data::transform(rows, &[op], &mut context, &mut Budget::new(100000, 1000))
                .unwrap();
        for row in rows {
            assert_eq!(row.field("shape"), R::string(""));
        }
    }
}

#[cfg(test)]
mod projected_clipping_tests {
    use super::*;
    use crate::data::fixtures::{json, runtime};
    #[test]
    fn mercator_automatically_clips_poles_to_the_projected_world_square() {
        let mut budget = Budget::new(100000, 10000);
        let mut context = RenderContext::default();
        let spec = mcp_protocol_rust::json::parse(
            br#"{"type":"mercator","scale":100,"translate":[0,0]}"#,
            Default::default(),
        )
        .unwrap();
        context
            .projections
            .insert("p".into(), Projection::new(&spec).unwrap());
        let point = runtime(
            &mcp_protocol_rust::json::parse(
                br#"{"type":"Point","coordinates":[0,89]}"#,
                Default::default(),
            )
            .unwrap(),
        );
        assert!(
            context.projections["p"]
                .path(&point, &mut budget)
                .unwrap()
                .is_empty()
        );
        for source in [
            r#"{"type":"LineString","coordinates":[[0,-89],[0,89]]}"#,
            r#"{"type":"Sphere"}"#,
        ] {
            let geometry = runtime(
                &mcp_protocol_rust::json::parse(source.as_bytes(), Default::default()).unwrap(),
            );
            let bounds = expression_call(
                "geoBounds",
                &[R::string("p"), geometry],
                &context,
                &mut budget,
            )
            .unwrap()
            .unwrap();
            assert!((bounds.field("0.1").number() + 100. * PI).abs() < 1e-6);
            assert!((bounds.field("1.1").number() - 100. * PI).abs() < 1e-6);
        }
    }
    #[test]
    fn projection_fit_includes_clipped_horizon_intersections() {
        let mut projection =
            Projection::new(&object([("type".into(), string("orthographic"))])).unwrap();
        let geometry = runtime(
            &mcp_protocol_rust::json::parse(
                br#"{"type":"LineString","coordinates":[[0,0],[120,0]]}"#,
                Default::default(),
            )
            .unwrap(),
        );
        projection
            .fit(
                &geometry,
                [0., 0., 100., 100.],
                &mut Budget::new(100000, 10000),
            )
            .unwrap();
        assert!(
            (projection.scale - 100.).abs() < 1e-6,
            "{}",
            projection.scale
        );
        assert!(projection.translate[0].abs() < 1e-6);
        assert!((projection.translate[1] - 50.).abs() < 1e-6);
    }
    #[test]
    fn projected_measures_share_path_clipping_for_points_and_lines() {
        let Value::Array(cases) = mcp_protocol_rust::json::parse(br#"[{"spec":{"type":"identity","scale":1,"translate":[0,0],"clipExtent":[[0,0],[10,10]]},"geometry":{"type":"LineString","coordinates":[[-10,5],[20,5]]},"expected":{"geoArea":0,"geoBounds":[[0,5],[10,5]],"geoCentroid":[5,5],"path":"M0,5L10,5"}},{"spec":{"type":"identity","scale":1,"translate":[0,0],"clipExtent":[[0,0],[10,10]]},"geometry":{"type":"MultiPoint","coordinates":[[5,5],[20,20]]},"expected":{"geoArea":0,"geoBounds":[[5,5],[5,5]],"geoCentroid":[5,5],"path":"M5,5m0,4.5a4.5,4.5 0 1,1 0,-9a4.5,4.5 0 1,1 0,9z"}},{"spec":{"type":"orthographic","scale":100,"translate":[0,0]},"geometry":{"type":"LineString","coordinates":[[0,0],[120,0]]},"expected":{"geoArea":0,"geoBounds":[[0,0],[99.99999999999999,0]],"geoCentroid":[50,0],"path":"M0,0L38.268,0L70.711,0L92.388,0L100,0"}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"LineString","coordinates":[[170,10],[-170,30]]},"expected":{"geoArea":0,"geoBounds":[[-314.1592653589793,-52.35987755982988],[314.1592653589793,-17.453292519943293]],"geoCentroid":[14.315247820902174,-35.3174009742942],"path":"M296.706,-17.453L314.159,-36.546M-314.159,-36.546L-296.706,-52.36"}}]"#, Default::default()).unwrap() else { panic!() };
        fn compare(actual: &Value, expected: &Value) {
            match (actual, expected) {
                (Value::Array(a), Value::Array(b)) => {
                    assert_eq!(a.len(), b.len());
                    for (a, b) in a.iter().zip(b) {
                        compare(a, b);
                    }
                }
                (Value::Number(a), Value::Number(b)) => assert!((a - b).abs() < 1e-6, "{a} != {b}"),
                _ => assert_eq!(actual, expected),
            }
        }
        for case in cases {
            let mut budget = Budget::new(100000, 10000);
            let mut context = RenderContext::default();
            context
                .projections
                .insert("p".into(), Projection::new(&field(&case, "spec")).unwrap());
            let geometry = runtime(&field(&case, "geometry"));
            for name in ["geoArea", "geoBounds", "geoCentroid"] {
                let actual = expression_call(
                    name,
                    &[R::string("p"), geometry.clone()],
                    &context,
                    &mut budget,
                )
                .unwrap()
                .unwrap();
                compare(&json(&actual), &field(&case, &format!("expected.{name}")));
            }
        }
    }
}

#[cfg(test)]
mod circular_polygon_tests {
    use super::*;
    use crate::data::fixtures::{json, runtime};
    #[test]
    fn polygon_clipping_preserves_horizon_arcs_holes_and_complements() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"spec":{"type":"orthographic","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-40,-20],[-40,20],[120,20],[120,-20],[-40,-20]]]},"expected":{"geoArea":22922.938192593872,"geoBounds":[[-64.27876096865393,-90.09161770070443],[99.9948078178742,90.09161770070443]],"geoCentroid":[19.093597819219912,4.248097660396722e-05]}},{"spec":{"type":"orthographic","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-20,-20],[20,-20],[20,20],[-20,20],[-20,-20]]]},"expected":{"geoArea":26748.355416824743,"geoBounds":[[-99.99999999999997,-99.99999999999997],[99.99999999999997,99.99999999999997]],"geoCentroid":[-4.3550725257883855e-15,-6.498837985408265e-15]}},{"spec":{"type":"orthographic","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[120,-20],[120,20],[-120,20],[-120,-20],[120,-20]]]},"expected":{"geoArea":0,"geoBounds":[[null,null],[null,null]],"geoCentroid":[null,null]}},{"spec":{"type":"orthographic","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-120,-20],[-120,20],[120,20],[120,-20],[-120,-20]]]},"expected":{"geoArea":31409.547032250863,"geoBounds":[[-99.99999999999997,-99.99999999999997],[99.99999999999997,99.99999999999997]],"geoCentroid":[-3.7087777059065936e-15,-5.5344073587426295e-15]}},{"spec":{"type":"orthographic","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-120,-40],[-120,40],[40,40],[40,-40],[-120,-40]],[[0,-10],[20,-10],[20,10],[0,10],[0,-10]]]},"expected":{"geoArea":24049.836012776577,"geoBounds":[[-99.99963902434594,-97.86178578568654],[64.27876096865393,97.86178578568654]],"geoCentroid":[-17.553667291479307,-2.1064122761615984e-05]}},{"spec":{"type":"gnomonic","scale":100,"translate":[7,11],"rotate":[20,-15,10]},"geometry":{"type":"Polygon","coordinates":[[[-107.92839364102112,-30.44403642205384],[-142.94427467437885,-32.110580350854434],[-120.21897243242711,-24.555201064795256],[-142.94427467437885,-16.99982177873607],[-107.9283936410211,-18.66636570753667],[-95.6378148496151,-9.444442492676899],[-83.34723605820909,-18.66636570753667],[-48.33135502485134,-16.99982177873608],[-71.05665726680309,-24.555201064795256],[-48.33135502485135,-32.110580350854434],[-83.34723605820909,-30.44403642205384],[-95.6378148496151,-39.66595963691361],[-107.92839364102112,-30.44403642205384]]]},"expected":{"geoArea":1258.9642034827702,"geoBounds":[[-120.31323032161134,88.49838288818516],[-39.89424684477577,165.4152626413612]],"geoCentroid":[-82.02700179289008,131.61903250106877]}}]"#,Default::default()).unwrap()else{panic!()};
        fn check(a: &Value, b: &Value) {
            match (a, b) {
                (Value::Array(a), Value::Array(b)) => {
                    assert_eq!(a.len(), b.len());
                    for (a, b) in a.iter().zip(b) {
                        check(a, b);
                    }
                }
                (Value::Number(a), Value::Number(b)) => assert!((a - b).abs() < 1e-6, "{a} != {b}"),
                (Value::Number(a), Value::Null) => assert!(!a.is_finite()),
                _ => assert_eq!(a, b),
            }
        }
        for case in cases {
            let mut budget = Budget::new(1000000, 100000);
            let mut context = RenderContext::default();
            context
                .projections
                .insert("p".into(), Projection::new(&field(&case, "spec")).unwrap());
            let geometry = runtime(&field(&case, "geometry"));
            for name in ["geoArea", "geoBounds", "geoCentroid"] {
                let actual = expression_call(
                    name,
                    &[R::string("p"), geometry.clone()],
                    &context,
                    &mut budget,
                )
                .unwrap()
                .unwrap();
                check(&json(&actual), &field(&case, &format!("expected.{name}")));
            }
        }
    }
    #[test]
    fn polygon_clipping_preserves_dateline_sides_and_polar_caps() {
        let Value::Array(cases)=mcp_protocol_rust::json::parse(br#"[{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[170,-20],[170,20],[-170,20],[-170,-20],[170,-20]]]},"expected":{"geoArea":2454.214788172667,"geoBounds":[[-314.1592653589793,-35.401489650556854],[314.1592653589793,35.401489650556854]],"geoCentroid":[0,0]}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[170,-20],[-170,-20],[-170,20],[170,20],[170,-20]]]},"expected":{"geoArea":194937.87323361452,"geoBounds":[[-314.1592653589793,-157.07963267948966],[314.1592653589793,157.07963267948966]],"geoCentroid":[1.5925117733952374e-15,7.763494895301783e-15]}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-20,-20],[20,-20],[20,20],[-20,20],[-20,-20]]]},"expected":{"geoArea":192375.30325956497,"geoBounds":[[-314.1592653589793,-157.07963267948966],[314.1592653589793,157.07963267948966]],"geoCentroid":[-3.2274502282269878e-15,-2.8240189496986144e-15]}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-20,-20],[-20,20],[20,20],[20,-20],[-20,-20]]]},"expected":{"geoArea":5016.784762222198,"geoBounds":[[-34.906585039886586,-36.95356336033196],[34.906585039886586,36.95356336033196]],"geoCentroid":[0,-9.6688190531559e-16]}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,80],[-120,80],[120,80],[0,80]]]},"expected":{"geoArea":7020.726383268689,"geoBounds":[[-314.1592653589793,-157.07963267948966],[314.1592653589793,-139.62634015954634]],"geoCentroid":[-2.763610569422178e-14,-151.24902263371655]}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,80],[120,80],[-120,80],[0,80]]]},"expected":{"geoArea":190371.3616385185,"geoBounds":[[-314.1592653589793,-148.28602027711878],[314.1592653589793,157.07963267948966]],"geoCentroid":[-8.153559850946272e-16,5.5779293403618855]}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,-80],[120,-80],[-120,-80],[0,-80]]]},"expected":{"geoArea":7020.726383268689,"geoBounds":[[-314.1592653589793,139.62634015954634],[314.1592653589793,157.07963267948966]],"geoCentroid":[2.763610569422178e-14,151.24902263371655]}},{"spec":{"type":"equirectangular","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,-80],[-120,-80],[120,-80],[0,-80]]]},"expected":{"geoArea":190371.3616385185,"geoBounds":[[-314.1592653589793,-157.07963267948966],[314.1592653589793,148.28602027711878]],"geoCentroid":[8.153559850946272e-16,-5.5779293403618855]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[170,-20],[170,20],[-170,20],[-170,-20],[170,-20]]]},"expected":{"geoArea":2506.392097640739,"geoBounds":[[-314.1592653589793,-36.164994027432684],[314.1592653589793,36.16499402743268]],"geoCentroid":[-6.192982704050516e-14,0]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[170,-20],[-170,-20],[-170,20],[170,20],[170,-20]]]},"expected":{"geoArea":392277.7839459336,"geoBounds":[[-314.1592653589793,-314.1592653589793],[314.1592653589793,314.1592653989792]],"geoCentroid":[7.913801670908455e-16,6.331041336726764e-15]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-20,-20],[20,-20],[20,20],[-20,20],[-20,-20]]]},"expected":{"geoArea":389655.5359044705,"geoBounds":[[-314.1592653589793,-314.1592653589793],[314.1592653589793,314.1592653989792]],"geoCentroid":[9.958823550541974e-16,-1.2747294144693726e-14]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[-20,-20],[-20,20],[20,20],[20,-20],[-20,-20]]]},"expected":{"geoArea":5128.640139103888,"geoBounds":[[-34.906585039886586,-37.82450818056507],[34.906585039886586,37.82450818056506]],"geoCentroid":[4.728971304178065e-16,-7.566354086684905e-15]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,80],[-120,80],[120,80],[0,80]]]},"expected":{"geoArea":14350.200075569766,"geoBounds":[[-314.1592653589793,-314.1592653589793],[314.1592653589793,-243.62460537158776]],"geoCentroid":[5.408301915136076e-15,-294.25629418776947]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,80],[120,80],[-120,80],[0,80]]]},"expected":{"geoArea":380433.9759680046,"geoBounds":[[-314.1592653589793,-312.36470843403083],[314.1592653589793,314.1592653989792]],"geoCentroid":[-1.5840942081746994e-15,11.099525704416438]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,-80],[120,-80],[-120,-80],[0,-80]]]},"expected":{"geoArea":14350.200075569624,"geoBounds":[[-314.1592653589793,243.62460537158773],[314.1592653589793,314.1592653989792]],"geoCentroid":[-7.51753561561638e-15,294.2562941877698]}},{"spec":{"type":"mercator","scale":100,"translate":[0,0]},"geometry":{"type":"Polygon","coordinates":[[[0,-80],[-120,-80],[120,-80],[0,-80]]]},"expected":{"geoArea":380433.9759680047,"geoBounds":[[-314.1592653589793,-314.1592653589793],[314.1592653589793,312.3647084340307]],"geoCentroid":[2.5500553135998373e-15,-11.099525704416351]}}]"#,Default::default()).unwrap()else{panic!()};
        fn check(a: &Value, b: &Value) {
            match (a, b) {
                (Value::Array(a), Value::Array(b)) => {
                    assert_eq!(a.len(), b.len());
                    for (a, b) in a.iter().zip(b) {
                        check(a, b);
                    }
                }
                (Value::Number(a), Value::Number(b)) => assert!((a - b).abs() < 1e-6, "{a} != {b}"),
                (Value::Number(a), Value::Null) => assert!(!a.is_finite()),
                _ => assert_eq!(a, b),
            }
        }
        for case in cases {
            let mut budget = Budget::new(1000000, 100000);
            let mut context = RenderContext::default();
            context
                .projections
                .insert("p".into(), Projection::new(&field(&case, "spec")).unwrap());
            let geometry = runtime(&field(&case, "geometry"));
            for name in ["geoArea", "geoBounds", "geoCentroid"] {
                let actual = expression_call(
                    name,
                    &[R::string("p"), geometry.clone()],
                    &context,
                    &mut budget,
                )
                .unwrap()
                .unwrap();
                check(&json(&actual), &field(&case, &format!("expected.{name}")));
            }
        }
    }
}
