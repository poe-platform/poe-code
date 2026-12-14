use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};

const LIMIT: usize = 64 * 1024 * 1024;
const MIXED: &[u8] = include_bytes!("../fixtures/buttons/button12.xlsx");
const BUTTON: &[u8] = include_bytes!("../fixtures/buttons/button01.xlsx");

fn elements<'a>(nodes: &'a [Node], name: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for node in nodes {
        if let Node::Element(e) = node {
            if e.tag.rsplit(':').next() == Some(name) {
                found.push(e);
            }
            found.extend(elements(&e.children, name));
        }
    }
    found
}

fn attribute<'a>(e: &'a Element, name: &str) -> Option<&'a str> {
    e.attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

fn signature(e: &Element) -> String {
    let mut out = format!("{} {:?}", e.tag, e.attrs);
    for node in &e.children {
        match node {
            Node::Element(e) => out.push_str(&signature(e)),
            Node::Text(text, _) | Node::Cdata(text) if !text.trim().is_empty() => {
                out.push_str(text.trim())
            }
            _ => (),
        }
    }
    out
}

fn shapes(bytes: &[u8], kind: &str) -> Vec<String> {
    let mut found = Vec::new();
    for part in parse_zip_archive(bytes)
        .unwrap()
        .iter()
        .filter(|p| p.name.ends_with(".vml"))
    {
        let doc = xml::parse(std::str::from_utf8(&part.content).unwrap(), None, None).unwrap();
        for shape in elements(&doc.nodes, "shape") {
            if elements(&shape.children, "ClientData")
                .iter()
                .any(|e| attribute(e, "ObjectType") == Some(kind))
            {
                found.push(signature(shape));
            }
        }
    }
    found.sort();
    found
}

#[test]
fn original_xlsxwriter_buttons_survive_json_and_edited_exports() {
    for source in [
        BUTTON,
        include_bytes!("../fixtures/buttons/button02.xlsx"),
        include_bytes!("../fixtures/buttons/button03.xlsx"),
        include_bytes!("../fixtures/buttons/button04.xlsx"),
        include_bytes!("../fixtures/buttons/button05.xlsx"),
        include_bytes!("../fixtures/buttons/button08.xlsx"),
        include_bytes!("../fixtures/buttons/button09.xlsx"),
        include_bytes!("../fixtures/buttons/button10.xlsx"),
        include_bytes!("../fixtures/buttons/button11.xlsx"),
        MIXED,
        include_bytes!("../fixtures/buttons/button15.xlsx"),
    ] {
        let expected = shapes(source, "Button");
        assert!(!expected.is_empty());
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
        let mut book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.edit(&[(0, 20, 4, "Edited value")], LIMIT).unwrap();
        let output = book.export_xlsx(LIMIT).unwrap();
        assert_eq!(shapes(&output, "Button"), expected);
        assert_eq!(shapes(&output, "Note").len(), shapes(source, "Note").len());
        let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert_eq!(reopened.input(0, 20, 4), "Edited value");
        assert_eq!(
            shapes(&reopened.export_xlsx(LIMIT).unwrap(), "Button"),
            expected
        );
    }
}

