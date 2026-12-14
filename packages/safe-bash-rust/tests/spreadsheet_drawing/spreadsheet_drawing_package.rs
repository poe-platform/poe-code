use safe_bash_rust::commands::{codecs::parse_zip_archive, spreadsheet::Spreadsheet};
const LIMIT: usize = 64 * 1024 * 1024;
const IMAGE: &[u8] = include_bytes!("../fixtures/drawings/image01.xlsx");

#[test]
fn original_xlsxwriter_drawings_survive_json_and_edited_exports() {
    for source in [
        IMAGE,
        include_bytes!("../fixtures/drawings/textbox01.xlsx"),
        include_bytes!("../fixtures/drawings/image02.xlsx"),
        include_bytes!("../fixtures/drawings/image03.xlsx"),
        include_bytes!("../fixtures/drawings/image04.xlsx"),
        include_bytes!("../fixtures/drawings/image05.xlsx"),
        include_bytes!("../fixtures/drawings/image06.xlsx"),
        include_bytes!("../fixtures/drawings/image10.xlsx"),
        include_bytes!("../fixtures/drawings/image15.xlsx"),
    ] {
        let book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
        let mut book = Spreadsheet::from_json(&book.to_json(), LIMIT).unwrap();
        book.edit(&[(0, 30, 8, "Edited value")], LIMIT).unwrap();
        let output = book.export_xlsx(LIMIT).unwrap();
        let original = parse_zip_archive(source).unwrap();
        let exported = parse_zip_archive(&output).unwrap();
        for part in original.iter().filter(|p| {
            (p.name.starts_with("xl/media/") || p.name.starts_with("xl/theme/"))
                || p.name.starts_with("xl/drawings/") && p.name.ends_with(".xml")
        }) {
            assert!(
                exported.iter().any(|p| p.content == part.content),
                "lost {}",
                part.name
            );
        }
        let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
        assert_eq!(reopened.input(0, 30, 8), "Edited value");
        assert_eq!(reopened.export_xlsx(LIMIT).unwrap(), output);
    }
}

fn drawing(bytes: &[u8]) -> String {
    parse_zip_archive(bytes)
        .unwrap()
        .into_iter()
        .find_map(|part| {
            let source = String::from_utf8(part.content).ok()?;
            source.contains("<xdr:wsDr ").then_some(source)
        })
        .unwrap()
}

#[test]
fn image_anchors_follow_rows_and_columns_without_changing_distant_drawings() {
    let mut book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    let original = drawing(IMAGE);
    book.edit_axis(0, false, 100, 1, LIMIT).unwrap();
    assert_eq!(drawing(&book.export_xlsx(LIMIT).unwrap()), original);
    book.edit_axis(0, false, 0, 2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, 1, LIMIT).unwrap();
    let moved = drawing(&book.export_xlsx(LIMIT).unwrap());
    assert!(moved.contains("<xdr:row>10</xdr:row>"), "{moved}");
    assert!(moved.contains("<xdr:col>5</xdr:col>"), "{moved}");
    book.edit_axis(0, false, 0, -2, LIMIT).unwrap();
    book.edit_axis(0, true, 0, -1, LIMIT).unwrap();
    let restored = drawing(&book.export_xlsx(LIMIT).unwrap());
    assert!(restored.contains("<xdr:row>8</xdr:row>"), "{restored}");
    assert!(restored.contains("<xdr:col>4</xdr:col>"), "{restored}");
}

#[test]
fn removing_an_image_sheet_removes_its_owned_assets() {
    let mut book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    book.add_sheet("Keep").unwrap();
    book.delete_sheet(0, LIMIT).unwrap();
    assert!(
        !parse_zip_archive(&book.export_xlsx(LIMIT).unwrap())
            .unwrap()
            .iter()
            .any(|p| p.name.contains("/drawings/") || p.name.contains("/media/"))
    );
}

