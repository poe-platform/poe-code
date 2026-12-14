//! Bounded CFF Type 2 outlines (Adobe Technical Note #5177).
use super::{Index, Objects, Reader};

pub(in super::super::super) enum Segment {
    Move([f64; 2]),
    Line([f64; 2]),
    Curve([[f64; 2]; 3]),
}

struct Decoder<'a, 'b, 'c> {
    local: &'a Index<'b>,
    global: &'a Index<'b>,
    objects: &'a mut Objects<'c>,
    stack: Vec<f64>,
    point: [f64; 2],
    segments: Vec<Segment>,
    stems: usize,
    width: bool,
}
impl Decoder<'_, '_, '_> {
    fn push(&mut self, segment: Segment) -> Option<()> {
        self.objects.remaining_bytes = self
            .objects
            .remaining_bytes
            .checked_sub(std::mem::size_of::<Segment>() * 2)?;
        self.segments.push(segment);
        Some(())
    }
    fn point(&mut self, dx: f64, dy: f64) -> Option<[f64; 2]> {
        self.point[0] += dx;
        self.point[1] += dy;
        self.point
            .iter()
            .all(|n| n.is_finite())
            .then_some(self.point)
    }
    fn line(&mut self, dx: f64, dy: f64) -> Option<()> {
        if self.segments.is_empty() {
            return None;
        }
        let p = self.point(dx, dy)?;
        self.push(Segment::Line(p))
    }
    fn curve(&mut self, d: &[f64]) -> Option<()> {
        if self.segments.is_empty() {
            return None;
        }
        let a = self.point(d[0], d[1])?;
        let b = self.point(d[2], d[3])?;
        let c = self.point(d[4], d[5])?;
        self.push(Segment::Curve([a, b, c]))
    }
    fn width(&mut self, extra: bool) {
        if !self.width {
            if extra {
                self.stack.remove(0);
            }
            self.width = true;
        }
    }
    // true is endchar, false is return. Endchar terminates the entire glyph,
    // including when it occurs inside a local/global subroutine.
    fn run(&mut self, bytes: &[u8], depth: usize) -> Option<bool> {
        if depth > 10 {
            return None;
        }
        let mut r = Reader(bytes);
        while !r.0.is_empty() {
            self.objects.tokens.consume(1)?;
            let op = r.number(1)?;
            let number = match op {
                28 => Some(f64::from(i16::from_be_bytes(r.take(2)?.try_into().ok()?))),
                32..=246 => Some(op as f64 - 139.),
                247..=250 => Some(((op - 247) * 256 + r.number(1)? + 108) as f64),
                251..=254 => Some(-(((op - 251) * 256 + r.number(1)? + 108) as f64)),
                255 => Some(f64::from(i32::from_be_bytes(r.take(4)?.try_into().ok()?)) / 65536.),
                _ => None,
            };
            if let Some(n) = number {
                if self.stack.len() == 48 {
                    return None;
                }
                self.stack.push(n);
                continue;
            }
            match op {
                10 | 29 => {
                    let subrs = if op == 10 { self.local } else { self.global };
                    let bias = match subrs.count {
                        0..1240 => 107,
                        1240..33900 => 1131,
                        _ => 32768,
                    };
                    let index = self.stack.pop()? + f64::from(bias);
                    if index < 0. || index.fract() != 0. {
                        return None;
                    }
                    if self.run(subrs.get(index as usize)?, depth + 1)? {
                        return Some(true);
                    }
                    continue;
                }
                11 => return (depth != 0).then_some(false),
                1 | 3 | 18 | 23 | 19 | 20 => {
                    self.width(self.stack.len() % 2 == 1);
                    if self.stack.len() % 2 != 0 {
                        return None;
                    }
                    self.stems = self.stems.checked_add(self.stack.len() / 2)?;
                    if self.stems > 96 {
                        return None;
                    }
                    if op == 19 || op == 20 {
                        r.take(self.stems.div_ceil(8))?;
                    }
                }
                4 | 21 | 22 => {
                    let count = if op == 21 { 2 } else { 1 };
                    self.width(self.stack.len() == count + 1);
                    if self.stack.len() != count {
                        return None;
                    }
                    let (dx, dy) = match op {
                        4 => (0., self.stack[0]),
                        22 => (self.stack[0], 0.),
                        _ => (self.stack[0], self.stack[1]),
                    };
                    let p = self.point(dx, dy)?;
                    self.push(Segment::Move(p))?;
                }
                14 => {
                    self.width(self.stack.len() == 1 || self.stack.len() == 5);
                    // Deprecated seac composition is explicitly unsupported.
                    return self.stack.is_empty().then_some(true);
                }
                5 => {
                    if self.stack.is_empty() || self.stack.len() % 2 != 0 {
                        return None;
                    }
                    for i in (0..self.stack.len()).step_by(2) {
                        self.line(self.stack[i], self.stack[i + 1])?;
                    }
                }
                6 | 7 => {
                    if self.stack.is_empty() {
                        return None;
                    }
                    for i in 0..self.stack.len() {
                        let v = self.stack[i];
                        let horizontal = (op == 6) == (i % 2 == 0);
                        self.line(
                            if horizontal { v } else { 0. },
                            if horizontal { 0. } else { v },
                        )?;
                    }
                }
                8 | 24 => {
                    let tail = if op == 24 { 2 } else { 0 };
                    let count = self.stack.len().checked_sub(tail)?;
                    if count == 0 || count % 6 != 0 {
                        return None;
                    }
                    for i in (0..count).step_by(6) {
                        let d: [f64; 6] = self.stack[i..i + 6].try_into().ok()?;
                        self.curve(&d)?;
                    }
                    if tail != 0 {
                        self.line(self.stack[count], self.stack[count + 1])?;
                    }
                }
                25 => {
                    let count = self.stack.len().checked_sub(6)?;
                    if count == 0 || count % 2 != 0 {
                        return None;
                    }
                    for i in (0..count).step_by(2) {
                        self.line(self.stack[i], self.stack[i + 1])?;
                    }
                    let d: [f64; 6] = self.stack[count..].try_into().ok()?;
                    self.curve(&d)?;
                }
                26 | 27 => {
                    let count = self.stack.len();
                    if count < 4 || count % 4 > 1 {
                        return None;
                    }
                    let mut i = count % 4;
                    let mut extra = if i == 1 { self.stack[0] } else { 0. };
                    while i < count {
                        let a = &self.stack[i..i + 4];
                        let d = if op == 26 {
                            [extra, a[0], a[1], a[2], 0., a[3]]
                        } else {
                            [a[0], extra, a[1], a[2], a[3], 0.]
                        };
                        self.curve(&d)?;
                        extra = 0.;
                        i += 4;
                    }
                }
                30 | 31 => {
                    let count = self.stack.len();
                    if count < 4 || count % 4 > 1 {
                        return None;
                    }
                    let mut horizontal = op == 31;
                    let mut i = 0;
                    while i + 4 <= count {
                        let a = &self.stack[i..i + 4];
                        let extra = if i + 5 == count {
                            self.stack[i + 4]
                        } else {
                            0.
                        };
                        let d = if horizontal {
                            [a[0], 0., a[1], a[2], extra, a[3]]
                        } else {
                            [0., a[0], a[1], a[2], a[3], extra]
                        };
                        self.curve(&d)?;
                        horizontal = !horizontal;
                        i += 4;
                    }
                }
                12 => {
                    let op = r.number(1)?;
                    let a = &self.stack;
                    let (first, second) = match op {
                        34 if a.len() == 7 => (
                            [a[0], 0., a[1], a[2], a[3], 0.],
                            [a[4], 0., a[5], -a[2], a[6], 0.],
                        ),
                        35 if a.len() == 13 => (a[..6].try_into().ok()?, a[6..12].try_into().ok()?),
                        36 if a.len() == 9 => (
                            [a[0], a[1], a[2], a[3], a[4], 0.],
                            [a[5], 0., a[6], a[7], a[8], -(a[1] + a[3] + a[7])],
                        ),
                        37 if a.len() == 11 => {
                            let dx = a[0] + a[2] + a[4] + a[6] + a[8];
                            let dy = a[1] + a[3] + a[5] + a[7] + a[9];
                            (
                                a[..6].try_into().ok()?,
                                [
                                    a[6],
                                    a[7],
                                    a[8],
                                    a[9],
                                    if dx.abs() > dy.abs() { a[10] } else { -dx },
                                    if dx.abs() > dy.abs() { -dy } else { a[10] },
                                ],
                            )
                        }
                        _ => return None,
                    };
                    self.curve(&first)?;
                    self.curve(&second)?;
                }
                _ => return None,
            }
            self.stack.clear();
        }
        None // A truncated subroutine/glyph is never a successful empty outline.
    }
}

