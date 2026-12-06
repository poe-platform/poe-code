//! Whole-row and whole-column permutations. Destinations are boundaries in
//! the original order; coordinates are zero based.
#[derive(Clone, Copy)]
pub struct AxisMove {
    pub sheet: usize,
    pub columns: bool,
    pub start: usize,
    pub count: usize,
    pub to: usize,
}
impl AxisMove {
    pub fn destination(self) -> usize {
        if self.to > self.start {
            self.to - self.count
        } else {
            self.to
        }
    }
    pub fn point(self, p: usize) -> usize {
        if (self.start..self.start + self.count).contains(&p) {
            self.destination() + p - self.start
        } else if self.to < self.start && (self.to..self.start).contains(&p) {
            p + self.count
        } else if self.to > self.start && (self.start + self.count..self.to).contains(&p) {
            p - self.count
        } else {
            p
        }
    }
    /// A contained reference follows the moved block. Otherwise retain the
    /// surviving contiguous range through removal and destination insertion.
    pub fn range(self, a: usize, b: usize) -> (usize, usize) {
        let (lo, hi) = (a.min(b), a.max(b));
        let (lo, hi) = if lo >= self.start && hi < self.start + self.count {
            (self.point(lo), self.point(hi))
        } else if lo <= self.start
            && self.start + self.count <= hi + 1
            && (lo..=hi + 1).contains(&self.to)
        {
            (lo, hi)
        } else {
            let remove = super::editor_structure::AxisEdit {
                band: None,
                sheet: self.sheet,
                columns: self.columns,
                start: self.start,
                delta: -(self.count as i32),
            };
            let insert = super::editor_structure::AxisEdit {
                start: self.destination(),
                delta: self.count as i32,
                ..remove
            };
            let (lo, hi) = remove
                .range(lo, hi)
                .expect("noncontained range survives removal");
            insert
                .range(lo, hi)
                .expect("axis permutation stays within the worksheet")
        };
        if a <= b { (lo, hi) } else { (hi, lo) }
    }
}
