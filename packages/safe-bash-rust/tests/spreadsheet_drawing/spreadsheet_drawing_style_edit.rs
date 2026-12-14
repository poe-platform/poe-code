//! DrawingML style edits: Apache POI TestXSLFSimpleShape.testLineStyles / testFill,
//! 52401ba0d834014c098a60873f24022ee401df3f (Apache-2.0), applied to the existing
//! XlsxWriter textbox fixtures. Other properties and package parts must survive.
use safe_bash_rust::commands::{
    codecs::{parse_zip_archive, serialize_zip_archive},
    spreadsheet::{DrawingPaint, DrawingStyleEdit, Spreadsheet},
};
use std::sync::Arc;
const LIMIT: usize = 64 * 1024 * 1024;
const SOURCE: &[u8] = include_bytes!("../fixtures/drawings/textbox01.xlsx");

#[test]
fn shape_styles_preserve_text_geometry_and_excel_roundtrips() {
    let mut book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let before = drawing.text_boxes(0, &mut { LIMIT }).unwrap();
    let anchors = drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
    let style = drawing.shape_styles(0, &mut { LIMIT }).unwrap().remove(0);
    assert_eq!(style.name, "TextBox 1");
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), SOURCE);
    assert_eq!(
        drawing
            .set_shape_style(
                0,
                0,
                &[
                    DrawingStyleEdit::Fill(DrawingPaint::Rgb("FF0000".into())),
                    DrawingStyleEdit::Outline(DrawingPaint::Rgb("00FF00".into())),
                    DrawingStyleEdit::Width(Some(127000)),
                    DrawingStyleEdit::Dash(Some("dash".into())),
                ],
                &mut { LIMIT }
            )
            .unwrap(),
        [(0, 0)]
    );
    assert_eq!(
        drawing.text_boxes(0, &mut { LIMIT }).unwrap()[0].body,
        before[0].body
    );
    assert_eq!(
        drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap(),
        anchors
    );
    book.sheets[0].drawing = Some(Arc::new(drawing));
    // Invalidate the original ZIP through a normal editor mutation as well.
    book.edit(&[(0, 0, 0, "Edited")], LIMIT).unwrap();
    for saved in [
        &book,
        &Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap(),
        &Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        let style = saved.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .shape_styles(0, &mut { LIMIT })
            .unwrap()
            .remove(0);
        assert_eq!(style.fill, Some(DrawingPaint::Rgb("FF0000".into())));
        assert_eq!(style.outline, DrawingPaint::Rgb("00FF00".into()));
        assert_eq!(style.width, Some(127000));
        assert_eq!(style.dash.as_deref(), Some("dash"));
    }
}

#[test]
fn unchanged_and_rejected_styles_leave_the_package_intact() {
    let book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let original = book.to_json();
    for (edits, limit) in [
        (
            vec![DrawingStyleEdit::Fill(DrawingPaint::Rgb("invalid".into()))],
            LIMIT,
        ),
        (vec![DrawingStyleEdit::Width(Some(20116801))], LIMIT),
        (vec![DrawingStyleEdit::Dash(Some("custom".into()))], LIMIT),
        (vec![DrawingStyleEdit::Fill(DrawingPaint::Custom)], LIMIT),
        (vec![DrawingStyleEdit::Fill(DrawingPaint::None)], 32),
        (
            vec![
                DrawingStyleEdit::Width(Some(0)),
                DrawingStyleEdit::Width(None),
            ],
            LIMIT,
        ),
    ] {
        let mut changed = Spreadsheet::from_json(&original, LIMIT).unwrap();
        let drawing = Arc::make_mut(changed.sheets[0].drawing.as_mut().unwrap());
        assert!(
            drawing
                .set_shape_style(0, 0, &edits, &mut { limit })
                .is_err()
        );
        assert_eq!(changed.to_json(), original);
    }
    let mut changed = Spreadsheet::from_json(&original, LIMIT).unwrap();
    let drawing = Arc::make_mut(changed.sheets[0].drawing.as_mut().unwrap());
    assert!(
        drawing
            .set_shape_style(0, 0, &[], &mut { LIMIT })
            .unwrap()
            .is_empty()
    );
    assert_eq!(changed.to_json(), original);
}

