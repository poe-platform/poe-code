use office_package_rust::xml::{self, Node};
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
const LIMIT: usize = 50_000_000;
const INVOICE: &[u8] = include_bytes!("../fixtures/invoice-header-footer.xlsx");

fn print_fields(bytes: &[u8]) -> String {
    let parts = parse_zip_archive(bytes).unwrap();
    let sheet = parts
        .iter()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let doc = xml::parse(std::str::from_utf8(&sheet.content).unwrap(), None, None).unwrap();
    let Node::Element(root) = doc
        .nodes
        .iter()
        .find(|n| matches!(n, Node::Element(_)))
        .unwrap()
    else {
        panic!()
    };
    let mut result = Vec::new();
    for node in &root.children {
        if let Node::Element(e) = node {
            if e.tag.rsplit(':').next() == Some("headerFooter") {
                result.push(format!("{:?}", e.attrs));
                for child in &e.children {
                    if let Node::Element(c) = child {
                        result.push(format!(
                            "{}:{:?}",
                            c.tag.rsplit(':').next().unwrap(),
                            c.children
                        ));
                    }
                }
            }
            if e.tag.rsplit(':').next() == Some("pageMargins") {
                for (key, value) in &e.attrs {
                    if key == "header" || key == "footer" {
                        result.push(format!("{key}:{value}"));
                    }
                }
            }
        }
    }
    result.sort();
    result.join("\n")
}

#[test]
fn invoice_print_labels_survive_xlsx_and_json_roundtrips() {
    let mut book = Spreadsheet::import_xlsx(INVOICE, LIMIT).unwrap();
    book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    book.edit(&[(0, 0, 0, "INVOICE-303")], LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(print_fields(&saved), print_fields(INVOICE));
}

#[test]
fn first_even_and_odd_headers_keep_flags_formatting_and_alignment() {
    let mut parts = parse_zip_archive(INVOICE).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let source = String::from_utf8(sheet.content.clone()).unwrap();
    let start = source.find("<ns0:headerFooter>").unwrap();
    let end = source.find("</ns0:headerFooter>").unwrap() + "</ns0:headerFooter>".len();
    let header = r#"<headerFooter differentFirst="1" differentOddEven="1" scaleWithDoc="0" alignWithMargins="0"><oddHeader>&amp;LLeft&amp;C&amp;BPAID &amp;&amp; FINAL&amp;R&amp;P</oddHeader><oddFooter>&amp;CCUSTOMER COPY</oddFooter><evenHeader>&amp;LEVEN</evenHeader><evenFooter>&amp;REVEN FOOT</evenFooter><firstHeader>&amp;CFIRST PAGE ONLY</firstHeader><firstFooter>&amp;LFIRST FOOT</firstFooter></headerFooter>"#;
    sheet.content = format!("{}{header}{}", &source[..start], &source[end..]).into_bytes();
    let source = serialize_zip_archive(&parts);
    let book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert_eq!(
        print_fields(&book.export_xlsx(LIMIT).unwrap()),
        print_fields(&source)
    );
}

#[test]
fn absent_headers_do_not_gain_sheet_names_or_page_numbers() {
    let mut parts = parse_zip_archive(INVOICE).unwrap();
    let sheet = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let source = String::from_utf8(sheet.content.clone()).unwrap();
    let start = source.find("<ns0:headerFooter>").unwrap();
    let end = source.find("</ns0:headerFooter>").unwrap() + "</ns0:headerFooter>".len();
    sheet.content = format!("{}{}", &source[..start], &source[end..]).into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    for _ in 0..2 {
        let saved = book.export_xlsx(LIMIT).unwrap();
        let fields = print_fields(&saved);
        assert!(!fields.contains("&A") && !fields.contains("&P"), "{fields}");
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
        book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    }
}

#[test]
fn header_only_workbooks_retain_their_theme_without_drawings() {
    // Apache POI HeaderFooterComplexFormats.xlsx (Apache-2.0), already used by
    // the soffice header-color regression corpus.
    let bytes = include_bytes!("../../../safe-bash-command-soffice/src/fixtures/HeaderFooterComplexFormats.xlsx");
    let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
    assert!(book.options.drawings.is_empty());
    assert!(book.sheets.iter().all(|s| s.drawing.is_none()));
    let theme = book.options.theme.as_deref().expect("Header theme must survive import");
    assert!(theme.contains("1F497D"));
    let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let saved = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(print_fields(&saved), print_fields(bytes));
    let reopened = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    assert_eq!(reopened.options.theme, book.options.theme);
}