pub(super) fn decode(
    bytes: &[u8],
    local: &Index<'_>,
    global: &Index<'_>,
    objects: &mut Objects<'_>,
) -> Option<Vec<Segment>> {
    objects.tokens.reserve(48 * std::mem::size_of::<f64>())?;
    let mut decoder = Decoder {
        local,
        global,
        objects,
        stack: Vec::with_capacity(48),
        point: [0.; 2],
        segments: Vec::new(),
        stems: 0,
        width: false,
    };
    decoder.run(bytes, 0)?.then_some(decoder.segments)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::archive::pdf_reader::Tokens;

    fn run(
        bytes: &[u8],
        local: &[u8],
        global: &[u8],
        objects: &mut Objects<'_>,
    ) -> Option<Vec<Segment>> {
        let local = Index::read(&mut Reader(local), &mut objects.tokens)?;
        let global = Index::read(&mut Reader(global), &mut objects.tokens)?;
        decode(bytes, &local, &global, objects)
    }
    #[test]
    fn local_and_global_subroutines_share_operands_and_endchar_unwinds() {
        let mut objects = Objects::new(&[], &Default::default());
        // local 0: rlineto, then global 0; global 0: endchar.
        let path = run(
            &[139, 139, 21, 239, 139, 32, 10, 0],
            &[0, 1, 1, 1, 5, 5, 32, 29, 11],
            &[0, 1, 1, 1, 2, 14],
            &mut objects,
        )
        .unwrap();
        assert!(matches!(
            path.as_slice(),
            [Segment::Move([0., 0.]), Segment::Line([100., 0.])]
        ));
    }
    #[test]
    fn width_hints_masks_and_curves_keep_geometry() {
        let mut objects = Objects::new(&[], &Default::default());
        // Width 500; hstem; hintmask; move; rrcurveto.
        let path = run(
            &[
                248, 136, 139, 149, 1, 19, 128, 139, 139, 21, 149, 159, 169, 179, 189, 199, 8, 14,
            ],
            &[0, 0],
            &[0, 0],
            &mut objects,
        )
        .unwrap();
        assert!(matches!(
            path.as_slice(),
            [
                Segment::Move([0., 0.]),
                Segment::Curve([[10., 20.], [40., 60.], [90., 120.]])
            ]
        ));
    }
    #[test]
    fn specialized_curve_operators_preserve_their_optional_axis() {
        for (operands, op, expected) in [
            (
                vec![5, 10, 20, 30, 40],
                26,
                [[5., 10.], [25., 40.], [25., 80.]],
            ),
            (
                vec![5, 10, 20, 30, 40],
                27,
                [[10., 5.], [30., 35.], [70., 35.]],
            ),
            (
                vec![10, 20, 30, 40, 5],
                31,
                [[10., 0.], [30., 30.], [35., 70.]],
            ),
            (
                vec![10, 20, 30, 40, 5],
                30,
                [[0., 10.], [20., 40.], [60., 45.]],
            ),
        ] {
            let mut bytes = vec![139, 139, 21];
            bytes.extend(operands.iter().map(|v| v + 139));
            bytes.extend([op, 14]);
            let mut objects = Objects::new(&[], &Default::default());
            let path = run(&bytes, &[0, 0], &[0, 0], &mut objects).unwrap();
            let Segment::Curve(actual) = path[1] else {
                panic!("expected curve")
            };
            assert_eq!(actual, expected, "operator {op}");
        }
    }
    #[test]
    fn malformed_programs_and_recursive_subroutines_are_bounded() {
        for bytes in [
            &[139, 139, 21, 139, 5, 14][..],  // odd line operands
            &[139, 139, 21, 149, 159, 8, 14], // short curve
            &[139, 139, 21],                  // missing endchar
            &[11],                            // return outside a subroutine
            &[139, 139, 139, 139, 14],        // unsupported seac
            &[32, 10, 14],                    // recursive local 0
            &[19],                            // no mask/endchar
            &[255, 0],                        // truncated fixed-point operand
        ] {
            let mut objects = Objects::new(&[], &Default::default());
            assert!(
                run(bytes, &[0, 1, 1, 1, 4, 32, 10, 11], &[0, 0], &mut objects).is_none(),
                "{bytes:?}"
            );
        }
        let mut objects = Objects::new(&[], &Default::default());
        assert!(run(&[139; 49], &[0, 0], &[0, 0], &mut objects).is_none());
    }
    #[test]
    fn decoding_obeys_work_and_retained_outline_budgets() {
        let bytes = &[139, 139, 21, 239, 139, 5, 14];
        let mut objects = Objects::new(&[], &Default::default());
        objects.tokens = Tokens::new(6);
        assert!(run(bytes, &[0, 0], &[0, 0], &mut objects).is_none());
        let mut objects = Objects::new(&[], &Default::default());
        objects.remaining_bytes = std::mem::size_of::<Segment>();
        assert!(run(bytes, &[0, 0], &[0, 0], &mut objects).is_none());
    }
}
