//! DrawingML text regressions, including Apache POI cases from
//! 52401ba0d834014c098a60873f24022ee401df3f: TestXSSFDrawing.testRichText,
//! testRichTextFontAndColor, testSetAddMultipleParagraphs, and
//! TestXSLFTextShape.testClearTextLeavesOneEmptyParagraph (Apache-2.0).
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::Spreadsheet,
};
use std::sync::Arc;
const LIMIT: usize = 64 * 1024 * 1024;
const SOURCE: &[u8] = include_bytes!("../fixtures/drawings/textbox01.xlsx");

fn workbook(body: &str) -> Spreadsheet {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(part.content.clone()).unwrap();
    let start = xml.find("<xdr:txBody>").unwrap();
    let end = xml.find("</xdr:txBody>").unwrap() + "</xdr:txBody>".len();
    part.content = format!(
        "{}<xdr:txBody><a:bodyPr wrap=\"square\"/><a:lstStyle/>{body}</xdr:txBody>{}",
        &xml[..start],
        &xml[end..]
    )
    .into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}
fn rewrite(book: &mut Spreadsheet, object: usize, index: usize, text: &str, unlink: bool) {
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    drawing
        .replace_text(object, index, text, unlink, &mut { LIMIT })
        .unwrap();
    book.sheets[0].drawing = Some(Arc::new(drawing));
}

#[test]
fn original_textboxes_are_inspectable_without_changing_their_excel_bytes() {
    let book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let items = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].index, 0);
    assert_eq!(items[0].name, "TextBox 1");
    assert_eq!(items[0].text, "This is some text");
    assert!(items[0].link.is_none());
    let fixtures = [
        include_bytes!("../fixtures/drawings/textbox01.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox02.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox03.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox04.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox05.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox06.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox07.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox08.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox09.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox10.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox11.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox12.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox13.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox14.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox15.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox16.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox17.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox18.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox19.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox20.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox21.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox22.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox23.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox24.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox25.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox26.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox27.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox28.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox29.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox30.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox31.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox32.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox33.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox34.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox35.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox36.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox37.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox38.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox39.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox40.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox41.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox42.xlsx").as_slice(),
        include_bytes!("../fixtures/drawings/textbox43.xlsx").as_slice(),
    ];
    for bytes in fixtures {
        let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let mut count = 0;
        for sheet in &book.sheets {
            if let Some(drawing) = &sheet.drawing {
                for ordinal in 0..drawing.anchors(sheet, &mut { LIMIT }).unwrap().len() {
                    count += drawing.text_boxes(ordinal, &mut { LIMIT }).unwrap().len();
                }
            }
        }
        assert!(count > 0);
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), bytes);
    }
}

#[test]
fn poi_rich_text_font_color_and_independent_changes_preserve_unedited_runs() {
    let middle = r#"<a:r><a:rPr b="1" i="1" u="sng"><a:solidFill><a:srgbClr val="008080"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t>Test String</a:t></a:r>"#;
    let mut book = workbook(&format!(
        r#"<a:p><a:pPr algn="ctr"/><a:r><a:rPr sz="1400"/><a:t>Before </a:t></a:r>{middle}<a:r><a:rPr sz="1800"/><a:t> After</a:t></a:r></a:p>"#
    ));
    rewrite(&mut book, 0, 0, "Start Test String Finish", false);
    let item = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap()
        .remove(0);
    assert_eq!(item.text, "Start Test String Finish");
    assert!(
        item.body.contains(middle),
        "Unaffected rich text changed: {}",
        item.body
    );
    assert!(item.body.contains("algn=\"ctr\""));
    let output = book.export_xlsx(LIMIT).unwrap();
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    assert_eq!(
        reopened.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .text_boxes(0, &mut { LIMIT })
            .unwrap()[0]
            .text,
        item.text
    );
}

#[test]
fn poi_multiple_paragraphs_unicode_empty_paragraphs_and_clear_text_round_trip() {
    let mut book = workbook("<a:p><a:r><a:t>Line 1</a:t></a:r></a:p>");
    for text in [
        "Line 1\nLine 2\nLine 3",
        "\n日本語 👩🏽‍💻 & <text>\n\n",
        "",
        "Restored\n",
    ] {
        rewrite(&mut book, 0, 0, text, false);
        let item = book.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .text_boxes(0, &mut { LIMIT })
            .unwrap()
            .remove(0);
        assert_eq!(item.text, text);
        if text.is_empty() {
            assert_eq!(
                item.body.matches("<a:p>").count() + item.body.matches("<a:p/").count(),
                1
            );
        }
        let bytes = book.export_xlsx(LIMIT).unwrap();
        book = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        assert_eq!(
            book.sheets[0]
                .drawing
                .as_ref()
                .unwrap()
                .text_boxes(0, &mut { LIMIT })
                .unwrap()[0]
                .text,
            text
        );
    }
}

