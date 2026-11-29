use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 50_000_000;

#[test]
fn trimmean_repair_reserve_survives_xlsx_save() {
    let book =
        Spreadsheet::import_xlsx(include_bytes!("fixtures/trimmean-repairs.xlsx"), LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = safe_bash_rust::commands::codecs::parse_zip_archive(&saved).unwrap();
    let worksheet = entries
        .iter()
        .find(|entry| entry.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    let xml = std::str::from_utf8(&worksheet.content).unwrap();
    for (address, expected) in [("B1", "100"), ("B2", "10000"), ("B3", "100")] {
        let start = xml.find(&format!("<c r=\"{address}\"")).unwrap();
        let cell = xml[start..].split("</c>").next().unwrap();
        assert!(cell.contains(&format!("<v>{expected}</v>")), "{cell}");
    }
}

#[test]
fn trimmean_preserves_even_trim_boundaries() {
    let mut book = Spreadsheet::new();
    for row in 0..100 {
        book.edit(
            &[(0, row, 0, if row < 71 { "100" } else { "10000" })],
            LIMIT,
        )
        .unwrap();
    }
    for (percent, expected) in [
        (0., "2971"),
        (0.5799, "325"),
        (0.58_f64.next_down(), "325"),
        (0.58, "100"),
        (0.58_f64.next_up(), "100"),
        (0.5801, "100"),
        (0.59, "100"),
        (1_f64.next_down(), "100"),
    ] {
        let formula = format!("=TRIMMEAN(A1:A100,{percent})");
        book.edit(&[(0, 0, 1, &formula), (0, 1, 1, "=B1*100")], LIMIT)
            .unwrap();
        assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), expected, "{formula}");
        let saved = book.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(reopened.display(0, 0, 1, LIMIT).unwrap(), expected);
        assert_eq!(
            reopened.display(0, 1, 1, LIMIT).unwrap(),
            format!("{}", expected.parse::<u32>().unwrap() * 100)
        );
    }
}
