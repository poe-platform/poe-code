// Original XlsxWriter column fixture, BSD-2-Clause; see fixtures/charts/README.md.
use safe_bash_rust::commands::spreadsheet::{
    ChartColor, ChartKind, Spreadsheet, inspect_chart, set_chart_kind, set_chart_series_colors,
};
const LIMIT: usize = 64 * 1024 * 1024;
fn book() -> Spreadsheet {
    Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_column01.xlsx"), LIMIT).unwrap()
}
fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
#[test]
fn converting_filled_columns_to_lines_preserves_editable_primary_colors() {
    let b = book();
    let xml = set_chart_series_colors(source(&b), &[(1, Some("#117799"))], &mut { LIMIT }).unwrap();
    let changed = set_chart_kind(&xml, ChartKind::Line, &mut { LIMIT }).unwrap();
    assert_eq!(
        inspect_chart(&changed, &mut { LIMIT })
            .unwrap()
            .series_colors[1],
        ChartColor::Rgb("#117799".into())
    );
    let automatic = set_chart_series_colors(&changed, &[(1, None)], &mut { LIMIT }).unwrap();
    assert_eq!(
        inspect_chart(&automatic, &mut { LIMIT })
            .unwrap()
            .series_colors[1],
        ChartColor::Automatic
    );
    assert!(
        !b.render_chart(0, &automatic, [480., 288.], LIMIT)
            .unwrap()
            .contains("#117799")
    );
}

#[test]
fn primary_paint_survives_line_area_and_scatter_conversions_and_xlsx() {
    let mut b = book();
    let mut xml =
        set_chart_series_colors(source(&b), &[(1, Some("#117799"))], &mut { LIMIT }).unwrap();
    for kind in [
        ChartKind::Line,
        ChartKind::Area,
        ChartKind::Scatter,
        ChartKind::Column,
    ] {
        xml = set_chart_kind(&xml, kind, &mut { LIMIT }).unwrap();
        assert_eq!(
            inspect_chart(&xml, &mut { LIMIT }).unwrap().series_colors[1],
            ChartColor::Rgb("#117799".into()),
            "{kind:?}"
        );
        *b.options
            .drawings
            .get_mut(&0)
            .unwrap()
            .charts
            .values_mut()
            .next()
            .unwrap() = xml.clone();
        let reopened = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            inspect_chart(source(&reopened), &mut { LIMIT })
                .unwrap()
                .series_colors[1],
            ChartColor::Rgb("#117799".into())
        );
    }
}

#[test]
fn converting_custom_fills_keeps_transforms_and_line_details() {
    let b = book();
    let xml = set_chart_series_colors(source(&b), &[(1, Some("#117799"))], &mut { LIMIT }).unwrap();
    let xml = xml.replace("<a:srgbClr val=\"117799\"/>", "<a:schemeClr val=\"accent3\"><a:alpha val=\"50000\"/></a:schemeClr>")
        .replace("</c:spPr>", "<a:ln w=\"25400\"><a:solidFill><a:srgbClr val=\"FF0000\"/></a:solidFill><a:prstDash val=\"dash\"/></a:ln></c:spPr>");
    let changed = set_chart_kind(&xml, ChartKind::Line, &mut { LIMIT }).unwrap();
    assert_eq!(
        inspect_chart(&changed, &mut { LIMIT })
            .unwrap()
            .series_colors[1],
        ChartColor::Custom
    );
    assert_eq!(
        changed
            .matches("<a:schemeClr val=\"accent3\"><a:alpha val=\"50000\"/></a:schemeClr>")
            .count(),
        1
    );
    assert!(changed.contains("<a:ln w=\"25400\">"));
    assert!(changed.contains("<a:prstDash val=\"dash\"/>"));
    assert!(!changed.contains("FF0000"));
    let reset = set_chart_series_colors(&changed, &[(1, None)], &mut { LIMIT }).unwrap();
    assert!(!reset.contains("accent3"));
    assert!(reset.contains("<a:prstDash val=\"dash\"/>"));
}

#[test]
fn image_fills_cannot_be_written_as_invalid_line_paints() {
    let b = book();
    let xml = set_chart_series_colors(source(&b), &[(1, Some("#117799"))], &mut { LIMIT }).unwrap();
    let start = xml.find("<a:solidFill").unwrap();
    let end = xml.find("</a:solidFill>").unwrap() + "</a:solidFill>".len();
    let fill = &xml[start..end];
    for paint in ["<a:blipFill/>", "<a:grpFill/>"] {
        let changed = xml.replace(fill, paint);
        assert_ne!(changed, xml);
        let xml = changed;
        assert!(
            set_chart_kind(&xml, ChartKind::Line, &mut { LIMIT })
                .unwrap_err()
                .contains("line paint")
        );
    }
}