#[test]
fn soft_breaks_and_fields_survive_unrelated_edits_and_field_edits_become_literal_runs() {
    let field = r#"<a:fld id="{field-id}" type="datetime1"><a:rPr b="1"/><a:t>2026</a:t></a:fld>"#;
    let mut book = workbook(&format!(
        "<a:p><a:r><a:t>Before</a:t></a:r><a:br/>{field}<a:r><a:t> After</a:t></a:r></a:p>"
    ));
    rewrite(&mut book, 0, 0, "Start\n2026 Finish", false);
    let item = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap()
        .remove(0);
    assert!(item.body.contains(field));
    assert!(item.body.contains("<a:br"));
    rewrite(&mut book, 0, 0, "Start\n2027 Finish", false);
    let item = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap()
        .remove(0);
    assert!(!item.body.contains("<a:fld"));
    assert!(item.body.contains("b=\"1\""));
}

#[test]
fn linked_text_requires_explicit_unlink_and_other_group_children_are_untouched() {
    let mut linked =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/drawings/textbox32.xlsx"), LIMIT)
            .unwrap();
    let original = linked.to_json();
    let mut drawing = linked.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    assert!(
        drawing.text_boxes(0, &mut { LIMIT }).unwrap()[0]
            .link
            .is_some()
    );
    assert!(
        drawing
            .replace_text(0, 0, "Local caption", false, &mut { LIMIT })
            .is_err()
    );
    linked.sheets[0].drawing = Some(Arc::new(drawing));
    assert_eq!(linked.to_json(), original);
    rewrite(&mut linked, 0, 0, "Local caption", true);
    let item = linked.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap()
        .remove(0);
    assert_eq!(item.text, "Local caption");
    assert!(item.link.is_none());
    let mut groups =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/drawings/groups.xlsx"), LIMIT).unwrap();
    let before = groups.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap();
    assert!(before.len() >= 2);
    rewrite(&mut groups, 0, 1, "Second child", false);
    let after = groups.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap();
    assert_eq!(after[0].body, before[0].body);
    assert_eq!(after[1].text, "Second child");
}

#[test]
fn text_body_snapshots_keep_namespaces_and_restore_without_losing_rich_text() {
    let mut book = workbook(
        r#"<a:p xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><a:pPr algn="r"/><a:r><a:rPr b="1"/><a:t>Old</a:t></a:r></a:p>"#,
    );
    let original = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap()
        .remove(0);
    rewrite(&mut book, 0, 0, "New text", false);
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    drawing
        .restore_text(0, 0, &original.body, false, &mut { LIMIT })
        .unwrap();
    assert_eq!(
        drawing.text_boxes(0, &mut { LIMIT }).unwrap()[0].text,
        "Old"
    );
    assert!(
        drawing.text_boxes(0, &mut { LIMIT }).unwrap()[0]
            .body
            .contains("b=\"1\"")
    );
}

#[test]
fn unchanged_and_rejected_text_edits_preserve_original_package_atomically() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    rewrite(&mut book, 0, 0, "This is some text", false);
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), SOURCE);
    let original = book.to_json();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    for (object, index, text, budget) in [
        (2, 0, "New", LIMIT),
        (0, 2, "New", LIMIT),
        (0, 0, "Invalid\0text", LIMIT),
        (0, 0, "New", 0),
        (0, 0, "New", 128),
    ] {
        assert!(
            drawing
                .replace_text(object, index, text, false, &mut { budget })
                .is_err()
        );
        book.sheets[0].drawing = Some(Arc::new(drawing.clone()));
        assert_eq!(book.to_json(), original);
    }
    assert!(
        drawing
            .restore_text(0, 0, "<unrelated/>", false, &mut { LIMIT })
            .is_err()
    );
}