#[test]
fn mixed_image_charts_refresh_values_and_rewrite_formula_references() {
    const MIXED: &[u8] = include_bytes!("../fixtures/drawings/image06.xlsx");
    let mut book = Spreadsheet::import_xlsx(MIXED, LIMIT).unwrap();
    book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
    book.rename_sheet(0, "Renamed", LIMIT).unwrap();
    book.edit_axis(0, false, 0, 1, LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let parts = parse_zip_archive(&output).unwrap();
    let chart = parts
        .iter()
        .find_map(|p| {
            let source = std::str::from_utf8(&p.content).ok()?;
            source.contains("<c:chartSpace ").then_some(source)
        })
        .unwrap();
    assert!(chart.contains("Renamed!$A$2:$A$6"), "{chart}");
    assert!(chart.contains("<c:v>42</c:v>"), "{chart}");
    let reopened = Spreadsheet::import_xlsx(&output, LIMIT).unwrap();
    assert_eq!(reopened.input(0, 1, 0), "42");
}

#[test]
fn missing_image_dependency_and_invalid_saved_graph_are_rejected() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let mut parts = parse_zip_archive(IMAGE).unwrap();
    parts.retain(|p| !p.name.starts_with("xl/media/"));
    assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    let book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    let source = mcp_protocol_rust::json::stringify(&book.to_json());
    let broken = source.replace("xl/media/image1.png", "xl/media/missing.png");
    assert_ne!(source, broken);
    let document = mcp_protocol_rust::json::parse(broken.as_bytes(), Default::default()).unwrap();
    assert!(Spreadsheet::from_json(&document, LIMIT).is_err());
}