#[test]
fn poi_line_and_fill_cases_keep_reset_separate_from_hairlines() {
    let book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    for color in [
        DrawingPaint::None,
        DrawingPaint::Rgb("FF0000".into()),
        DrawingPaint::Rgb("404040".into()),
        DrawingPaint::Automatic,
    ] {
        drawing
            .set_shape_style(0, 0, &[DrawingStyleEdit::Fill(color.clone())], &mut {
                LIMIT
            })
            .unwrap();
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].fill,
            Some(color)
        );
    }
    for color in [
        DrawingPaint::None,
        DrawingPaint::Rgb("FF0000".into()),
        DrawingPaint::Rgb("0000FF".into()),
        DrawingPaint::Automatic,
    ] {
        drawing
            .set_shape_style(0, 0, &[DrawingStyleEdit::Outline(color.clone())], &mut {
                LIMIT
            })
            .unwrap();
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].outline,
            color
        );
    }
    // POI's 1 and 5.5 points map to 12700 and 69850 EMUs. Unlike POI's
    // zero-as-reset API, the native API retains OOXML's real zero-width line.
    for width in [Some(12700), Some(69850), Some(0), None] {
        drawing
            .set_shape_style(0, 0, &[DrawingStyleEdit::Width(width)], &mut { LIMIT })
            .unwrap();
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].width,
            width
        );
    }
    for dash in [Some("solid"), Some("dashDot"), Some("lgDashDot"), None] {
        drawing
            .set_shape_style(
                0,
                0,
                &[DrawingStyleEdit::Dash(dash.map(str::to_owned))],
                &mut { LIMIT },
            )
            .unwrap();
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0]
                .dash
                .as_deref(),
            dash
        );
    }
}

fn authored(properties: &str, alternate: Option<bool>) -> Spreadsheet {
    let mut parts = parse_zip_archive(SOURCE).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let mut xml = String::from_utf8(part.content.clone()).unwrap();
    if !properties.is_empty() {
        let start = xml.find("</xdr:spPr>").unwrap();
        xml.insert_str(start, properties);
    }
    if let Some(image_fallback) = alternate {
        let start = xml.find("<xdr:twoCellAnchor").unwrap();
        let end = xml.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
        let anchor = &xml[start..end];
        let mut fallback = anchor.to_owned();
        if image_fallback {
            let a = fallback.find("<xdr:sp ").unwrap();
            let b = fallback.find("</xdr:sp>").unwrap() + "</xdr:sp>".len();
            fallback.replace_range(a..b, "<xdr:pic/>");
        }
        xml = format!(
            r#"{}<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="xdr">{anchor}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent>{anchor}{}"#,
            &xml[..start],
            &xml[end..]
        );
    }
    part.content = xml.into_bytes();
    Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap()
}

#[test]
fn styles_update_alternatives_atomically_and_leave_sibling_objects_alone() {
    let mut book = authored("", Some(false));
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    let sibling = drawing
        .shape_styles(2, &mut { LIMIT })
        .unwrap()
        .remove(0)
        .properties;
    assert_eq!(
        drawing
            .set_shape_style(0, 0, &[DrawingStyleEdit::Fill(DrawingPaint::None)], &mut {
                LIMIT
            })
            .unwrap(),
        [(0, 0), (1, 0)]
    );
    for object in [0, 1] {
        assert_eq!(
            drawing.shape_styles(object, &mut { LIMIT }).unwrap()[0].fill,
            Some(DrawingPaint::None)
        );
    }
    assert_eq!(
        drawing.shape_styles(2, &mut { LIMIT }).unwrap()[0].properties,
        sibling
    );
    let mut book = authored("", Some(true));
    let before = book.to_json();
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    assert!(
        drawing
            .set_shape_style(0, 0, &[DrawingStyleEdit::Fill(DrawingPaint::None)], &mut {
                LIMIT
            })
            .is_err()
    );
    assert_eq!(book.to_json(), before);
}

#[test]
fn group_children_connectors_and_images_have_independent_style_capabilities() {
    for (bytes, connector) in [
        (
            include_bytes!("../fixtures/drawings/group.xlsx").as_slice(),
            false,
        ),
        (
            include_bytes!("../fixtures/drawings/connector.xlsx").as_slice(),
            true,
        ),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
        let before = drawing.shape_styles(0, &mut { LIMIT }).unwrap();
        let selected = before.len() - 1;
        assert_eq!(before[selected].fill.is_none(), connector);
        drawing
            .set_shape_style(
                0,
                selected,
                &[DrawingStyleEdit::Outline(DrawingPaint::Rgb(
                    "123456".into(),
                ))],
                &mut { LIMIT },
            )
            .unwrap();
        let after = drawing.shape_styles(0, &mut { LIMIT }).unwrap();
        assert_eq!(after[selected].outline, DrawingPaint::Rgb("123456".into()));
        for index in 0..selected {
            assert_eq!(before[index].properties, after[index].properties);
        }
        if connector {
            assert!(
                drawing
                    .set_shape_style(
                        0,
                        selected,
                        &[DrawingStyleEdit::Fill(DrawingPaint::None)],
                        &mut { LIMIT }
                    )
                    .is_err()
            );
            assert!(drawing.text_boxes(0, &mut { LIMIT }).unwrap().is_empty());
        }
    }
    let book =
        Spreadsheet::import_xlsx(include_bytes!("../fixtures/drawings/image01.xlsx"), LIMIT).unwrap();
    assert!(
        book.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .shape_styles(0, &mut { LIMIT })
            .unwrap()
            .is_empty()
    );
}

