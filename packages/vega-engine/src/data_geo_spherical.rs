use super::*;

#[derive(Default)]
struct Measures {
    area: f64,
    area_vector: [f64; 3],
    area_error: [f64; 3],
    line_vector: [f64; 3],
    point_vector: [f64; 3],
    latitude: Option<[f64; 2]>,
    longitude: Vec<[f64; 2]>,
    world: bool,
}
fn cartesian(p: [f64; 2]) -> [f64; 3] {
    let (lon, lat) = (p[0].to_radians(), p[1].to_radians());
    [lat.cos() * lon.cos(), lat.cos() * lon.sin(), lat.sin()]
}
fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a.into_iter().zip(b).map(|(a, b)| a * b).sum()
}
fn norm(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}
fn angle(a: [f64; 3], b: [f64; 3]) -> f64 {
    norm(cross(a, b)).atan2(dot(a, b))
}
impl Measures {
    fn point(&mut self, p: [f64; 2]) {
        let v = cartesian(p);
        for (sum, value) in self.point_vector.iter_mut().zip(v) {
            *sum += value;
        }
        let bounds = self.latitude.get_or_insert([p[1]; 2]);
        bounds[0] = bounds[0].min(p[1]);
        bounds[1] = bounds[1].max(p[1]);
        let lon = p[0];
        self.longitude.push([lon, lon]);
    }
    fn edge(&mut self, a: [f64; 2], b: [f64; 2], polygon: bool) {
        let av = cartesian(a);
        let bv = cartesian(b);
        let n = cross(av, bv);
        let sine = norm(n);
        let length = sine.atan2(dot(av, bv));
        let centroid_angle = if polygon {
            sine.clamp(-1., 1.).asin()
        } else {
            length
        };
        for i in 0..3 {
            self.line_vector[i] += centroid_angle * (av[i] + bv[i]);
            if polygon && sine > 1e-15 {
                let contribution = n[i] * (-centroid_angle / sine);
                let old = self.area_vector[i];
                let sum = old + contribution;
                self.area_error[i] += if old.abs() >= contribution.abs() {
                    (old - sum) + contribution
                } else {
                    (contribution - sum) + old
                };
                self.area_vector[i] = sum;
            }
        }
        let extreme = [-n[0] * n[2], -n[1] * n[2], n[0] * n[0] + n[1] * n[1]];
        let magnitude = norm(extreme);
        if magnitude > 1e-15 {
            for sign in [-1., 1.] {
                let v = extreme.map(|x| sign * x / magnitude);
                let longitude = v[1].atan2(v[0]).to_degrees();
                let low = a[0].min(b[0]);
                let high = a[0].max(b[0]);
                let inside = if (a[0] - b[0]).abs() > 180. {
                    longitude < low || longitude > high
                } else {
                    longitude > low && longitude < high
                };
                if inside && angle(av, v) + angle(v, bv) <= length + 1e-10 {
                    let lat = v[2].clamp(-1., 1.).asin().to_degrees();
                    let bounds = self.latitude.get_or_insert([lat; 2]);
                    bounds[0] = bounds[0].min(lat);
                    bounds[1] = bounds[1].max(lat);
                }
            }
        }
    }
    fn line(&mut self, values: &R, polygon: bool, budget: &mut Budget) -> Result<[f64; 3]> {
        let Some(values) = values.as_array() else {
            return Ok([0.; 3]);
        };
        budget.charge(values.len())?;
        budget.items(values.len())?;
        let points = values
            .iter()
            .filter_map(|v| {
                let p = v.as_array()?;
                if p.len() < 2 {
                    return None;
                }
                let p = [p[0].number(), p[1].number()];
                p.iter().all(|v| v.is_finite()).then_some(p)
            })
            .collect::<Vec<_>>();
        let count = points.len()
            - usize::from(polygon && points.len() > 1 && points.first() == points.last());
        let ranges_start = self.longitude.len();
        for &p in &points[..count] {
            self.point(p);
        }
        if count < 2 {
            return Ok([0.; 3]);
        }
        let mut longitude_turn = 0.;
        let mut polar_area = 0.;
        let mut range = [points[0][0]; 2];
        for i in 0..if polygon { count } else { count - 1 } {
            let a = points[i];
            let b = points[(i + 1) % count];
            self.edge(a, b, polygon);
            let crossed = (a[0] - b[0]).abs() > 180.;
            let distance = |a: f64, b: f64| {
                let d = b - a;
                if d < 0. { d + 360. } else { d }
            };
            if range[0] <= range[1] && !crossed {
                range = [range[0].min(b[0]), range[1].max(b[0])];
            } else {
                let right = if crossed { b[0] < a[0] } else { b[0] > a[0] };
                let span = distance(range[0], range[1]);
                if right && distance(range[0], b[0]) > span {
                    range[1] = b[0];
                } else if !right && distance(b[0], range[1]) > span {
                    range[0] = b[0];
                }
            }
            if polygon {
                let av = cartesian(a);
                let bv = cartesian(b);
                polar_area -= 2. * (-cross(av, bv)[2]).atan2(1. - av[2] - bv[2] + dot(av, bv));
            }
            let delta = b[0] - a[0];
            longitude_turn += if delta.abs() > 180. {
                delta + delta.signum() * 360.
            } else {
                delta
            };
        }
        self.longitude.truncate(ranges_start);
        self.longitude.push(range);
        if !polygon || count < 3 {
            return Ok([0.; 3]);
        }
        let a = cartesian(points[0]);
        let mut area = 0.;
        for i in 1..count - 1 {
            let b = cartesian(points[i]);
            let c = cartesian(points[i + 1]);
            area -= 2. * dot(a, cross(b, c)).atan2(1. + dot(a, b) + dot(b, c) + dot(c, a));
        }
        Ok([area, polar_area, longitude_turn])
    }
    fn polygon(&mut self, rings: &R, budget: &mut Budget) -> Result<()> {
        if let Some(rings) = rings.as_array() {
            let mut totals = [0.; 3];
            for ring in rings.iter() {
                let v = self.line(ring, true, budget)?;
                for i in 0..3 {
                    totals[i] += v[i];
                }
            }
            self.area += totals[0].rem_euclid(4. * PI);
            if totals[1] < -1e-12 {
                self.world = true;
            } else if totals[2].abs() > 1e-6 {
                self.longitude.push([-180., 180.]);
                if let Some(bounds) = &mut self.latitude {
                    if totals[2] > 0. {
                        bounds[1] = 90.;
                    } else {
                        bounds[0] = -90.;
                    }
                }
            }
        }
        Ok(())
    }
    fn visit(&mut self, g: &R, budget: &mut Budget, depth: usize) -> Result<()> {
        budget.charge(1)?;
        if depth > 128 {
            return Err("GeoJSON nesting limit exceeded".into());
        }
        let coordinates = g.field("coordinates");
        match g.field("type").text().as_str() {
            "Feature" => self.visit(&g.field("geometry"), budget, depth + 1)?,
            "FeatureCollection" | "GeometryCollection" => {
                let values = g
                    .get("features")
                    .or_else(|| g.get("geometries"))
                    .unwrap_or(R::Null);
                if let Some(values) = values.as_array() {
                    for value in values.iter() {
                        self.visit(value, budget, depth + 1)?;
                    }
                }
            }
            "Point" => {
                if let Some(v) = coordinates.as_array()
                    && v.len() >= 2
                {
                    self.point([v[0].number(), v[1].number()]);
                }
            }
            "MultiPoint" => {
                if let Some(values) = coordinates.as_array() {
                    for v in values.iter() {
                        budget.charge(1)?;
                        if let Some(p) = v.as_array()
                            && p.len() >= 2
                        {
                            self.point([p[0].number(), p[1].number()]);
                        }
                    }
                }
            }
            "LineString" => {
                self.line(&coordinates, false, budget)?;
            }
            "MultiLineString" => {
                if let Some(values) = coordinates.as_array() {
                    for v in values.iter() {
                        self.line(v, false, budget)?;
                    }
                }
            }
            "Polygon" => self.polygon(&coordinates, budget)?,
            "MultiPolygon" => {
                if let Some(values) = coordinates.as_array() {
                    for v in values.iter() {
                        self.polygon(v, budget)?;
                    }
                }
            }
            "Sphere" => {
                self.area += 4. * PI;
                self.world = true;
            }
            "null" | "undefined" => {}
            kind => return Err(format!("Unsupported GeoJSON type: {kind}")),
        }
        Ok(())
    }
    fn bounds(&mut self, budget: &mut Budget) -> Result<[[f64; 2]; 2]> {
        if self.world {
            return Ok([[-180., -90.], [180., 90.]]);
        }
        let Some(latitude) = self.latitude else {
            return Ok([[f64::NAN; 2]; 2]);
        };
        if self.longitude.iter().any(|p| p[1] - p[0] >= 360.) {
            return Ok([[-180., latitude[0]], [180., latitude[1]]]);
        }
        if self.longitude.len() == 1 {
            let p = self.longitude[0];
            return Ok([[p[0], latitude[0]], [p[1], latitude[1]]]);
        }
        let mut ranges = Vec::new();
        for [lo, hi] in self.longitude.drain(..) {
            let width = if hi < lo { hi - lo + 360. } else { hi - lo };
            let lo = (lo + 180.).rem_euclid(360.);
            let hi = lo + width;
            if hi > 360. {
                ranges.push([lo, 360.]);
                ranges.push([0., hi - 360.]);
            } else {
                ranges.push([lo, hi]);
            }
        }
        self.longitude = ranges;
        budget.charge(
            self.longitude
                .len()
                .saturating_mul((self.longitude.len() + 1).ilog2() as usize + 1),
        )?;
        self.longitude.sort_by(|a, b| a[0].total_cmp(&b[0]));
        let mut merged: Vec<[f64; 2]> = Vec::new();
        for &interval in &self.longitude {
            if let Some(last) = merged.last_mut()
                && interval[0] <= last[1]
            {
                last[1] = last[1].max(interval[1]);
            } else {
                merged.push(interval);
            }
        }
        let mut largest = -1.;
        let mut bounds = [0.; 2];
        for i in 0..merged.len() {
            let j = (i + 1) % merged.len();
            let gap = merged[j][0] + if j == 0 { 360. } else { 0. } - merged[i][1];
            if gap > largest {
                largest = gap;
                bounds = [merged[j][0] - 180., merged[i][1] - 180.];
            }
        }
        Ok([[bounds[0], latitude[0]], [bounds[1], latitude[1]]])
    }
}
pub(super) fn measure(name: &str, geometry: &R, budget: &mut Budget) -> Result<R> {
    let mut m = Measures::default();
    m.visit(geometry, budget, 0)?;
    Ok(match name {
        "geoArea" => R::Number(m.area),
        "geoBounds" => R::array(
            m.bounds(budget)?
                .into_iter()
                .map(|p| R::array(p.into_iter().map(R::Number).collect()))
                .collect(),
        ),
        _ => {
            for i in 0..3 {
                m.area_vector[i] += m.area_error[i];
            }
            let v = if norm(m.area_vector) > 1e-12 {
                m.area_vector
            } else if norm(m.line_vector) > 1e-12 {
                m.line_vector
            } else {
                m.point_vector
            };
            let length = norm(v);
            let p = if length < 1e-12 {
                [f64::NAN; 2]
            } else {
                [
                    v[1].atan2(v[0]).to_degrees(),
                    (v[2] / length).clamp(-1., 1.).asin().to_degrees(),
                ]
            };
            R::array(p.into_iter().map(R::Number).collect())
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn polar_centroid_keeps_the_signed_cartesian_longitude() {
        for (latitude, longitude, pole) in [(-40., 120., -90.), (40., -120., 90.)] {
            let point = |lon| R::array(vec![R::Number(lon), R::Number(latitude)]);
            let geometry = R::object([
                ("type".into(), R::string("Polygon")),
                (
                    "coordinates".into(),
                    R::array(vec![R::array(vec![
                        point(0.),
                        point(longitude),
                        point(-longitude),
                        point(0.),
                    ])]),
                ),
            ]);
            let result = measure("geoCentroid", &geometry, &mut Budget::new(10000, 1000)).unwrap();
            let result = result.as_array().unwrap();
            assert_eq!(result[0].number(), 180.);
            assert_eq!(result[1].number(), pole);
        }
    }
    #[test]
    fn spherical_bounds_follow_streamed_longitude_envelopes_and_poles() {
        let parse =
            |s: &str| mcp_protocol_rust::json::parse(s.as_bytes(), Default::default()).unwrap();
        for (geometry, expected) in [
            (
                r#"{"type":"Polygon","coordinates":[[[0,-80],[120,-80],[-120,-80],[0,-80]]]}"#,
                r#"[[-180,-90],[180,-80]]"#,
            ),
            (
                r#"{"type":"LineString","coordinates":[[-54.91581005975604,13.122377400286496],[-144.53110601752996,-77.12967942003161],[85.71121400222182,-88.264240748249],[-25.678488090634346,19.79770354460925],[-90.03034835681319,-60.30707712750882],[-30.12686301022768,44.16618549730629]]}"#,
                r#"[[-25.678488090634346,-88.7751683891007],[-30.12686301022768,44.16618549730629]]"#,
            ),
        ] {
            let mut budget = Budget::new(10000, 1000);
            let geometry = R::from_value(&parse(geometry), &mut budget, 0).unwrap();
            let expected = parse(expected);
            let actual = measure("geoBounds", &geometry, &mut budget)
                .unwrap()
                .into_value(&mut budget, 0)
                .unwrap();
            for path in ["0.0", "0.1", "1.0", "1.1"] {
                assert!(
                    (number(&field(&actual, path)) - number(&field(&expected, path))).abs() < 1e-8,
                    "{actual:?}"
                );
            }
        }
    }
}
