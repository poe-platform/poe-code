// Original Excel workbooks from libraz/formulon e49de9e5fcd9308af6d1f4849fc33f14a6c1db4e,
// tests/fixtures/excel/xlsb_parity/pivot/calc_item_position (Apache-2.0, LICENSE.Formulon).
// Expected report cells are the unchanged Excel worksheet caches.
use safe_bash_rust::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 128 * 1024 * 1024;

#[test]
fn excel_positional_pivot_reference_corpus() {
    let cases: &[(_, &[u8], _)] = &[
        (
            "ctl",
            include_bytes!("../fixtures/formulon-pivot-position/ctl.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "440", "20"],
                ["総計", "1220", "50"],
            ],
        ),
        (
            "d_desc_abs1",
            include_bytes!("../fixtures/formulon-pivot-position/d_desc_abs1.xlsx"),
            [
                ["West", "260", "10"],
                ["North", "300", "10"],
                ["East", "220", "10"],
                ["CX", "520", "20"],
                ["総計", "1300", "50"],
            ],
        ),
        (
            "d_desc_prev",
            include_bytes!("../fixtures/formulon-pivot-position/d_desc_prev.xlsx"),
            [
                ["West", "260", "10"],
                ["North", "300", "10"],
                ["East", "220", "10"],
                ["CX", "440", "20"],
                ["総計", "1220", "50"],
            ],
        ),
        (
            "d_move_abs1",
            include_bytes!("../fixtures/formulon-pivot-position/d_move_abs1.xlsx"),
            [
                ["West", "260", "10"],
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["CX", "520", "20"],
                ["総計", "1300", "50"],
            ],
        ),
        (
            "d_move_late",
            include_bytes!("../fixtures/formulon-pivot-position/d_move_late.xlsx"),
            [
                ["West", "260", "10"],
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["CX", "520", "20"],
                ["総計", "1300", "50"],
            ],
        ),
        (
            "p_abs1",
            include_bytes!("../fixtures/formulon-pivot-position/p_abs1.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "440", "20"],
                ["総計", "1220", "50"],
            ],
        ),
        (
            "p_abs2",
            include_bytes!("../fixtures/formulon-pivot-position/p_abs2.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "600", "20"],
                ["総計", "1380", "50"],
            ],
        ),
        (
            "p_bare",
            include_bytes!("../fixtures/formulon-pivot-position/p_bare.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "260", "10"],
                ["総計", "1040", "40"],
            ],
        ),
        (
            "p_big",
            include_bytes!("../fixtures/formulon-pivot-position/p_big.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "#REF!", "#REF!"],
                ["総計", "#REF!", "#REF!"],
            ],
        ),
        (
            "p_mix",
            include_bytes!("../fixtures/formulon-pivot-position/p_mix.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "480", "20"],
                ["総計", "1260", "50"],
            ],
        ),
        (
            "p_next",
            include_bytes!("../fixtures/formulon-pivot-position/p_next.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "#REF!", "#REF!"],
                ["総計", "#REF!", "#REF!"],
            ],
        ),
        (
            "p_prev",
            include_bytes!("../fixtures/formulon-pivot-position/p_prev.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "520", "20"],
                ["総計", "1300", "50"],
            ],
        ),
        (
            "p_prod",
            include_bytes!("../fixtures/formulon-pivot-position/p_prod.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "66000", "100"],
                ["総計", "66780", "130"],
            ],
        ),
        (
            "p_zero",
            include_bytes!("../fixtures/formulon-pivot-position/p_zero.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "#REF!", "#REF!"],
                ["総計", "#REF!", "#REF!"],
            ],
        ),
        (
            "p_zero_bare",
            include_bytes!("../fixtures/formulon-pivot-position/p_zero_bare.xlsx"),
            [
                ["East", "220", "10"],
                ["North", "300", "10"],
                ["West", "260", "10"],
                ["CX", "#REF!", "#REF!"],
                ["総計", "#REF!", "#REF!"],
            ],
        ),
    ];
    for &(name, bytes, expected) in cases {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        assert_eq!(book.options.pivots.len(), 1, "{name}");
        assert_eq!(
            book.options
                .pivots
                .values()
                .next()
                .unwrap()
                .calculated_items
                .len(),
            1,
            "{name}"
        );
        for stage in 0..3 {
            for (row, values) in std::iter::once(["行ラベル", "Sum of Amt", "Sum of Qty"])
                .chain(expected)
                .enumerate()
            {
                for (column, expected) in values.into_iter().enumerate() {
                    assert_eq!(
                        book.display(0, row + 2, column, LIMIT).unwrap(),
                        expected,
                        "{name}, stage {stage}, ({row}, {column})"
                    );
                }
            }
            if stage == 0 {
                // Force regeneration rather than returning the original XLSX package.
                book.edit(&[(1, 30, 5, "Export check")], LIMIT).unwrap();
                book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
            } else if stage == 1 {
                book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
            }
        }
    }
}

#[test]
fn positional_pivot_recalculates_after_source_edits() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/formulon-pivot-position/p_abs1.xlsx"),
        LIMIT,
    )
    .unwrap();
    book.edit(&[(1, 1, 3, "110")], LIMIT).unwrap();
    for reopened in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(reopened.display(0, 3, 1, LIMIT).unwrap(), "320");
        assert_eq!(reopened.display(0, 6, 1, LIMIT).unwrap(), "640");
        assert_eq!(reopened.display(0, 7, 1, LIMIT).unwrap(), "1520");
    }
}

#[test]
fn values_row_flags_and_older_json_preserve_their_layout_contract() {
    use safe_bash_rust::commands::{
        codecs::{parse_zip_archive, serialize_zip_archive},
        spreadsheet::PivotLayout,
    };
    let json = mcp_protocol_rust::json::parse(
        br#"{"compact":true,"outline":true,"compact_data":true,"outline_data":true,"indent":0,"fields":[]}"#,
        mcp_protocol_rust::json::Limits::default(),
    ).unwrap();
    assert!(!PivotLayout::from_json(&json).unwrap().hide_values_row);
    let bytes = include_bytes!("../fixtures/formulon-pivot-position/ctl.xlsx");
    for flag in ["true", "false", "0", "invalid"] {
        let mut parts = parse_zip_archive(bytes).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/pivotTables/pivotTable1.xml")
            .unwrap();
        let text = String::from_utf8(part.content.clone()).unwrap();
        assert!(text.contains(r#"hideValuesRow="1""#));
        part.content = text
            .replace(
                r#"hideValuesRow="1""#,
                &format!(r#"hideValuesRow="{flag}""#),
            )
            .into_bytes();
        let result = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT);
        if flag == "invalid" {
            assert!(result.is_err());
            continue;
        }
        let book = result.unwrap();
        let hidden = flag == "true";
        assert_eq!(
            book.options
                .pivots
                .values()
                .next()
                .unwrap()
                .layout
                .as_ref()
                .unwrap()
                .hide_values_row,
            hidden
        );
        for reopened in [
            &book,
            &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
        ] {
            assert_eq!(
                reopened
                    .display(0, if hidden { 3 } else { 4 }, 0, LIMIT)
                    .unwrap(),
                "East"
            );
            assert_eq!(
                reopened
                    .display(0, if hidden { 3 } else { 4 }, 1, LIMIT)
                    .unwrap(),
                "220"
            );
        }
    }
}
