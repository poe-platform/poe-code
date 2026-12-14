use safe_bash_rust::commands::spreadsheet::{
    ChartColor, Spreadsheet, inspect_chart, set_chart_series_colors,
};
const LIMIT: usize = 64 * 1024 * 1024;
macro_rules! fixture {
    ($name:literal) => {
        include_bytes!(concat!("../fixtures/charts/", $name, ".xlsx")).as_slice()
    };
}
fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
#[test]
fn original_primary_colors_distinguish_automatic_rgb_and_custom() {
    for (bytes, expected) in [
        (
            fixture!("chart_format02"),
            ChartColor::Rgb("#FF0000".into()),
        ),
        (
            fixture!("chart_format03"),
            ChartColor::Rgb("#FF0000".into()),
        ),
        (fixture!("chart_format07"), ChartColor::Automatic),
        (fixture!("chart_format17"), ChartColor::Custom),
        (fixture!("chart_format21"), ChartColor::Custom),
        (fixture!("chart_gradient01"), ChartColor::Custom),
    ] {
        let book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let xml = source(&book);
        assert_eq!(
            inspect_chart(xml, &mut { LIMIT }).unwrap().series_colors[0],
            expected
        );
        let noop = match &expected {
            ChartColor::Rgb(rgb) => Some(Some(rgb.as_str())),
            ChartColor::Automatic => Some(None),
            _ => None,
        };
        if let Some(color) = noop {
            assert_eq!(
                set_chart_series_colors(xml, &[(0, color)], &mut { LIMIT }).unwrap(),
                xml
            );
        }
        assert_eq!(
            set_chart_series_colors(xml, &[], &mut { LIMIT }).unwrap(),
            xml
        );
    }
}
#[test]
fn edits_preserve_other_series_point_styles_and_excel_roundtrip() {
    for bytes in [
        fixture!("chart_format03"),
        fixture!("chart_format07"),
        fixture!("chart_format09"),
        fixture!("chart_points03"),
        fixture!("chart_points04"),
        fixture!("chart_points05"),
        fixture!("chart_points06"),
    ] {
        let mut book = Spreadsheet::import_xlsx(bytes, LIMIT).unwrap();
        let original = source(&book)
            .replace("xmlns:c=", "xmlns:q=")
            .replace("<c:", "<q:")
            .replace("</c:", "</q:");
        let before = inspect_chart(&original, &mut { LIMIT }).unwrap();
        let changed =
            set_chart_series_colors(&original, &[(0, Some("#aB34ef"))], &mut { LIMIT }).unwrap();
        let info = inspect_chart(&changed, &mut { LIMIT }).unwrap();
        assert_eq!(info.series_colors[0], ChartColor::Rgb("#AB34EF".into()));
        assert_eq!(info.series_colors[1..], before.series_colors[1..]);
        assert_eq!(info.sources, before.sources);
        // Explicit point and marker styling and line widths/dashes survive.
        for tag in ["q:dPt", "q:marker", "a:prstDash"] {
            fn fragments<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
                let start = format!("<{tag}");
                let end = format!("</{tag}>");
                xml.match_indices(&start)
                    .map(|(i, _)| {
                        let rest = &xml[i..];
                        let close = rest.find('>').unwrap();
                        if rest.as_bytes()[close - 1] == b'/' {
                            &rest[..=close]
                        } else {
                            &rest[..rest.find(&end).unwrap() + end.len()]
                        }
                    })
                    .collect()
            }
            assert_eq!(fragments(&changed, tag), fragments(&original, tag));
        }
        *book
            .options
            .drawings
            .get_mut(&0)
            .unwrap()
            .charts
            .values_mut()
            .next()
            .unwrap() = changed.clone();
        let reopened = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(
            inspect_chart(source(&reopened), &mut { LIMIT })
                .unwrap()
                .series_colors,
            info.series_colors
        );
        let reset = set_chart_series_colors(&changed, &[(0, None)], &mut { LIMIT }).unwrap();
        assert_eq!(
            inspect_chart(&reset, &mut { LIMIT }).unwrap().series_colors[0],
            ChartColor::Automatic
        );
        assert_eq!(
            set_chart_series_colors(&reset, &[(0, None)], &mut { LIMIT }).unwrap(),
            reset
        );
    }
}
#[test]
fn invalid_batches_and_exhausted_work_are_rejected() {
    let book = Spreadsheet::import_xlsx(fixture!("chart_format02"), LIMIT).unwrap();
    let xml = source(&book);
    for edits in [
        vec![(0, Some("red"))],
        vec![(0, Some("#00000Z"))],
        vec![(99, None)],
        vec![(0, None), (0, Some("#123456"))],
        vec![(0, Some("#123456")), (999, None)],
    ] {
        assert!(set_chart_series_colors(xml, &edits, &mut { LIMIT }).is_err());
    }
    assert!(set_chart_series_colors(xml, &[(0, Some("#123456"))], &mut 1).is_err());
    assert!(
        set_chart_series_colors(
            &xml.replace("lineChart", "radarChart"),
            &[(0, None)],
            &mut { LIMIT }
        )
        .is_err()
    );
}
#[test]
fn theme_transforms_and_foreign_namespaces_stay_custom_or_untouched() {
    let book = Spreadsheet::import_xlsx(fixture!("chart_format02"), LIMIT).unwrap();
    let xml = source(&book);
    for paint in [
        "<a:schemeClr val=\"accent2\"/>",
        "<a:srgbClr val=\"FF0000\"><a:alpha val=\"50000\"/></a:srgbClr>",
        "<a:prstClr val=\"red\"/>",
    ] {
        let original = xml.replace("<a:srgbClr val=\"FF0000\"/>", paint);
        assert_ne!(original, xml);
        assert_eq!(
            inspect_chart(&original, &mut { LIMIT })
                .unwrap()
                .series_colors[0],
            ChartColor::Custom
        );
        let changed = set_chart_series_colors(
            &original,
            &[(0, Some("#112233")), (1, Some("#445566"))],
            &mut { LIMIT },
        )
        .unwrap();
        let colors = inspect_chart(&changed, &mut { LIMIT })
            .unwrap()
            .series_colors;
        assert_eq!(
            &colors[..2],
            &[
                ChartColor::Rgb("#112233".into()),
                ChartColor::Rgb("#445566".into())
            ]
        );
    }
    let foreign = xml
        .replace("<a:solidFill>", "<x:solidFill xmlns:x=\"urn:extension\">")
        .replace("</a:solidFill>", "</x:solidFill>");
    assert_eq!(
        inspect_chart(&foreign, &mut { LIMIT })
            .unwrap()
            .series_colors[0],
        ChartColor::Automatic
    );
    let changed =
        set_chart_series_colors(&foreign, &[(0, Some("#112233"))], &mut { LIMIT }).unwrap();
    assert!(changed.contains("<x:solidFill xmlns:x=\"urn:extension\">"));
}