#[test]
fn removing_notes_does_not_remove_buttons_or_resurrect_original_notes() {
    let mut book = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
    for sheet in &mut book.sheets {
        sheet.comments.clear();
    }
    book.edit(&[(0, 0, 0, "Updated")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(shapes(&output, "Button"), shapes(MIXED, "Button"));
    assert!(shapes(&output, "Note").is_empty());
    assert!(
        !parse_zip_archive(&output)
            .unwrap()
            .iter()
            .any(|p| p.name.starts_with("xl/comments"))
    );
}

#[test]
fn deleting_button_sheet_removes_its_drawing_relationship() {
    let mut book = Spreadsheet::import_xlsx(BUTTON, LIMIT).unwrap();
    book.add_sheet("Keep").unwrap();
    book.rename_sheet(0, "Buttons", LIMIT).unwrap();
    assert_eq!(
        shapes(&book.export_xlsx(LIMIT).unwrap(), "Button"),
        shapes(BUTTON, "Button")
    );
    book.delete_sheet(0, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert!(shapes(&output, "Button").is_empty());
    assert!(
        !parse_zip_archive(&output)
            .unwrap()
            .iter()
            .any(|p| p.name.ends_with(".vml"))
    );
}

fn mutate_vml(rewrite: impl Fn(&str) -> String) -> Vec<u8> {
    let mut parts = parse_zip_archive(BUTTON).unwrap();
    for part in &mut parts {
        if part.name.ends_with(".vml") {
            part.content = rewrite(std::str::from_utf8(&part.content).unwrap()).into_bytes();
        }
    }
    serialize_zip_archive(&parts)
}

#[test]
fn malformed_controls_and_missing_dependencies_are_rejected_without_data_loss() {
    for source in [
        mutate_vml(|s| s.replace("<v:fill", "<v:imagedata o:relid=\"missing\"/><v:fill")),
        mutate_vml(|s| s.replace("2, 0, 1, 0, 3, 0, 2, 0", "16384, 0, 1, 0, 16385, 0, 2, 0")),
        mutate_vml(|s| s.replace("width:48pt", "width:-48pt")),
    ] {
        assert!(Spreadsheet::import_xlsx(&source, LIMIT).is_err());
    }
}

fn anchors(bytes: &[u8]) -> Vec<[i64; 8]> {
    let mut found = Vec::new();
    for part in parse_zip_archive(bytes)
        .unwrap()
        .iter()
        .filter(|p| p.name.ends_with(".vml"))
    {
        let doc = xml::parse(std::str::from_utf8(&part.content).unwrap(), None, None).unwrap();
        for data in elements(&doc.nodes, "ClientData")
            .into_iter()
            .filter(|e| attribute(e, "ObjectType") == Some("Button"))
        {
            let anchor = elements(&data.children, "Anchor")[0];
            let text: String = anchor
                .children
                .iter()
                .filter_map(|n| match n {
                    Node::Text(s, _) => Some(s.as_str()),
                    _ => None,
                })
                .collect();
            found.push(
                text.split(',')
                    .map(|v| v.trim().parse().unwrap())
                    .collect::<Vec<_>>()
                    .try_into()
                    .unwrap(),
            );
        }
    }
    found
}

#[test]
fn button_movement_and_sizing_follow_excel_anchor_flags() {
    for (flags, expected) in [
        ("", [2, 0, 1, 0, 3, 0, 2, 0]),
        ("<x:MoveWithCells/>", [3, 0, 2, 0, 4, 0, 3, 0]),
        (
            "<x:MoveWithCells/><x:SizeWithCells/>",
            [3, 0, 2, 0, 5, 0, 4, 0],
        ),
        (
            "<x:MoveWithCells>False</x:MoveWithCells><x:SizeWithCells>False</x:SizeWithCells>",
            [2, 0, 1, 0, 3, 0, 2, 0],
        ),
    ] {
        let bytes = mutate_vml(|s| s.replace("<x:Anchor>", &format!("{flags}<x:Anchor>")));
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
        book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
        // Insert within the moved rectangle: only SizeWithCells expands it.
        book.edit_axis(0, true, 4, 1, LIMIT).unwrap();
        book.edit_axis(0, false, 3, 1, LIMIT).unwrap();
        assert_eq!(
            anchors(&book.export_xlsx(LIMIT).unwrap()),
            [expected],
            "{flags}"
        );
        book.edit_axis(0, true, 4, -1, LIMIT).unwrap();
        book.edit_axis(0, false, 3, -1, LIMIT).unwrap();
        book.edit_axis(0, true, 0, -1, LIMIT).unwrap();
        book.edit_axis(0, false, 0, -1, LIMIT).unwrap();
        assert_eq!(anchors(&book.export_xlsx(LIMIT).unwrap()), anchors(BUTTON));
    }
}

#[test]
fn fixed_buttons_keep_their_physical_position_after_resizing_cells() {
    let mut book = Spreadsheet::import_xlsx(BUTTON, LIMIT).unwrap();
    book.sheets[0].columns.entry(0).or_default().size = Some(96.);
    book.sheets[0].rows.entry(0).or_default().size = Some(30.);
    book.edit(&[(0, 0, 0, "Resized")], LIMIT).unwrap();
    assert_eq!(
        anchors(&book.export_xlsx(LIMIT).unwrap()),
        [[1, 0, 0, 20, 2, 0, 1, 0]]
    );
}

#[test]
fn json_and_export_validate_button_data_and_budgets() {
    for bad in ["<xml/>", "<xml><broken></xml>"] {
        let mut book = Spreadsheet::new();
        book.sheets[0].legacy_buttons = Some(bad.into());
        assert!(Spreadsheet::from_json(&book.to_json(), LIMIT).is_err());
        assert!(book.export_xlsx(LIMIT).is_err());
    }
    let book = Spreadsheet::import_xlsx(BUTTON, LIMIT).unwrap();
    assert!(Spreadsheet::from_json(&book.to_json(), 512).is_err());
    assert!(book.export_xlsx(512).is_err());
}

#[test]
fn generated_notes_keep_their_namespaces_with_alternate_button_prefixes() {
    let bytes = mutate_vml(|s| {
        s.replace("xmlns:v=", "xmlns:buttonShape=")
            .replace("v:", "buttonShape:")
            .replace("xmlns:x=", "xmlns:buttonData=")
            .replace("x:", "buttonData:")
    });
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    let mut notes = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
    book.sheets[0].comments = std::mem::take(&mut notes.sheets[0].comments);
    // This exercises generated note boxes, independent of the source drawing.
    for note in &mut book.sheets[0].comments {
        note.vml = None;
    }
    book.edit(&[(0, 0, 0, "Changed")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(shapes(&output, "Button"), shapes(&bytes, "Button"));
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    assert_eq!(reopened.sheets[0].comments.len(), 1);
}

#[test]
fn distant_axis_edits_keep_authored_button_xml_unchanged() {
    let mut book = Spreadsheet::import_xlsx(BUTTON, LIMIT).unwrap();
    let original = book.sheets[0].legacy_buttons.clone();
    book.edit_axis(0, false, 100, 1, LIMIT).unwrap();
    assert_eq!(book.sheets[0].legacy_buttons, original);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), BUTTON);
}

#[test]
fn deleting_an_offset_anchor_keeps_button_dimensions_valid() {
    let bytes = mutate_vml(|s| {
        s.replace(
            "<x:Anchor>",
            "<x:MoveWithCells/><x:SizeWithCells/><x:Anchor>",
        )
        .replace("2, 0, 1, 0, 3, 0, 2, 0", "2, 8, 1, 0, 3, 0, 2, 0")
        .replace("margin-left:96pt", "margin-left:102pt")
        .replace("width:48pt", "width:42pt")
    });
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    book.edit_axis(0, true, 2, -1, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(anchors(&output), [[2, 0, 1, 0, 2, 0, 2, 0]]);
    Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
}

#[test]
fn bound_placements_project_without_changing_button_content_or_movement_mode() {
    use safe_bash_rust::commands::spreadsheet::{
        DrawingAnchor, legacy_button_anchors, set_legacy_button_anchors,
    };
    for flags in [
        "",
        "<x:MoveWithCells/>",
        "<x:MoveWithCells/><x:SizeWithCells/>",
    ] {
        let bytes = mutate_vml(|s| s.replace("<x:Anchor>", &format!("{flags}<x:Anchor>")));
        let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        let source = book.sheets[0].legacy_buttons.as_ref().unwrap();
        let mut anchors = legacy_button_anchors(source, &mut { LIMIT }).unwrap();
        assert_eq!(
            set_legacy_button_anchors(source, &book.sheets[0], &anchors, &mut { LIMIT }).unwrap(),
            *source
        );
        match &mut anchors[0] {
            DrawingAnchor::Absolute { y, .. } => *y += 2 * 15 * 12700,
            DrawingAnchor::OneCell { from, .. } => from.row += 2,
            DrawingAnchor::TwoCell { from, to } => {
                from.row += 2;
                to.row += 2;
            }
        }
        let moved =
            set_legacy_button_anchors(source, &book.sheets[0], &anchors, &mut { LIMIT }).unwrap();
        assert!(moved.contains("Button1_Click") && moved.contains("Button 1"));
        assert_eq!(
            legacy_button_anchors(&moved, &mut { LIMIT }).unwrap(),
            anchors
        );
        assert!(set_legacy_button_anchors(source, &book.sheets[0], &[], &mut { LIMIT }).is_err());
        assert!(set_legacy_button_anchors(source, &book.sheets[0], &anchors, &mut { 1 }).is_err());
        book.sheets[0].legacy_buttons = Some(moved);
        let exported = book.export_xlsx(LIMIT).unwrap();
        let restored = Spreadsheet::import_xlsx(&exported, LIMIT).unwrap();
        assert_eq!(
            legacy_button_anchors(restored.sheets[0].legacy_buttons.as_ref().unwrap(), &mut {
                LIMIT
            })
            .unwrap(),
            anchors
        );
    }
}

#[test]
fn buttons_without_explicit_margins_keep_their_cell_anchors() {
    let bytes = mutate_vml(|s| s.replace("margin-left:96pt;", ""));
    assert_ne!(bytes, BUTTON);
    let mut book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
    assert!(book.sheets[0].legacy_drawing.is_some());
    book.edit(&[(0, 20, 0, "Edited")], LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    assert_eq!(anchors(&output), anchors(&bytes));
    Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
}
