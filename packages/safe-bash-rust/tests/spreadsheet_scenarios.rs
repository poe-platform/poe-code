use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 50_000_000;
const FORECAST: &[u8] = include_bytes!("fixtures/forecast-scenarios.xlsx");

fn scenario_fields(bytes: &[u8]) -> Vec<(String, Vec<(String, String)>)> {
    let parts = parse_zip_archive(bytes).unwrap();
    let sheet = parts
        .iter()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let doc = xml::parse(std::str::from_utf8(&sheet.content).unwrap(), None, None).unwrap();
    fn collect(el: &Element, result: &mut Vec<(String, Vec<(String, String)>)>) {
        let tag = el.tag.rsplit(':').next().unwrap();
        if matches!(tag, "scenarios" | "scenario" | "inputCells") {
            let mut attrs = el.attrs.clone();
            attrs.sort();
            result.push((tag.into(), attrs));
        }
        for child in &el.children {
            if let Node::Element(child) = child {
                collect(child, result);
            }
        }
    }
    let mut result = Vec::new();
    for node in &doc.nodes {
        if let Node::Element(el) = node {
            collect(el, &mut result);
        }
    }
    result
}

#[test]
fn forecast_scenarios_survive_repeated_excel_saves_without_applying_them() {
    let expected = scenario_fields(FORECAST);
    assert_eq!(expected.len(), 5);
    let mut book = Spreadsheet::import_xlsx(FORECAST, LIMIT).unwrap();
    for _ in 0..2 {
        assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "400");
        let saved = book.export_xlsx(LIMIT).unwrap();
        assert_eq!(scenario_fields(&saved), expected);
        book = Spreadsheet::import_xlsx(&saved, LIMIT).unwrap();
    }
    let cancelled_units = book.sheets[0].scenarios.as_ref().unwrap().scenarios[1].input_cells[0]
        .value
        .clone()
        .unwrap();
    book.edit(&[(0, 0, 1, &cancelled_units)], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "120");
}

#[test]
fn scenario_attributes_and_input_values_survive_native_save_and_cell_edits() {
    let mut parts = parse_zip_archive(FORECAST).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/worksheets/sheet1.xml")
        .unwrap();
    let text = String::from_utf8(part.content.clone()).unwrap();
    part.content = text.replace("current=\"0\"", "current=\"1\" show=\"0\" sqref=\"B1 C1\"")
        .replace("name=\"Cancelled orders\" count=\"1\"", "name=\"Cancelled &amp; delayed\" count=\"2\" locked=\"1\" hidden=\"0\" user=\"Sales\" comment=\"Keep &quot;original&quot; inputs\"")
        .replace("val=\"12\" />", "val=\"12\" numFmtId=\"0\" deleted=\"0\" undone=\"1\" /><ns0:inputCells r=\"C1\" val=\"Pending &amp; delayed\" />")
        .into_bytes();
    let source = serialize_zip_archive(&parts);
    let book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
    let mut book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    book.edit(&[(0, 0, 1, "50")], LIMIT).unwrap();
    assert_eq!(book.display(0, 1, 1, LIMIT).unwrap(), "500");
    assert_eq!(
        scenario_fields(&book.export_xlsx(LIMIT).unwrap()),
        scenario_fields(&source)
    );
}

#[test]
fn sheets_without_scenarios_remain_without_scenarios() {
    let book = Spreadsheet::new();
    let book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
    assert!(scenario_fields(&book.export_xlsx(LIMIT).unwrap()).is_empty());
}

#[test]
fn deleted_inputs_and_empty_scenario_lists_keep_their_authored_representation() {
    for scenarios in [
        r#"<ns0:scenarios />"#,
        r#"<ns0:scenarios><ns0:scenario name="Clear inputs" count="2"><ns0:inputCells r="B1" deleted="1"/><ns0:inputCells r="C1" val=""/></ns0:scenario></ns0:scenarios>"#,
    ] {
        let mut parts = parse_zip_archive(FORECAST).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/worksheets/sheet1.xml")
            .unwrap();
        let text = String::from_utf8(part.content.clone()).unwrap();
        let start = text.find("<ns0:scenarios").unwrap();
        let end = text.find("</ns0:scenarios>").unwrap() + "</ns0:scenarios>".len();
        part.content = format!("{}{scenarios}{}", &text[..start], &text[end..]).into_bytes();
        let source = serialize_zip_archive(&parts);
        let book = Spreadsheet::import_xlsx(&source, LIMIT).unwrap();
        let mut book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.add_sheet("Unrelated").unwrap();
        assert_eq!(
            scenario_fields(&book.export_xlsx(LIMIT).unwrap()),
            scenario_fields(&source)
        );
    }
}
