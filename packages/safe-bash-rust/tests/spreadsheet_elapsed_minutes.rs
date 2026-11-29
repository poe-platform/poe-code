use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;

#[test]
fn elapsed_minutes_preserve_timesheet_billing_in_saved_xlsx() {
    let book = Spreadsheet::import_xlsx(
        include_bytes!("fixtures/elapsed-minute-timesheet.xlsx"),
        LIMIT,
    )
    .unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let worksheet = entries
        .iter()
        .find(|entry| entry.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    let xml = std::str::from_utf8(&worksheet.content).unwrap();
    for (address, kind, value) in [
        ("B1", "str", "3600"),
        ("B2", "n", "7200"),
        ("B3", "n", "7200"),
    ] {
        let start = xml.find(&format!("<c r=\"{address}\"")).unwrap();
        let cell = xml[start..].split("</c>").next().unwrap();
        let header = cell.split('>').next().unwrap();
        assert!(
            header.contains(&format!("t=\"{kind}\"")) || kind == "n" && !header.contains(" t="),
            "{address}: {cell}"
        );
        assert!(
            cell.contains(&format!("<v>{value}</v>")),
            "{address}: {cell}"
        );
    }
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    for book in [&book, &reopened] {
        for (row, expected) in [(0, "3600"), (1, "7200"), (2, "7200")] {
            assert_eq!(book.display(1, row, 1, LIMIT).unwrap(), expected);
        }
    }
}

#[test]
fn text_distinguishes_elapsed_minutes_from_months_and_literals() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        (r#"=TEXT(2.5,"[m]")"#, "3600"),
        (r#"=TEXT(2.5,"[mm]")"#, "3600"),
        (r#"=TEXT(2.5,"[M]")"#, "3600"),
        (r#"=TEXT(0,"[mm]")"#, "00"),
        (r#"=TEXT(1/1440,"[mm]")"#, "01"),
        (r#"=TEXT(2.5,"[m]:ss")"#, "3600:00"),
        (r#"=TEXT(2.5,"[h]")"#, "60"),
        (r#"=TEXT(2.5,"[s]")"#, "216000"),
        (r#"=TEXT(2.5,"m")"#, "1"),
        (r#"=TEXT(2.5,"mm")"#, "01"),
        (r#"=TEXT(2.5,"""[m]""")"#, "[m]"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn elapsed_minute_cell_formats_survive_xlsx_roundtrip() {
    for (pattern, expected) in [("[m]", "3600"), ("[mm]", "3600"), ("mm", "01")] {
        let mut book = Spreadsheet::new();
        book.edit(&[(0, 0, 0, "2.5")], LIMIT).unwrap();
        book.sheets[0].cells.get_mut(&(0, 0)).unwrap().format = Some(pattern.into());
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{pattern}");
        let saved = book.export_xlsx(LIMIT).unwrap();
        let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        assert_eq!(
            reopened.display(0, 0, 0, LIMIT).unwrap(),
            expected,
            "{pattern}"
        );
    }
}
