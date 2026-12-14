use safe_bash_rust::commands::spreadsheet::{Spreadsheet, Value};

#[test]
fn hypergeometric_large_sample_keeps_probability_in_range() {
    for formula in [
        "=HYPGEOM.DIST(750,1500,1500,3000,FALSE)",
        "=HYPGEOMDIST(750,1500,1500,3000,FALSE)",
    ] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, formula)], 2_000_000).unwrap();
        let Some(Value::Number(actual)) = book.cell(0, 0, 0).unwrap().value else {
            panic!("{formula}: {}", book.display(0, 0, 0, 2_000_000).unwrap());
        };
        // Python: float(Fraction(comb(1500, 750)**2, comb(3000, 1500))).
        assert!((0.0..=1.0).contains(&actual), "{formula}: {actual}");
        assert!((actual - 0.02912734207064023).abs() < 1e-12, "{actual}");
    }
}

#[test]
fn hypergeometric_cumulative_and_underflowing_tail_probabilities() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        // Symmetry: F(750) = (1 + P(X = 750)) / 2.
        ("=HYPGEOM.DIST(750,1500,1500,3000,TRUE)", 0.5145636710353201),
        ("=HYPGEOM.DIST(1500,1500,1500,3000,TRUE)", 1.0),
        ("=HYPGEOM.DIST(0,1500,1500,3000,FALSE)", 0.0),
        ("=HYPGEOM.DIST(1500,1500,1500,3000,FALSE)", 0.0),
    ] {
        book.edit(&[(0, 0, 0, formula)], 100_000_000).unwrap();
        let Some(Value::Number(actual)) = book.cell(0, 0, 0).unwrap().value else {
            panic!("{formula}: {}", book.display(0, 0, 0, 100_000_000).unwrap());
        };
        assert!((actual - expected).abs() < 1e-12, "{formula}: {actual}");
    }
}
