use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;

#[test]
fn percentile_reserve_survives_xlsx_save() {
    let book = Spreadsheet::import_xlsx(include_bytes!("fixtures/percentrank-reserve.xlsx"), LIMIT)
        .unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let worksheet = entries
        .iter()
        .find(|entry| entry.name == "xl/worksheets/sheet2.xml")
        .unwrap();
    let xml = std::str::from_utf8(&worksheet.content).unwrap();
    for (address, expected) in [("B1", 0.2), ("B2", 5000.), ("B3", 0.2)] {
        let start = xml.find(&format!("<c r=\"{address}\"")).unwrap();
        let cell = xml[start..].split("</c>").next().unwrap();
        let value = cell
            .split("<v>")
            .nth(1)
            .unwrap()
            .split("</v>")
            .next()
            .unwrap();
        assert_eq!(value.parse::<f64>().unwrap(), expected, "{cell}");
    }
}

#[test]
fn percentrank_truncates_below_boundaries_without_losing_exact_boundaries() {
    let mut book = Spreadsheet::new();
    for (name, score, expected) in [
        ("PERCENTRANK", 3., "0.2"),
        ("PERCENTRANK.INC", 3., "0.2"),
        ("PERCENTRANK.INC", 3_f64.next_down(), "0.1"),
        ("PERCENTRANK.INC", 3_f64.next_up(), "0.2"),
        ("PERCENTRANK.INC", 2.99, "0.1"),
        ("PERCENTRANK.EXC", 2.5, "0.3"),
        ("PERCENTRANK.EXC", 2.5_f64.next_down(), "0.2"),
        ("PERCENTRANK.EXC", 2.5_f64.next_up(), "0.3"),
    ] {
        let formula = format!("={name}({{0;5;10;15}},{score},1)");
        book.edit(&[(0, 0, 0, &formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}

#[test]
fn percentrank_preserves_significance_endpoints_and_duplicate_ranks() {
    let mut book = Spreadsheet::new();
    for (formula, expected) in [
        ("=PERCENTRANK({0;5;10;15},3)", "0.2"),
        ("=PERCENTRANK({0;5;10;15},3,2)", "0.2"),
        ("=PERCENTRANK({0;5;10;15},2.999,3)", "0.199"),
        ("=PERCENTRANK({0;5;10;15},0,1)", "0"),
        ("=PERCENTRANK({0;5;10;15},15,1)", "1"),
        ("=PERCENTRANK({0;5;5;15},5,1)", "0.3"),
        ("=PERCENTRANK.EXC({0;5;10;15},0,1)", "0.2"),
        ("=PERCENTRANK.EXC({0;5;10;15},15,1)", "0.8"),
        ("=PERCENTRANK.EXC({5},5,1)", "0.5"),
        ("=PERCENTRANK.INC(SEQUENCE(51),30,2)", "0.58"),
        ("=PERCENTRANK.INC({-1E308;1E308},0,1)", "0.5"),
    ] {
        book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
        assert_eq!(book.display(0, 0, 0, LIMIT).unwrap(), expected, "{formula}");
    }
}
