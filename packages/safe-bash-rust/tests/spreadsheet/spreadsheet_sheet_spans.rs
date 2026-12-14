use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};

const LIMIT: usize = 50_000_000;
const SPREADSHEETML: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

fn elements<'a>(nodes: &'a [Node], name: &'a str) -> impl Iterator<Item = &'a Element> {
    nodes.iter().filter_map(move |node| match node {
        Node::Element(element)
            if element.namespace == SPREADSHEETML
                && element.tag.rsplit(':').next() == Some(name) =>
        {
            Some(element)
        }
        _ => None,
    })
}

fn assert_saved_total(book: &Spreadsheet, formula: &str, saved_formula: &str, expected: &str) {
    assert_eq!(book.input(0, 0, 1), format!("={formula}"));
    assert_eq!(book.display(0, 0, 1, LIMIT).unwrap(), expected);
    let saved = book.export_xlsx(LIMIT).unwrap();
    let entries = parse_zip_archive(&saved).unwrap();
    let sheet = entries
        .iter()
        .find(|e| e.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let document = xml::parse(std::str::from_utf8(&sheet.content).unwrap(), None, None).unwrap();
    let worksheet = elements(&document.nodes, "worksheet").next().unwrap();
    let data = elements(&worksheet.children, "sheetData").next().unwrap();
    let cell = elements(&data.children, "row")
        .flat_map(|row| elements(&row.children, "c"))
        .find(|cell| {
            cell.attrs
                .iter()
                .any(|(key, val)| key == "r" && val == "B1")
        })
        .expect("missing cell B1");
    for (name, expected_text) in [("f", saved_formula), ("v", expected)] {
        let element = elements(&cell.children, name).next().unwrap();
        let text: String = element
            .children
            .iter()
            .map(|node| match node {
                Node::Text(text, _) | Node::Cdata(text) => text.as_str(),
                _ => panic!("B1: unexpected {name} node"),
            })
            .collect();
        assert_eq!(text, expected_text, "B1: {name}");
    }
    for restored in [
        Spreadsheet::import_xlsx(&saved, LIMIT).unwrap(),
        Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
    ] {
        assert_eq!(restored.input(0, 0, 1), format!("={formula}"));
        assert_eq!(restored.display(0, 0, 1, LIMIT).unwrap(), expected);
    }
}

#[test]
fn quoted_starting_sheet_imports_and_recalculates() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/sheet-span-opening-month.xlsx"),
        LIMIT,
    )
    .unwrap();
    let formula = "SUM('January Orders:Feb'!A1)";
    assert_saved_total(&book, formula, formula, "4250");
    book.edit(&[(1, 0, 0, "5000")], LIMIT).unwrap();
    assert_saved_total(&book, formula, formula, "5250");
}

#[test]
fn renaming_sheet_span_endpoints_preserves_quotes_and_recalculation() {
    let mut book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/sheet-span-quarter.xlsx"), LIMIT)
            .unwrap();
    // The untouched package retains the source spelling; the model canonicalizes it.
    assert_saved_total(&book, "SUM(Jan:Feb!A1)", "SUM('Jan:Feb'!A1)", "4250");
    for (sheet, name, formula) in [
        (1, "January Orders", "SUM('January Orders:Feb'!A1)"),
        (
            2,
            "February Orders",
            "SUM('January Orders:February Orders'!A1)",
        ),
        (1, "Jan", "SUM('Jan:February Orders'!A1)"),
        (2, "Feb", "SUM(Jan:Feb!A1)"),
        (1, "O'Brien", "SUM('O''Brien:Feb'!A1)"),
    ] {
        book.rename_sheet(sheet, name, LIMIT).unwrap();
        assert_saved_total(&book, formula, formula, "4250");
    }
    book.edit(&[(2, 0, 0, "500")], LIMIT).unwrap();
    let formula = "SUM('O''Brien:Feb'!A1)";
    assert_saved_total(&book, formula, formula, "4500");
}
