//! Place automatic data labels after all series have been measured. Authored
//! positions are obstacles even when their series occurs later in the chart.
use super::*;

#[derive(Default)]
pub struct Layout {
    pub(super) svg: String,
    pub(super) labels: Vec<Placement>,
    pub marks: Vec<chart::OrientedRectangle>,
    pub collect_marks: bool,
}

pub(super) struct Placement {
    pub index: usize,
    pub start: usize,
    pub origin: [f64; 2],
    pub rect: chart::OrientedRectangle,
    pub text_bounds: [f64; 4],
    pub rotation: f64,
    pub limits: [f64; 4],
    pub fixed: bool,
    pub leader: Option<[f64; 2]>,
    pub pie: Option<([f64; 2], f64, [f64; 2])>,
}

impl Placement {
    fn at(&self, origin: [f64; 2]) -> chart::OrientedRectangle {
        chart::OrientedRectangle {
            center: [
                origin[0] + self.rect.center[0],
                origin[1] + self.rect.center[1],
            ],
            ..self.rect
        }
    }

    fn closest(&self, origin: [f64; 2], point: [f64; 2]) -> [f64; 2] {
        let (s, c) = self.rect.angle.sin_cos();
        let [left, top, w, h] = self.text_bounds;
        let (dx, dy) = (point[0] - origin[0], point[1] - origin[1]);
        let x = (dx * c + dy * s).clamp(left, left + w);
        let y = (dy * c - dx * s).clamp(top, top + h);
        [origin[0] + x * c - y * s, origin[1] + x * s + y * c]
    }
}

impl Layout {
    pub fn line(
        &mut self,
        a: [f64; 2],
        b: [f64; 2],
        width: f64,
        plot: [f64; 4],
        work: &mut usize,
    ) -> Result<(), String> {
        pay(work, 128)?;
        if width <= 0. {
            return Ok(());
        }
        // Clip the obstacle to the same plot as the painted series. Normalize
        // before subtraction so finite off-axis values cannot overflow.
        let scale = a
            .into_iter()
            .chain(b)
            .chain(plot)
            .map(f64::abs)
            .fold(1., f64::max);
        let start = a.map(|v| v / scale);
        let end = b.map(|v| v / scale);
        let mut from = 0_f64;
        let mut to = 1_f64;
        for axis in 0..2 {
            let min = plot[axis] / scale;
            let max = min + plot[axis + 2] / scale;
            let delta = end[axis] - start[axis];
            if delta == 0. {
                if start[axis] < min || start[axis] > max {
                    return Ok(());
                }
            } else {
                let lo = (min - start[axis]) / delta;
                let hi = (max - start[axis]) / delta;
                from = from.max(lo.min(hi));
                to = to.min(lo.max(hi));
                if from > to {
                    return Ok(());
                }
            }
        }
        let point = |t: f64| {
            std::array::from_fn::<_, 2, _>(|axis| {
                ((1. - t) * a[axis] + t * b[axis]).clamp(plot[axis], plot[axis] + plot[axis + 2])
            })
        };
        let (a, b) = (point(from), point(to));
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        self.marks.push(chart::OrientedRectangle {
            center: [(a[0] + b[0]) / 2., (a[1] + b[1]) / 2.],
            width: dx.hypot(dy) + width,
            height: width,
            angle: dy.atan2(dx),
        });
        Ok(())
    }