fn alternate_text(image_fallback: bool) -> Spreadsheet {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(part.content.clone()).unwrap();
    let start = xml.find("<xdr:twoCellAnchor").unwrap();
    let end = xml.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
    let anchor = &xml[start..end];
    let mut fallback = anchor.replace("sz=\"1100\"", "sz=\"2200\"");
    if image_fallback {
        let start = fallback.find("<xdr:sp ").unwrap();
        let end = fallback.find("</xdr:sp>").unwrap() + "</xdr:sp>".len();
        fallback.replace_range(start..end, "<xdr:pic/>");
    }
    part.content = format!(r#"{}<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="xdr">{anchor}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent>{anchor}{}"#, &xml[..start], &xml[end..]).into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}

#[test]
fn alternative_text_representations_update_together_and_keep_their_own_formats() {
    let mut book = alternate_text(false);
    rewrite(&mut book, 0, 0, "Revised caption", false);
    let drawing = book.sheets[0].drawing.as_ref().unwrap();
    assert_eq!(
        drawing.text_boxes(0, &mut { LIMIT }).unwrap()[0].text,
        "Revised caption"
    );
    let fallback = drawing.text_boxes(1, &mut { LIMIT }).unwrap().remove(0);
    assert_eq!(fallback.text, "Revised caption");
    assert!(fallback.body.contains("sz=\"2200\""));
    assert_eq!(
        drawing.text_boxes(2, &mut { LIMIT }).unwrap()[0].text,
        "This is some text"
    );
    let mut book = alternate_text(true);
    let original = book.to_json();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    assert!(
        drawing
            .replace_text(0, 0, "New", false, &mut { LIMIT })
            .is_err()
    );
    book.sheets[0].drawing = Some(Arc::new(drawing));
    assert_eq!(book.to_json(), original);
}

#[test]
fn large_insertions_and_sparse_changes_keep_work_bounded_and_content_complete() {
    let mut book = workbook("<a:p><a:endParaRPr b=\"1\"/></a:p>");
    let text = format!("Start {} End", "λ".repeat(12000));
    rewrite(&mut book, 0, 0, &text, false);
    let edited = text.replacen("Start", "Begin", 1).replace("End", "Finish");
    rewrite(&mut book, 0, 0, &edited, false);
    let item = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap()
        .remove(0);
    assert_eq!(item.text, edited);
    assert!(item.body.contains("b=\"1\""));
    for value in [
        "a",
        "b",
        "ab",
        "ba",
        "aa",
        "bb",
        "aba",
        "bab",
        "\n",
        "a\n\nb",
        "日本語😀",
        "  spaced  ",
    ] {
        rewrite(&mut book, 0, 0, value, false);
        assert_eq!(
            book.sheets[0]
                .drawing
                .as_ref()
                .unwrap()
                .text_boxes(0, &mut { LIMIT })
                .unwrap()[0]
                .text,
            value
        );
    }
}

#[test]
fn replacement_returns_all_changed_bodies_for_atomic_document_persistence() {
    let book = alternate_text(false);
    let original = book.sheets[0].drawing.as_ref().unwrap();
    let mut edited = original.as_ref().clone();
    let updates = edited
        .replace_text(0, 0, "Persisted", false, &mut { LIMIT })
        .unwrap();
    assert_eq!(
        updates
            .iter()
            .map(|t| (t.object, t.index))
            .collect::<Vec<_>>(),
        vec![(0, 0), (1, 0)]
    );
    let mut restored = original.as_ref().clone();
    for update in updates {
        restored
            .restore_text(update.object, update.index, &update.body, true, &mut {
                LIMIT
            })
            .unwrap();
    }
    for object in 0..3 {
        let a = restored.text_boxes(object, &mut { LIMIT }).unwrap();
        let b = edited.text_boxes(object, &mut { LIMIT }).unwrap();
        assert_eq!(a[0].body, b[0].body);
        assert_eq!(a[0].text, b[0].text);
    }
    assert!(
        edited
            .replace_text(0, 0, "Persisted", false, &mut { LIMIT })
            .unwrap()
            .is_empty()
    );
}

#[test]
fn inner_shape_alternatives_keep_sibling_shapes_and_reject_unsupported_fallbacks() {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let xml = String::from_utf8(part.content.clone()).unwrap();
    let start = xml.find("<xdr:sp ").unwrap();
    let end = xml.find("</xdr:sp>").unwrap() + "</xdr:sp>".len();
    let shape = &xml[start..end];
    let fallback = shape.replace("sz=\"1100\"", "sz=\"2200\"");
    part.content=format!(r#"{}<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="xdr">{shape}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent>{shape}{}"#,&xml[..start],&xml[end..]).into_bytes();
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    rewrite(&mut book, 0, 0, "Changed inner shape", false);
    let items = book.sheets[0]
        .drawing
        .as_ref()
        .unwrap()
        .text_boxes(0, &mut { LIMIT })
        .unwrap();
    assert_eq!(items.len(), 3);
    assert_eq!(items[0].text, "Changed inner shape");
    assert_eq!(items[1].text, "Changed inner shape");
    assert!(items[1].body.contains("sz=\"2200\""));
    assert_eq!(items[2].text, "This is some text");
}
