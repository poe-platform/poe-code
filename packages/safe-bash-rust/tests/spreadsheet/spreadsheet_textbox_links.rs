use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 64 * 1024 * 1024;
const SOURCE: &[u8] = include_bytes!("../fixtures/drawings/textbox32.xlsx");

fn links(book: &Spreadsheet) -> Vec<String> {
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let mut result = Vec::new();
    drawing
        .rewrite_text_links(&mut { LIMIT }, |formula| {
            result.push(formula.to_owned());
            Ok(formula.to_owned())
        })
        .unwrap();
    result
}

#[test]
fn original_xlsxwriter_link_is_visited_without_changing_bytes() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    assert_eq!(links(&book), ["Sheet2!A1"]);
    let before = book.to_json();
    std::sync::Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap())
        .rewrite_text_links(&mut { LIMIT }, |formula| Ok(formula.to_owned()))
        .unwrap();
    assert_eq!(book.to_json(), before);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), SOURCE);
}

#[test]
fn linked_textbox_tracks_renames_rows_columns_and_reopening() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    book.edit(&[(1, 0, 0, "Forecast")], LIMIT).unwrap();
    book.rename_sheet(1, "Manager's forecast", LIMIT).unwrap();
    assert_eq!(links(&book), ["'Manager''s forecast'!A1"]);
    book.edit_axis(1, false, 0, 2, LIMIT).unwrap();
    book.edit_axis(1, true, 0, 3, LIMIT).unwrap();
    assert_eq!(links(&book), ["'Manager''s forecast'!D3"]);
    let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    let book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(links(&book), ["'Manager''s forecast'!D3"]);
    assert_eq!(book.input(1, 2, 3), "Forecast");
}

#[test]
fn deleting_linked_cells_or_sheets_marks_the_link_invalid() {
    for delete_sheet in [false, true] {
        let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
        if delete_sheet {
            book.delete_sheet(1, LIMIT).unwrap();
        } else {
            book.edit_axis(1, false, 0, -1, LIMIT).unwrap();
        }
        assert!(links(&book)[0].contains("#REF!"), "{:?}", links(&book));
        let book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert!(links(&book)[0].contains("#REF!"));
    }
}

#[test]
fn drawing_link_mapping_is_namespace_aware_ordered_and_atomic() {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let source = String::from_utf8(part.content.clone())
        .unwrap()
        .replace("xdr:", "d:")
        .replace("xmlns:xdr=", "xmlns:d=");
    let start = source.find("<d:twoCellAnchor").unwrap();
    let end = source.find("</d:twoCellAnchor>").unwrap() + "</d:twoCellAnchor>".len();
    let second = source[start..end]
        .replace("Sheet2!A1", "Sheet2!B2")
        .replace("id=\"2\"", "id=\"3\"");
    let third = second
        .replace("Sheet2!B2", "")
        .replace("id=\"3\"", "id=\"4\"");
    // Unrelated namespaces and an empty textlink are not spreadsheet formulas.
    part.content = source.replace("</d:wsDr>", &format!(
        "{second}{third}<ext:sp xmlns:ext=\"urn:example\" textlink=\"not a formula\"/></d:wsDr>"
    )).into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    assert_eq!(links(&book), ["Sheet2!A1", "Sheet2!B2"]);
    let before = book.to_json();
    let drawing = std::sync::Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    let mut count = 0;
    assert!(
        drawing
            .rewrite_text_links(&mut { LIMIT }, |_| {
                count += 1;
                if count == 2 {
                    Err("stop".into())
                } else {
                    Ok("Sheet2!C3".into())
                }
            })
            .is_err()
    );
    assert_eq!(count, 2);
    assert_eq!(book.to_json(), before);
    assert!(
        std::sync::Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap())
            .rewrite_text_links(&mut 0, |s| Ok(s.to_owned()))
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}
