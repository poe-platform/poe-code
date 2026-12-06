use safe_bash_rust::commands::spreadsheet::{DataValidation, Spreadsheet};

const LIMIT: usize = 32 * 1024 * 1024;

fn rule(kind: &str, operator: &str, first: &str, second: Option<&str>) -> DataValidation {
    DataValidation {
        ranges: vec![[0, 0, 0, 0]],
        kind: kind.into(),
        operator: operator.into(),
        allow_blank: false,
        show_error: true,
        show_input: false,
        show_dropdown: false,
        error_style: "stop".into(),
        ime_mode: "noControl".into(),
        error_title: None,
        error: None,
        prompt_title: None,
        prompt: None,
        formula: Some(first.into()),
        formula2: second.map(str::to_owned),
    }
}

#[test]
fn numeric_validation_uses_the_same_comparisons_as_formulas() {
    for (operator, symbol) in [
        ("equal", "="),
        ("notEqual", "<>"),
        ("lessThan", "<"),
        ("lessThanOrEqual", "<="),
        ("greaterThan", ">"),
        ("greaterThanOrEqual", ">="),
    ] {
        for (value, bound) in [
            ("=TIME(12,30,0)", "0.520833333333333"),
            ("=0.1+0.2", "0.3"),
            ("=-0.1-0.2", "-0.3"),
            ("=0.3+1E-10", "0.3"),
            ("0", "1E-20"),
            ("-1E-20", "1E-20"),
            ("=2^50", "2^50+1"),
        ] {
            let mut book = Spreadsheet::new();
            book.edit(
                &[
                    (0, 0, 0, value),
                    (0, 0, 1, &format!("=A1{symbol}({bound})")),
                ],
                LIMIT,
            )
            .unwrap();
            let accepted = book.display(0, 0, 1, LIMIT).unwrap() == "TRUE";
            book.sheets[0]
                .validations
                .push(rule("decimal", operator, bound, None));
            let before = book.to_json();
            let result = book.replace_validated_cells(
                vec![(0, 0, 0, book.sheets[0].cells.get(&(0, 0)).cloned())],
                LIMIT,
            );
            assert_eq!(
                result.is_ok(),
                accepted,
                "{value} {operator} {bound}: {result:?}"
            );
            if !accepted {
                assert_eq!(book.to_json(), before);
            }
        }
    }
}

#[test]
fn time_validation_includes_rounded_interval_endpoints() {
    for operator in ["between", "notBetween"] {
        for (value, lower, upper, inside) in [
            (
                "=TIME(12,30,0)",
                "0.520833333333333",
                "0.520833333333333",
                true,
            ),
            ("=0.1+0.2", "0.3", "0.4", true),
            ("=0.1+0.2", "0.2", "0.3", true),
            ("=0.3-1E-10", "0.3", "0.4", false),
            ("=0.3+1E-10", "0.2", "0.3", false),
            ("0", "1E-20", "1E-10", false),
        ] {
            let accepted = if operator == "between" {
                inside
            } else {
                !inside
            };
            let mut input = Spreadsheet::new();
            input.edit(&[(0, 0, 0, value)], LIMIT).unwrap();
            let mut book = Spreadsheet::new();
            book.sheets[0]
                .validations
                .push(rule("time", operator, lower, Some(upper)));
            let before = book.to_json();
            let result = book.replace_validated_cells(
                vec![(0, 0, 0, input.sheets[0].cells.get(&(0, 0)).cloned())],
                LIMIT,
            );
            assert_eq!(
                result.is_ok(),
                accepted,
                "{value} {operator} [{lower}, {upper}]: {result:?}"
            );
            if !accepted {
                assert_eq!(book.to_json(), before);
            }
        }
    }
}
