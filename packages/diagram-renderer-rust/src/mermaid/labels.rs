use super::{Edge, Group, Node, route::Point};

use super::Pill;
use std::collections::BTreeMap;
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(super) enum Slot {
    Center,
    Source,
    Target,
}
impl Slot {
    pub fn suffix(self) -> &'static str {
        match self {
            Self::Center => "label",
            Self::Source => "srcLabel",
            Self::Target => "dstLabel",
        }
    }
}
pub(super) type Endpoints = BTreeMap<(usize, Slot), Pill>;
pub(super) type Positions = BTreeMap<(usize, Slot), Rect>;
type Rect = [f64; 4];
pub(super) fn overlaps([x, y, w, h]: Rect, [a, b, c, d]: Rect, margin: f64) -> bool {
    x - margin < a + c && x + w + margin > a && y - margin < b + d && y + h + margin > b
}

pub(super) struct Reserved {
    pub bounds: Rect,
    pub low: f64,
    pub high: f64,
    pub fraction: f64,
}

// Label boxes are layout constraints, not decorations fitted onto finished paths.
pub(super) fn reserve(
    nodes: &[Node],
    groups: &[Group],
    edges: &[Edge],
    eligible: &[usize],
    horizontal: bool,
    reverse: bool,
    mut work: usize,
) -> Option<BTreeMap<usize, Reserved>> {
    let mut ranks = BTreeMap::<(i32, i32), Vec<(usize, f64)>>::new();
    for &i in eligible {
        let (a, b, _, _) = edges[i];
        let cross = f64::from(nodes[a].center(!horizontal) + nodes[b].center(!horizontal)) / 2.;
        ranks
            .entry((nodes[a].center(horizontal), nodes[b].center(horizontal)))
            .or_default()
            .push((i, cross));
    }
    let obstacles: Vec<_> = nodes
        .iter()
        .map(|n| {
            [
                f64::from(n.x),
                f64::from(n.y),
                f64::from(n.w),
                f64::from(n.h),
            ]
        })
        .chain(groups.iter().map(Group::header))
        .collect();
    let mut reserved = BTreeMap::new();
    for entries in ranks.values_mut() {
        work = work.checked_sub(entries.len() * (obstacles.len() + 1))?;
        let low = entries
            .iter()
            .map(|&(i, _)| {
                let n = &nodes[if reverse { edges[i].1 } else { edges[i].0 }];
                f64::from(if horizontal { n.x + n.w } else { n.y + n.h })
            })
            .fold(f64::NEG_INFINITY, f64::max);
        let high = entries
            .iter()
            .map(|&(i, _)| {
                let n = &nodes[if reverse { edges[i].0 } else { edges[i].1 }];
                f64::from(if horizontal { n.x } else { n.y })
            })
            .fold(f64::INFINITY, f64::min);
        let breadth = entries
            .iter()
            .map(|&(i, _)| {
                let p = edges[i].3.as_ref().unwrap();
                if horizontal { p.width } else { p.height }
            })
            .fold(0., f64::max);
        if high - low < breadth + 32. {
            continue;
        }
        entries.sort_by(|a, b| a.1.total_cmp(&b.1));
        let mut centers: Vec<f64> = Vec::new();
        for (j, &(i, cross)) in entries.iter().enumerate() {
            let p = edges[i].3.as_ref().unwrap();
            centers.push(if j == 0 {
                cross
            } else {
                let previous = edges[entries[j - 1].0].3.as_ref().unwrap();
                cross.max(
                    centers[j - 1]
                        + if horizontal {
                            (previous.height + p.height) / 2. + 12.
                        } else {
                            (previous.width + p.width) / 2. + 12.
                        },
                )
            });
        }
        let shift = entries
            .iter()
            .zip(&centers)
            .map(|((_, cross), c)| cross - c)
            .sum::<f64>()
            / entries.len() as f64;
        let primary = (low + high) / 2.;
        let boxes: Vec<_> = entries
            .iter()
            .zip(&centers)
            .map(|(&(i, _), c)| {
                let p = edges[i].3.as_ref().unwrap();
                let (x, y) = if horizontal {
                    (primary, c + shift)
                } else {
                    (c + shift, primary)
                };
                [
                    (x - p.width / 2. + 0.5).floor(),
                    (y - p.height / 2. + 0.5).floor(),
                    p.width,
                    p.height,
                ]
            })
            .collect();
        if boxes
            .iter()
            .any(|&p| obstacles.iter().any(|&o| overlaps(p, o, 4.)))
        {
            continue;
        }
        for (j, &(i, _)) in entries.iter().enumerate() {
            reserved.insert(
                i,
                Reserved {
                    bounds: boxes[j],
                    low: primary - breadth / 2. - 8.,
                    high: primary + breadth / 2. + 8.,
                    fraction: (j + 1) as f64 / (entries.len() + 1) as f64,
                },
            );
        }
    }
    Some(reserved)
}

