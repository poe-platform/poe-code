use safe_bash_rust::commands::spreadsheet::{
    DrawingAnchor, DrawingMarker, Spreadsheet, map_chart_formulas,
};
const LIMIT: usize = 64 * 1024 * 1024;
const SOURCE: &[u8] = include_bytes!("../fixtures/charts/chart_bar01.xlsx");

#[test]
fn chart_anchor_projection_preserves_shapes_formulas_and_atomic_failures() {
    let book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    for mode in ["twoCell", "oneCell", "absolute"] {
        let mut drawing = book.options.drawings[&0].clone();
        drawing.xml = drawing.xml.replace(
            "<xdr:twoCellAnchor>",
            &format!("<xdr:twoCellAnchor editAs=\"{mode}\">"),
        );
        let mut work = LIMIT;
        let original = drawing.anchors(&book.sheets[0], &mut work).unwrap();
        assert_eq!(original.len(), 1);
        match (&original[0], mode) {
            (DrawingAnchor::TwoCell { from, to }, "twoCell") => {
                assert_eq!((from.row, from.column, to.row, to.column), (8, 4, 22, 11));
            }
            (
                DrawingAnchor::OneCell {
                    from,
                    width,
                    height,
                },
                "oneCell",
            ) => {
                assert_eq!((from.row, from.column), (8, 4));
                assert_eq!((*width, *height), (4572000, 2743200));
            }
            (
                DrawingAnchor::Absolute {
                    x,
                    y,
                    width,
                    height,
                },
                "absolute",
            ) => {
                assert_eq!(
                    (*x, *y, *width, *height),
                    (2438400, 1524000, 4572000, 2743200)
                );
            }
            _ => panic!("wrong anchor mode"),
        }
        let unchanged = drawing.xml.clone();
        drawing
            .set_anchors(&book.sheets[0], &original, &mut work)
            .unwrap();
        assert_eq!(drawing.xml, unchanged);
        assert_eq!(
            drawing.anchors(&book.sheets[0], &mut work).unwrap(),
            original
        );
        let mut moved = original;
        match &mut moved[0] {
            DrawingAnchor::TwoCell { from, to } => {
                from.row += 2;
                to.row += 2;
            }
            DrawingAnchor::OneCell { from, .. } => from.row += 2,
            DrawingAnchor::Absolute { x, .. } => *x += 12700,
        }
        drawing
            .set_anchors(&book.sheets[0], &moved, &mut work)
            .unwrap();
        assert_eq!(drawing.anchors(&book.sheets[0], &mut work).unwrap(), moved);
        let before = drawing.xml.clone();
        assert!(
            drawing
                .set_anchors(&book.sheets[0], &[], &mut work)
                .is_err()
        );
        assert_eq!(drawing.xml, before);
        let bad = DrawingAnchor::TwoCell {
            from: DrawingMarker {
                row: 1048576,
                column: 0,
                row_offset: 0,
                column_offset: 0,
            },
            to: DrawingMarker {
                row: 1048576,
                column: 1,
                row_offset: 0,
                column_offset: 0,
            },
        };
        assert!(
            drawing
                .set_anchors(&book.sheets[0], &[bad], &mut work)
                .is_err()
        );
        assert_eq!(drawing.xml, before);
        assert!(
            drawing
                .set_anchors(&book.sheets[0], &moved, &mut 1)
                .is_err()
        );
        assert_eq!(drawing.xml, before);
        let mut formulas = Vec::new();
        for source in drawing.charts.values_mut() {
            *source = map_chart_formulas(source, &mut work, |formula| {
                formulas.push(formula.to_owned());
                Ok(formula.to_owned())
            })
            .unwrap();
        }
        assert!(formulas.iter().any(|f| f == "Sheet1!$B$1:$B$5"));
        assert_eq!(drawing.charts, book.options.drawings[&0].charts);
    }
}

#[test]
fn explicit_one_cell_and_absolute_xml_anchors_keep_their_original_encoding() {
    let book = Spreadsheet::import_xlsx(SOURCE, LIMIT).unwrap();
    for absolute in [false, true] {
        let mut drawing = book.options.drawings[&0].clone();
        let begin = drawing.xml.find("<xdr:to>").unwrap();
        let end = drawing.xml.find("</xdr:to>").unwrap() + "</xdr:to>".len();
        drawing
            .xml
            .replace_range(begin..end, "<xdr:ext cx=\"4572000\" cy=\"2743200\"/>");
        drawing.xml = drawing.xml.replace("twoCellAnchor", "oneCellAnchor");
        if absolute {
            let begin = drawing.xml.find("<xdr:from>").unwrap();
            let end = drawing.xml.find("</xdr:from>").unwrap() + "</xdr:from>".len();
            drawing
                .xml
                .replace_range(begin..end, "<xdr:pos x=\"-123\" y=\"456\"/>");
            drawing.xml = drawing.xml.replace("oneCellAnchor", "absoluteAnchor");
        }
        let mut work = LIMIT;
        let before = drawing.xml.clone();
        let mut positions = drawing.anchors(&book.sheets[0], &mut work).unwrap();
        drawing
            .set_anchors(&book.sheets[0], &positions, &mut work)
            .unwrap();
        assert_eq!(drawing.xml, before);
        match &mut positions[0] {
            DrawingAnchor::OneCell { from, width, .. } => {
                from.column += 2;
                *width += 12700;
            }
            DrawingAnchor::Absolute { x, height, .. } => {
                *x -= 12700;
                *height += 25400;
            }
            _ => panic!(),
        }
        drawing
            .set_anchors(&book.sheets[0], &positions, &mut work)
            .unwrap();
        assert_eq!(
            drawing.anchors(&book.sheets[0], &mut work).unwrap(),
            positions
        );
        assert!(drawing.xml.contains(if absolute {
            "<xdr:absoluteAnchor>"
        } else {
            "<xdr:oneCellAnchor>"
        }));
    }
}
