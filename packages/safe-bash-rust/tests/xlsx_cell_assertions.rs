#[path = "support/xlsx_cells.rs"]
mod xlsx_cells;

const XML: &str = r#"<s:worksheet xmlns:s="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:other="urn:other"><s:sheetData><s:row r="1"><other:c r="A1"><other:v>99</other:v></other:c><s:c r="A1"><other:v>99</other:v><s:v>7.2e3</s:v></s:c><s:c r="B1" t="str"><s:v>7200.0</s:v></s:c><s:c r="C1" t="e"><s:v>#VALUE!</s:v></s:c></s:row></s:sheetData></s:worksheet>"#;

#[test]
fn cached_cells_use_namespace_address_and_type() {
    xlsx_cells::assert_cells(
        XML,
        &[
            ("A1", "n", "7200"),
            ("B1", "str", "7200.0"),
            ("C1", "e", "#VALUE!"),
        ],
    );
    xlsx_cells::assert_cells(
        r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c r="A1" t="n"><v>7200.0</v></c></row></sheetData></worksheet>"#,
        &[("A1", "n", "7200")],
    );
}

#[test]
fn incorrect_types_values_and_addresses_are_rejected() {
    for expected in [
        ("A1", "str", "7200"),
        ("A1", "n", "7201"),
        ("B1", "str", "7200"),
        ("C1", "e", "#REF!"),
        ("D1", "n", "7200"),
    ] {
        assert!(
            std::panic::catch_unwind(|| xlsx_cells::assert_cells(XML, &[expected])).is_err(),
            "{expected:?}"
        );
    }
}