#[test]
fn resizing_image_rows_keeps_fixed_size_and_failure_is_atomic() {
    let mut book = Spreadsheet::import_xlsx(IMAGE, LIMIT).unwrap();
    book.resize_axis(0, false, 8, 1, Some(40.), LIMIT).unwrap();
    let output = book.export_xlsx(LIMIT).unwrap();
    let xml = drawing(&output);
    assert!(xml.contains("<xdr:rowOff>304800</xdr:rowOff>"), "{xml}");
    assert!(!xml.contains("<xdr:row>9</xdr:row>"), "{xml}");
    let before = book.to_json();
    assert!(book.resize_axis(0, false, 8, 1, Some(80.), 1024).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn image_anchor_modes_and_coordinates_are_validated() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    for (before, after) in [
        ("<xdr:row>8</xdr:row>", "<xdr:row>1048576</xdr:row>"),
        ("editAs=\"oneCell\"", "editAs=\"invalid\""),
        ("<xdr:col>4</xdr:col>", "<xdr:col>-1</xdr:col>"),
    ] {
        let mut parts = parse_zip_archive(IMAGE).unwrap();
        let part = parts
            .iter_mut()
            .find(|p| p.name == "xl/drawings/drawing1.xml")
            .unwrap();
        let source = String::from_utf8(part.content.clone()).unwrap();
        assert!(source.contains(before));
        part.content = source.replace(before, after).into_bytes();
        assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
    }
}

#[test]
fn shared_drawing_placements_project_atomically_and_keep_original_parts() {
    use safe_bash_rust::commands::spreadsheet::DrawingAnchor;
    let source: &[u8] = include_bytes!("../fixtures/drawings/image06.xlsx");
    let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let mut positions = drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
    assert_eq!(positions.len(), 2);
    drawing
        .set_anchors(&book.sheets[0], &positions, &mut { LIMIT })
        .unwrap();
    book.sheets[0].drawing = Some(std::sync::Arc::new(drawing.clone()));
    assert_eq!(book.export_xlsx(LIMIT).unwrap(), source);
    for anchor in &mut positions {
        match anchor {
            DrawingAnchor::OneCell { from, .. } => from.row += 2,
            DrawingAnchor::TwoCell { from, to } => {
                from.row += 2;
                to.row += 2;
            }
            _ => panic!("expected cell-bound placements"),
        }
    }
    drawing
        .set_anchors(&book.sheets[0], &positions, &mut { LIMIT })
        .unwrap();
    assert_eq!(
        drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap(),
        positions
    );
    book.sheets[0].drawing = Some(std::sync::Arc::new(drawing.clone()));
    let expected = book.to_json();
    assert!(
        drawing
            .set_anchors(&book.sheets[0], &[], &mut { LIMIT })
            .is_err()
    );
    assert!(
        drawing
            .set_anchors(&book.sheets[0], &positions, &mut 0)
            .is_err()
    );
    let mut invalid = positions.clone();
    let DrawingAnchor::OneCell { from, .. } = &mut invalid[0] else {
        unreachable!()
    };
    from.row = 1_048_576;
    assert!(
        drawing
            .set_anchors(&book.sheets[0], &invalid, &mut { LIMIT })
            .is_err()
    );
    book.sheets[0].drawing = Some(std::sync::Arc::new(drawing));
    assert_eq!(book.to_json(), expected);
    let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
    assert_eq!(
        reopened.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .anchors(&reopened.sheets[0], &mut { LIMIT })
            .unwrap(),
        positions
    );
}

#[test]
fn preserved_chart_formula_mapping_is_ordered_and_atomic() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let mut parts = parse_zip_archive(include_bytes!("../fixtures/drawings/image06.xlsx")).unwrap();
    let mut chart = parse_zip_archive(include_bytes!("../fixtures/drawings/image06.xlsx"))
        .unwrap()
        .into_iter()
        .find(|p| p.name == "xl/charts/chart1.xml")
        .unwrap();
    chart.name = "xl/charts/chart2.xml".into();
    parts.push(chart);
    for part in &mut parts {
        if part.name == "[Content_Types].xml" {
            part.content = String::from_utf8(part.content.clone()).unwrap().replace("</Types>", r#"<Override PartName="/xl/charts/chart2.xml" ContentType="application/vnd.openxmlformats-officedocument.drawingml.chart+xml"/></Types>"#).into_bytes();
        } else if part.name == "xl/drawings/_rels/drawing1.xml.rels" {
            part.content = String::from_utf8(part.content.clone()).unwrap().replace("</Relationships>", r#"<Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart" Target="../charts/chart2.xml"/></Relationships>"#).into_bytes();
        }
    }
    let mut book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let before = book.to_json();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let mut count = 0;
    assert!(
        drawing
            .rewrite_formulas(&mut { LIMIT }, |source| {
                count += 1;
                if count == 2 {
                    Err("stop".into())
                } else {
                    Ok(format!("{source}+0"))
                }
            })
            .is_err()
    );
    assert_eq!(count, 2);
    book.sheets[0].drawing = Some(std::sync::Arc::new(drawing.clone()));
    assert_eq!(book.to_json(), before);
    let mut formulas = Vec::new();
    drawing
        .rewrite_formulas(&mut { LIMIT }, |source| {
            formulas.push(source.to_owned());
            Ok(source.to_owned())
        })
        .unwrap();
    assert_eq!(formulas, ["Sheet1!$A$1:$A$5", "Sheet1!$A$1:$A$5"]);
    book.sheets[0].drawing = Some(std::sync::Arc::new(drawing));
    assert_eq!(book.to_json(), before);
}

#[test]
fn alternate_content_anchors_keep_document_order_and_project_every_branch() {
    use safe_bash_rust::commands::{codecs::serialize_zip_archive, spreadsheet::DrawingAnchor};
    let mut parts = parse_zip_archive(IMAGE).unwrap();
    let part = parts
        .iter_mut()
        .find(|p| p.name == "xl/drawings/drawing1.xml")
        .unwrap();
    let source = String::from_utf8(part.content.clone()).unwrap();
    let start = source.find("<xdr:twoCellAnchor").unwrap();
    let end = source.find("</xdr:twoCellAnchor>").unwrap() + "</xdr:twoCellAnchor>".len();
    let anchor = &source[start..end];
    let fallback = anchor
        .replace("<xdr:row>8</xdr:row>", "<xdr:row>9</xdr:row>")
        .replace(
            "<xdr:row>9</xdr:row></xdr:to>",
            "<xdr:row>10</xdr:row></xdr:to>",
        );
    let wrapper = format!(
        r#"<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="xdr">{anchor}</mc:Choice><mc:Fallback>{fallback}</mc:Fallback></mc:AlternateContent>"#
    );
    part.content = format!("{}{}{}", &source[..start], wrapper, &source[end..]).into_bytes();
    let book = Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).unwrap();
    let mut drawing = book.sheets[0].drawing.as_ref().unwrap().as_ref().clone();
    let mut anchors = drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap();
    assert_eq!(anchors.len(), 2);
    for (index, anchor) in anchors.iter_mut().enumerate() {
        let DrawingAnchor::OneCell { from, .. } = anchor else {
            panic!("expected one-cell mode")
        };
        assert_eq!(from.row, 8 + index);
        from.row += 3;
    }
    drawing
        .set_anchors(&book.sheets[0], &anchors, &mut { LIMIT })
        .unwrap();
    assert_eq!(
        drawing.anchors(&book.sheets[0], &mut { LIMIT }).unwrap(),
        anchors
    );
}

#[test]
fn newly_authored_charts_share_one_excel_drawing_with_retained_images() {
    use safe_bash_rust::commands::spreadsheet::{
        ChartDefinition, ChartKind, ChartSeries, DrawingAnchor,
    };
    for source in [
        IMAGE,
        include_bytes!("../fixtures/drawings/image06.xlsx").as_slice(),
    ] {
        let mut book = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        book.edit(&[(0, 0, 0, "42")], LIMIT).unwrap();
        let chart = book
            .create_chart(
                0,
                &ChartDefinition {
                    kind: ChartKind::Column,
                    title: Some("New chart".into()),
                    series: vec![ChartSeries {
                        name: None,
                        categories: None,
                        values: "Sheet1!A1:A5".into(),
                    }],
                },
                DrawingAnchor::Absolute {
                    x: 0,
                    y: 0,
                    width: 4_572_000,
                    height: 2_743_200,
                },
                LIMIT,
            )
            .unwrap();
        book.options.drawings.insert(0, chart);
        let before = book.to_json();
        let bytes = book.export_xlsx(LIMIT).unwrap();
        assert_eq!(book.to_json(), before);
        let mut reopened = Spreadsheet::import_xlsx(&bytes, LIMIT).unwrap();
        // Reimported packages already contain the previous generated IDs.
        // Appending again must allocate fresh IDs and retain every original object.
        reopened
            .options
            .drawings
            .insert(0, book.options.drawings[&0].clone());
        let twice = Spreadsheet::import_xlsx(&reopened.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        let before_count = reopened.sheets[0]
            .drawing
            .as_ref()
            .unwrap()
            .anchors(&reopened.sheets[0], &mut { LIMIT })
            .unwrap()
            .len();
        assert_eq!(
            twice.sheets[0]
                .drawing
                .as_ref()
                .unwrap()
                .anchors(&twice.sheets[0], &mut { LIMIT })
                .unwrap()
                .len(),
            before_count + 1
        );
        let drawing = reopened.sheets[0].drawing.as_ref().unwrap();
        let original = Spreadsheet::import_xlsx(source, LIMIT).unwrap();
        assert_eq!(
            drawing
                .anchors(&reopened.sheets[0], &mut { LIMIT })
                .unwrap()
                .len(),
            original.sheets[0]
                .drawing
                .as_ref()
                .unwrap()
                .anchors(&original.sheets[0], &mut { LIMIT })
                .unwrap()
                .len()
                + 1
        );
        let original = parse_zip_archive(source).unwrap();
        let output = parse_zip_archive(&bytes).unwrap();
        for image in original.iter().filter(|p| p.name.starts_with("xl/media/")) {
            assert!(output.iter().any(|p| p.content == image.content));
        }
        let charts: Vec<_> = output
            .iter()
            .filter_map(|p| std::str::from_utf8(&p.content).ok())
            .filter(|s| s.contains("<c:chartSpace"))
            .collect();
        assert!(
            charts
                .iter()
                .any(|s| s.contains("New chart") && s.contains("<c:v>42</c:v>"))
        );
    }
}

#[test]
fn retained_drawings_reject_chart_references_with_image_relationships() {
    use safe_bash_rust::commands::codecs::serialize_zip_archive;
    let source = include_bytes!("../fixtures/drawings/image06.xlsx");
    assert!(Spreadsheet::import_xlsx(source, LIMIT).is_ok());
    let mut parts = parse_zip_archive(source).unwrap();
    let relationships = parts.iter_mut()
        .find(|part| part.name == "xl/drawings/_rels/drawing1.xml.rels").unwrap();
    let xml = String::from_utf8(relationships.content.clone()).unwrap();
    assert!(xml.contains("relationships/chart"));
    relationships.content = xml.replace("relationships/chart", "relationships/image").into_bytes();
    assert!(Spreadsheet::import_xlsx(&serialize_zip_archive(&parts), LIMIT).is_err());
}