    pub fn render(&self, out: &mut String, work: &mut usize) -> Result<(), String> {
        pay(
            work,
            self.svg
                .len()
                .saturating_add(self.labels.len().saturating_mul(512)),
        )?;
        let mut placed: Vec<_> = self
            .labels
            .iter()
            .filter(|label| label.fixed)
            .map(|label| label.at(label.origin))
            .collect();
        for (i, label) in self.labels.iter().enumerate() {
            let mut origin = label.origin;
            if !label.fixed {
                let clear = |origin, work: &mut usize| -> Result<bool, String> {
                    let rect = label.at(origin);
                    for &other in placed.iter().chain(&self.marks) {
                        pay(work, 1)?;
                        if chart::rectangles_overlap(rect, other) {
                            return Ok(false);
                        }
                    }
                    Ok(true)
                };
                if !clear(origin, work)? {
                    let bounds = chart::oriented_bounds(label.rect);
                    let [left, top, width, height] = label.limits;
                    let fits = |[x, y]: [f64; 2]| {
                        x + bounds.x >= left
                            && y + bounds.y >= top
                            && x + bounds.x + bounds.width <= left + width
                            && y + bounds.y + bounds.height <= top + height
                    };
                    let mut best = f64::INFINITY;
                    let mut consider =
                        |candidate: [f64; 2], work: &mut usize| -> Result<(), String> {
                            pay(work, 1)?;
                            let distance = (candidate[0] - label.origin[0])
                                .hypot(candidate[1] - label.origin[1]);
                            if distance < best && fits(candidate) && clear(candidate, work)? {
                                best = distance;
                                origin = candidate;
                            }
                            Ok(())
                        };
                    let rect = label.at(label.origin);
                    for &other in placed.iter().chain(&self.marks) {
                        pay(work, 1)?;
                        let b = chart::oriented_bounds(other);
                        let xs = [
                            label.origin[0],
                            b.x - bounds.x - bounds.width - 2.,
                            b.x + b.width - bounds.x + 2.,
                        ];
                        let ys = [
                            label.origin[1],
                            b.y - bounds.y - bounds.height - 2.,
                            b.y + b.height - bounds.y + 2.,
                        ];
                        for x in xs {
                            for y in ys {
                                consider([x, y], work)?;
                            }
                        }
                        // Use the same separating axes as GOffice's rotated-box
                        // intersection. Normal shifts stay near a sloped line;
                        // its axis-aligned bounding box can span the whole plot.
                        for angle in [rect.angle, other.angle] {
                            for angle in [angle, angle + std::f64::consts::FRAC_PI_2] {
                                let (s, c) = angle.sin_cos();
                                let radius = |r: chart::OrientedRectangle| {
                                    let (s, c) = (r.angle - angle).sin_cos();
                                    (r.width * c).abs() / 2. + (r.height * s).abs() / 2.
                                };
                                let extent = radius(rect) + radius(other) + 2.;
                                let distance = (rect.center[0] - other.center[0]) * c
                                    + (rect.center[1] - other.center[1]) * s;
                                for offset in [-extent - distance, extent - distance] {
                                    consider(
                                        [
                                            label.origin[0] + offset * c,
                                            label.origin[1] + offset * s,
                                        ],
                                        work,
                                    )?;
                                }
                            }
                        }
                    }
                }
                placed.push(label.at(origin));
            }
            let mut leader = label.leader;
            if origin != label.origin
                && let Some((center, radius, edge)) = label.pie
            {
                let near = label.closest(origin, center);
                leader =
                    ((near[0] - center[0]).hypot(near[1] - center[1]) > radius).then_some(edge);
            }
            write!(out, r#"<g data-label="{}">"#, label.index).unwrap();
            if let Some([sx, sy]) = leader {
                let [tx, ty] = label.closest(origin, [sx, sy]);
                write!(out, r#"<path d="M{sx:.3} {sy:.3}L{tx:.3} {ty:.3}" fill="none" stroke="var(--chart-ink)"/>"#).unwrap();
            }
            let [x, y] = origin;
            let rotation = label.rotation;
            write!(
                out,
                r#"<g transform="translate({x:.3} {y:.3}) rotate({rotation:.3})">"#
            )
            .unwrap();
            let end = self
                .labels
                .get(i + 1)
                .map_or(self.svg.len(), |label| label.start);
            out.push_str(&self.svg[label.start..end]);
            out.push_str("</g></g>");
        }
        Ok(())
    }
}
