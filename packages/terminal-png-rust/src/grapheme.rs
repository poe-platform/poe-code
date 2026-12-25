//! Unicode 17 extended grapheme boundaries (UAX #29), preserving UTF-16 slices.
#[path = "grapheme_tables.rs"]
mod tables;
#[derive(Clone, Copy, Eq)]
#[cfg_attr(not(test), derive(PartialEq))]
enum Property {
    Other,
    CR,
    LF,
    Control,
    Extend,
    Zwj,
    RegionalIndicator,
    Prepend,
    SpacingMark,
    L,
    V,
    T,
    LV,
    Lvt,
}
#[derive(Clone, Copy, PartialEq, Eq)]
enum Conjunct {
    None,
    Consonant,
    Extend,
    Linker,
}
fn property(cp: u32) -> Property {
    let ranges = tables::BREAKS;
    let i = ranges.partition_point(|v| v.1 < cp);
    ranges
        .get(i)
        .filter(|v| v.0 <= cp)
        .map_or(Property::Other, |v| v.2)
}
fn conjunct(cp: u32) -> Conjunct {
    let ranges = tables::CONJUNCT;
    let i = ranges.partition_point(|v| v.1 < cp);
    ranges
        .get(i)
        .filter(|v| v.0 <= cp)
        .map_or(Conjunct::None, |v| v.2)
}
fn pictographic(cp: u32) -> bool {
    let ranges = tables::PICTOGRAPHIC;
    let i = ranges.partition_point(|v| v.1 < cp);
    ranges.get(i).is_some_and(|v| v.0 <= cp)
}
struct Point {
    cp: u32,
    start: usize,
    property: Property,
}
fn boundary(points: &[Point], i: usize, odd_regional_indicators: bool) -> bool {
    use Property::*;
    let left = points[i - 1].property;
    let right = points[i].property;
    if left == CR && right == LF {
        return false;
    }
    if matches!(left, CR | LF | Control) || matches!(right, CR | LF | Control) {
        return true;
    }
    if left == L && matches!(right, L | V | LV | Lvt)
        || matches!(left, LV | V) && matches!(right, V | T)
        || matches!(left, Lvt | T) && right == T
    {
        return false;
    }
    if matches!(right, Extend | Zwj | SpacingMark) || left == Prepend {
        return false;
    }
    if conjunct(points[i].cp) == Conjunct::Consonant {
        let mut linker = false;
        let mut j = i;
        while j > 0 {
            j -= 1;
            match conjunct(points[j].cp) {
                Conjunct::Linker => linker = true,
                Conjunct::Extend => {}
                Conjunct::Consonant if linker => return false,
                _ => break,
            }
        }
    }
    if left == Zwj && pictographic(points[i].cp) {
        let mut j = i - 1;
        while j > 0 && points[j - 1].property == Extend {
            j -= 1;
        }
        if j > 0 && pictographic(points[j - 1].cp) {
            return false;
        }
    }
    if odd_regional_indicators && right == RegionalIndicator {
        return false;
    }
    true
}
pub fn segments(input: &[u16]) -> Vec<&[u16]> {
    let mut points = Vec::new();
    let mut i = 0;
    while i < input.len() {
        let first = input[i];
        let paired = (0xd800..=0xdbff).contains(&first)
            && input
                .get(i + 1)
                .is_some_and(|n| (0xdc00..=0xdfff).contains(n));
        let cp = if paired {
            0x10000 + (u32::from(first) - 0xd800) * 1024 + (u32::from(input[i + 1]) - 0xdc00)
        } else {
            u32::from(first)
        };
        points.push(Point {
            cp,
            start: i,
            property: property(cp),
        });
        i += if paired { 2 } else { 1 };
    }
    if points.is_empty() {
        return vec![];
    }
    let mut start = 0;
    let mut out = Vec::new();
    let mut odd_regional_indicators = false;
    for i in 1..points.len() {
        // GB12/GB13 count consecutive indicators, across grapheme boundaries.
        // Every non-indicator resets the run, even an attached combining mark.
        odd_regional_indicators =
            points[i - 1].property == Property::RegionalIndicator && !odd_regional_indicators;
        if boundary(&points, i, odd_regional_indicators) {
            let end = points[i].start;
            out.push(&input[start..end]);
            start = end;
        }
    }
    out.push(&input[start..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    thread_local! {
        static PROPERTY_COMPARISONS: Cell<usize> = const { Cell::new(0) };
    }

    // Count actual property comparisons, including any backwards scans, without
    // adding instrumentation or timing assumptions to the production scanner.
    impl PartialEq for Property {
        fn eq(&self, other: &Self) -> bool {
            PROPERTY_COMPARISONS.set(PROPERTY_COMPARISONS.get() + 1);
            std::mem::discriminant(self) == std::mem::discriminant(other)
        }
    }

    #[test]
    fn regional_indicator_work_is_linear() {
        for count in [64, 256, 1024, 65536] {
            let input: Vec<_> = "🇦".repeat(count).encode_utf16().collect();
            PROPERTY_COMPARISONS.set(0);
            let result = segments(&input);
            let work = PROPERTY_COMPARISONS.get();
            assert_eq!(result.len(), count / 2);
            assert!(result.iter().all(|segment| *segment == &input[..4]));
            assert!(
                work <= 16 * count,
                "{count} indicators took {work} comparisons"
            );

            PROPERTY_COMPARISONS.set(0);
            let runs = crate::ansi::parse(&input);
            let work = PROPERTY_COMPARISONS.get();
            assert_eq!(runs.len(), 1);
            assert_eq!(runs[0].text, input[..(count / 2).min(1000) * 4]);
            assert!(
                work <= 16 * count,
                "ANSI: {count} indicators took {work} comparisons"
            );
        }
    }
}