pub(super) fn place(
    nodes: &[Node],
    groups: &[Group],
    edges: &[Edge],
    paths: &[Vec<Point>],
    endpoints: &Endpoints,
    edge_id: fn(usize) -> String,
    mut placed: Positions,
    mut work: usize,
) -> Result<Positions, String> {
    if endpoints.is_empty() && edges.iter().all(|e| e.3.is_none()) {
        return Ok(placed);
    }
    let boxes: Vec<_> = nodes
        .iter()
        .map(|n| [n.x.into(), n.y.into(), n.w.into(), n.h.into()])
        .chain(groups.iter().map(Group::header))
        .collect();
    let segments: Vec<_> = paths
        .iter()
        .enumerate()
        .flat_map(|(i, path)| {
            path.windows(2).map(move |w| {
                let (a, b) = (w[0], w[1]);
                (
                    i,
                    [
                        a.0.min(b.0),
                        a.1.min(b.1),
                        (b.0 - a.0).abs().max(1.),
                        (b.1 - a.1).abs().max(1.),
                    ],
                )
            })
        })
        .collect();
    let mut charge = |count| {
        work = work
            .checked_sub(count)
            .ok_or("mmdc: E_LIMIT: Render work budget exceeded\n")?;
        Ok::<_, String>(())
    };
    for (i, e) in edges.iter().enumerate() {
        for (slot, label) in [
            (Slot::Center, e.3.as_ref()),
            (Slot::Source, endpoints.get(&(i, Slot::Source))),
            (Slot::Target, endpoints.get(&(i, Slot::Target))),
        ] {
            if placed.contains_key(&(i, slot)) {
                continue;
            }
            let Some(label) = label else {
                continue;
            };
            if slot != Slot::Center && label.lines.iter().all(|l| l.is_empty()) {
                continue;
            }
            let (width, height) = (label.width, label.height);
            let path = &paths[i];
            let rect = |cx: f64, cy: f64| {
                [
                    (cx - width * 0.5 + 0.5).floor(),
                    (cy - height * 0.5 + 0.5).floor(),
                    width,
                    height,
                ]
            };
            let mut clear = |r, margin| -> Result<bool, String> {
                charge(boxes.len() + placed.len())?;
                if boxes
                    .iter()
                    .chain(placed.values())
                    .any(|&p| overlaps(r, p, margin))
                {
                    return Ok(false);
                }
                if margin == 4. {
                    charge(segments.len())?;
                    if segments
                        .iter()
                        .any(|&(j, s)| j != i && overlaps(r, s, margin))
                    {
                        return Ok(false);
                    }
                }
                Ok(true)
            };
            let end_segment;
            let path = if slot == Slot::Center {
                path.as_slice()
            } else {
                let (a, b) = if slot == Slot::Source {
                    (path[0], path[1])
                } else {
                    (path[path.len() - 1], path[path.len() - 2])
                };
                let (dx, dy) = (b.0 - a.0, b.1 - a.1);
                let len = dx.hypot(dy).max(1.);
                let (ux, uy) = (dx / len, dy / len);
                let (along, normal) = if dx.abs() < 1. {
                    (height / 2. + 4., width / 2. + 12.)
                } else {
                    (width / 2. + 6., height / 2. + 12.)
                };
                let mut found = None;
                'badge: for extra in [0., 6., 12., 18.] {
                    let dist = (along + extra).min((len - 4.).max(along));
                    for side in [-1., 1., -1.5, 1.5, -2., 2.] {
                        let off = normal.max(28.) * side;
                        let r = rect(a.0 + ux * dist - uy * off, a.1 + uy * dist + ux * off);
                        if clear(r, 4.)? {
                            found = Some(r);
                            break 'badge;
                        }
                    }
                }
                if let Some(r) = found {
                    placed.insert((i, slot), r);
                    continue;
                }
                end_segment = [a, b];
                &end_segment
            };
            let mut spans: Vec<_> = path
                .windows(2)
                .enumerate()
                .map(|(j, w)| {
                    let (a, b) = (w[0], w[1]);
                    (j, a, b, (b.0 - a.0).hypot(b.1 - a.1))
                })
                .collect();
            let last = spans.len() - 1;
            // Prefer the terminal segment, then longer segments. Interior segments
            // of at least 32px precede equally long end segments.
            spans.sort_by(|a, b| {
                (b.0 == last)
                    .cmp(&(a.0 == last))
                    .then_with(|| b.3.total_cmp(&a.3))
                    .then_with(|| (b.0 != 0 && b.3 >= 32.).cmp(&(a.0 != 0 && a.3 >= 32.)))
            });
            let mid =
                |a: Point, b: Point, t: f64| rect(a.0 + (b.0 - a.0) * t, a.1 + (b.1 - a.1) * t);
            let mut best = mid(spans[0].1, spans[0].2, 0.5);
            'search: for margin in [4., 2.] {
                for &(_, a, b, len) in &spans {
                    if len < 1. {
                        continue;
                    }
                    for t in [0.5, 0.38, 0.62, 0.28, 0.72, 0.2, 0.8] {
                        let r = mid(a, b, t);
                        if !clear(r, margin)? {
                            continue;
                        }
                        best = r;
                        break 'search;
                    }
                }
            }
            placed.insert((i, slot), best);
        }
    }
    let id = |(i, slot): (usize, Slot)| format!("{}:{}", edge_id(i), slot.suffix());
    for (&key, &r) in &placed {
        charge(nodes.len())?;
        if let Some(j) = boxes[..nodes.len()]
            .iter()
            .position(|&n| overlaps(r, n, -0.5))
        {
            return Err(format!(
                "mmdc: E_LIMIT: Scene geometry verification failed: Invariant 2 (label collision): pill '{}' overlaps node '{}'\n",
                id(key),
                nodes[j].id
            ));
        }
    }
    for (idx, (&key, &r)) in placed.iter().enumerate() {
        charge(placed.len() - idx - 1)?;
        if let Some((&other, _)) = placed
            .range((std::ops::Bound::Excluded(key), std::ops::Bound::Unbounded))
            .find(|&(_, p)| overlaps(r, *p, -0.5))
        {
            return Err(format!(
                "mmdc: E_LIMIT: Scene geometry verification failed: Invariant 2 (pill collision): '{}' overlaps '{}'\n",
                id(key),
                id(other)
            ));
        }
    }
    Ok(placed)
}