#[test]
fn duplicate_paints_are_custom_until_explicitly_replaced() {
    let book = authored("<a:noFill/>", None);
    let mut parts = parse_zip_archive(&book.export_xlsx(LIMIT).unwrap()).unwrap();
    for part in &mut parts {
        if part.name == "xl/drawings/drawing1.xml" {
            part.content = String::from_utf8(part.content.clone())
                .unwrap()
                .replace(
                    "<a:solidFill><a:schemeClr val=\"lt1\"/></a:solidFill>",
                    "<a:noFill/>",
                )
                .into_bytes();
        }
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    drawing
        .set_shape_style(0, 0, &[DrawingStyleEdit::Fill(DrawingPaint::None)], &mut {
            LIMIT
        })
        .unwrap();
    // The duplicate choice is removed even if one existing choice matches.
    assert_eq!(
        drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].fill,
        Some(DrawingPaint::None)
    );
    let xml = &drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].properties;
    assert_eq!(xml.matches("solidFill").count(), 2); // outline only
    assert_eq!(xml.matches("noFill").count(), 1);
}

#[test]
fn replay_styles_targets_each_alternate_without_overwriting_its_peer() {
    let mut book = authored("", Some(false));
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    for (object, color) in [(0, "123456"), (1, "654321")] {
        drawing
            .restore_shape_style(
                object,
                0,
                &[DrawingStyleEdit::Fill(DrawingPaint::Rgb(color.into()))],
                &mut { LIMIT },
            )
            .unwrap();
    }
    for (object, color) in [(0, "123456"), (1, "654321")] {
        assert_eq!(
            drawing.shape_styles(object, &mut { LIMIT }).unwrap()[0].fill,
            Some(DrawingPaint::Rgb(color.into()))
        );
    }
}

#[test]
fn partial_edits_preserve_theme_transforms_effects_and_extensions() {
    let mut book = authored(
        r#"<a:effectLst><a:glow rad="42"><a:srgbClr val="123456"/></a:glow></a:effectLst><a:extLst><a:ext uri="retained"><p:data xmlns:p="urn:example"/></a:ext></a:extLst>"#,
        None,
    );
    let drawing = Arc::make_mut(book.sheets[0].drawing.as_mut().unwrap());
    let before = drawing.shape_styles(0, &mut { LIMIT }).unwrap().remove(0);
    assert_eq!(before.fill, Some(DrawingPaint::Custom));
    assert_eq!(before.outline, DrawingPaint::Custom);
    drawing
        .set_shape_style(
            0,
            0,
            &[
                DrawingStyleEdit::Width(Some(69850)),
                DrawingStyleEdit::Dash(Some("lgDashDot".into())),
            ],
            &mut { LIMIT },
        )
        .unwrap();
    let after = drawing.shape_styles(0, &mut { LIMIT }).unwrap().remove(0);
    assert_eq!(after.fill, before.fill);
    assert_eq!(after.outline, before.outline);
    for content in [
        "<a:shade val=\"50000\"/>",
        "cmpd=\"sng\"",
        "<a:effectLst>",
        "<a:glow rad=\"42\">",
        "<p:data xmlns:p=\"urn:example\"/>",
    ] {
        assert!(after.properties.contains(content), "{content}");
    }
    let snapshot = drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0]
        .properties
        .clone();
    assert!(
        drawing
            .set_shape_style(
                0,
                0,
                &[
                    DrawingStyleEdit::Width(Some(69850)),
                    DrawingStyleEdit::Dash(Some("lgDashDot".into()))
                ],
                &mut { LIMIT }
            )
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].properties,
        snapshot
    );
    for (object, index) in [(999, 0), (0, 999)] {
        assert!(
            drawing
                .set_shape_style(object, index, &[DrawingStyleEdit::Width(None)], &mut {
                    LIMIT
                })
                .is_err()
        );
        assert_eq!(
            drawing.shape_styles(0, &mut { LIMIT }).unwrap()[0].properties,
            snapshot
        );
    }
}
