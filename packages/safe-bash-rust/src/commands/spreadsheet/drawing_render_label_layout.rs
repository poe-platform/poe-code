//! Place automatic data labels after all series have been measured. Authored
//! positions are obstacles even when their series occurs later in the chart.
use super::*;

#[derive(Default)]
pub struct Layout {
    pub(super) svg: String,
    pub(super) labels: Vec<Placement>,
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
                    for &other in &placed {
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
                    // A nearest free position borders an obstacle. Try its sides
                    // and corners, keeping a 2px gap after SVG rounding. All work
                    // is charged; crowded charts retain labels when space runs out.
                    for &other in &placed {
                        pay(work, 1)?;
                        let other = chart::oriented_bounds(other);
                        let xs = [
                            label.origin[0],
                            other.x - bounds.x - bounds.width - 2.,
                            other.x + other.width - bounds.x + 2.,
                        ];
                        let ys = [
                            label.origin[1],
                            other.y - bounds.y - bounds.height - 2.,
                            other.y + other.height - bounds.y + 2.,
                        ];
                        for x in xs {
                            for y in ys {
                                pay(work, 1)?;
                                let distance = (x - label.origin[0]).hypot(y - label.origin[1]);
                                if distance < best && fits([x, y]) && clear([x, y], work)? {
                                    best = distance;
                                    origin = [x, y];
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
