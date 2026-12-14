// Original XlsxWriter comparison workbook (BSD-2-Clause); see fixtures/charts/README.md.
use safe_bash_rust::commands::spreadsheet::{
    ChartColor, ChartKind, ChartSourceRole, Spreadsheet, inspect_chart, set_chart_series_colors,
    set_chart_series_plots,
};
const LIMIT: usize = 64 * 1024 * 1024;
fn book() -> Spreadsheet {
    Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_column01.xlsx"), LIMIT).unwrap()
}
fn source(b: &Spreadsheet) -> &str {
    b.options.drawings[&0].charts.values().next().unwrap()
}
fn values(xml: &str) -> Vec<String> {
    inspect_chart(xml, &mut { LIMIT })
        .unwrap()
        .sources
        .into_iter()
        .filter(|s| matches!(s.role, ChartSourceRole::Values | ChartSourceRole::YValues))
        .map(|s| s.formula)
        .collect()
}
#[test]
fn middle_series_splits_and_merges_without_changing_neighbors_or_identity() {
    let b = book();
    let original =
        set_chart_series_colors(source(&b), &[(1, Some("#117799"))], &mut { LIMIT }).unwrap();
    let (split, order) =
        set_chart_series_plots(&original, &[(1, ChartKind::Line, true)], &mut { LIMIT }).unwrap();
    assert_eq!(order, [0, 2, 1]);
    let info = inspect_chart(&split, &mut { LIMIT }).unwrap();
    assert_eq!(info.plots.len(), 2);
    assert_eq!(info.plots[0].series, 2);
    assert_eq!(info.plots[0].kind, Some(ChartKind::Column));
    assert_eq!(info.plots[1].series, 1);
    assert_eq!(info.plots[1].kind, Some(ChartKind::Line));
    assert_eq!(info.plots[1].secondary_axis, Some(true));
    assert_eq!(info.series_colors[2], ChartColor::Rgb("#117799".into()));
    let before = values(&original);
    let after = values(&split);
    for (old, new) in order.iter().enumerate() {
        assert_eq!(before[old], after[*new]);
    }
    let svg = b.render_chart(0, &split, [480., 288.], LIMIT).unwrap();
    assert!(svg.contains("Series 2: 2, 4, 6, 8, 10"));
    let (merged, back) =
        set_chart_series_plots(&split, &[(2, ChartKind::Column, false)], &mut { LIMIT }).unwrap();
    assert_eq!(back, [0, 2, 1]);
    let info = inspect_chart(&merged, &mut { LIMIT }).unwrap();
    assert_eq!(info.plots.len(), 1);
    assert_eq!(info.plots[0].series, 3);
    assert_eq!(values(&merged), before);
    assert_eq!(
        b.render_chart(0, &merged, [480., 288.], LIMIT).unwrap(),
        b.render_chart(0, &original, [480., 288.], LIMIT).unwrap()
    );
}
#[test]
fn a_batch_validates_final_axes_and_keeps_excel_and_json_roundtrips() {
    let mut b = book();
    let edits = [
        (0, ChartKind::Scatter, false),
        (1, ChartKind::Bar, true),
        (2, ChartKind::Scatter, false),
    ];
    let (xml, order) = set_chart_series_plots(source(&b), &edits, &mut { LIMIT }).unwrap();
    assert_eq!(order, [0, 2, 1]);
    let info = inspect_chart(&xml, &mut { LIMIT }).unwrap();
    assert_eq!(info.plots.len(), 2);
    assert_eq!(info.plots[0].kind, Some(ChartKind::Scatter));
    assert_eq!(info.plots[1].kind, Some(ChartKind::Bar));
    *b.options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = xml;
    let expected = b.render_chart(0, source(&b), [480., 288.], LIMIT).unwrap();
    for reopened in [
        Spreadsheet::from_json(&b.to_json(), LIMIT).unwrap(),
        Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap(),
    ] {
        assert_eq!(
            inspect_chart(source(&reopened), &mut { LIMIT }).unwrap(),
            info
        );
        assert_eq!(
            reopened
                .render_chart(0, source(&reopened), [480., 288.], LIMIT)
                .unwrap(),
            expected
        );
    }
}
#[test]
fn invalid_batches_are_atomic_and_noops_keep_original_xml() {
    let b = book();
    let xml = source(&b);
    for edits in [vec![], vec![(1, ChartKind::Column, false)]] {
        let (actual, order) = set_chart_series_plots(xml, &edits, &mut { LIMIT }).unwrap();
        assert_eq!(actual, xml);
        assert_eq!(order, [0, 1, 2]);
    }
    for edits in [
        vec![(1, ChartKind::Line, false), (1, ChartKind::Area, true)],
        vec![(99, ChartKind::Line, false)],
        vec![(1, ChartKind::Bar, false)],
        vec![(1, ChartKind::Scatter, false)],
        vec![(1, ChartKind::Pie, true)],
        vec![(0, ChartKind::Pie, false), (1, ChartKind::Pie, false)],
    ] {
        assert!(
            set_chart_series_plots(xml, &edits, &mut { LIMIT }).is_err(),
            "{edits:?}"
        );
    }
    assert!(set_chart_series_plots(xml, &[(1, ChartKind::Line, true)], &mut 1).is_err());
}

#[test]
fn inherited_labels_and_rich_point_overrides_follow_their_series() {
    use safe_bash_rust::commands::spreadsheet::{
        ChartLabelEdit, ChartLabelProperty, set_chart_labels,
    };
    let b = book();
    let labels = "<c:dLbls><c:dLbl><c:idx val=\"0\"/><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>Retained label</a:t></a:r></a:p></c:rich></c:tx></c:dLbl><c:numFmt formatCode=\"0.00\" sourceLinked=\"0\"/><c:dLblPos val=\"ctr\"/><c:showVal val=\"1\"/></c:dLbls>";
    let xml = source(&b).replacen("<c:axId", &format!("{labels}<c:axId"), 1);
    let xml = set_chart_labels(
        &xml,
        &[ChartLabelEdit {
            series: 1,
            point: Some(0),
            properties: vec![ChartLabelProperty::Hidden(true)],
        }],
        &mut { LIMIT },
    )
    .unwrap();
    let before = inspect_chart(&xml, &mut { LIMIT }).unwrap();
    let (split, order) =
        set_chart_series_plots(&xml, &[(1, ChartKind::Line, true)], &mut { LIMIT }).unwrap();
    let after = inspect_chart(&split, &mut { LIMIT }).unwrap();
    assert_eq!(after.plots.len(), 2);
    for (input, output) in order.iter().enumerate() {
        assert_eq!(before.series_labels[input], after.series_labels[*output]);
    }
    assert_eq!(split.matches("Retained label").count(), 3);
    let (merged, order) =
        set_chart_series_plots(&split, &[(2, ChartKind::Column, false)], &mut { LIMIT }).unwrap();
    let again = inspect_chart(&merged, &mut { LIMIT }).unwrap();
    for (input, output) in order.iter().enumerate() {
        assert_eq!(after.series_labels[input], again.series_labels[*output]);
    }
    assert_eq!(merged.matches("Retained label").count(), 3);
}

#[test]
fn automatic_marker_identity_and_group_smoothing_survive_a_split() {
    let b = Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_line01.xlsx"), LIMIT)
        .unwrap();
    let xml = source(&b)
        .replace("<c:marker><c:symbol val=\"none\"/></c:marker>", "")
        .replacen("<c:axId", "<c:smooth val=\"1\"/><c:axId", 1);
    let before = b.render_chart(0, &xml, [480., 288.], LIMIT).unwrap();
    let (split, order) =
        set_chart_series_plots(&xml, &[(1, ChartKind::Line, true)], &mut { LIMIT }).unwrap();
    let after = b.render_chart(0, &split, [480., 288.], LIMIT).unwrap();
    fn marker(svg: &str, series: usize) -> &str {
        svg.split(&format!("data-series=\"{series}\""))
            .nth(1)
            .unwrap()
            .split("data-marker=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
    }
    for (old, new) in order.iter().enumerate() {
        assert_eq!(marker(&before, old), marker(&after, *new));
    }
    assert_eq!(split.matches("<c:smooth val=\"1\"/>").count(), 3);
}

#[test]
fn joining_an_existing_plot_keeps_each_sources_label_defaults_and_shared_axes() {
    let b = book();
    let (split, _) =
        set_chart_series_plots(source(&b), &[(1, ChartKind::Line, true)], &mut { LIMIT }).unwrap();
    let xml = split.replace("</c:barChart>", "<c:dLbls><c:numFmt formatCode=\"0.00\" sourceLinked=\"0\"/><c:dLblPos val=\"ctr\"/><c:showVal val=\"1\"/></c:dLbls></c:barChart>")
        .replace("</c:lineChart>", "<c:dLbls><c:dLbl><c:idx val=\"2\"/><c:showCatName val=\"1\"/></c:dLbl><c:numFmt formatCode=\"0%\" sourceLinked=\"0\"/><c:dLblPos val=\"ctr\"/><c:showVal val=\"0\"/></c:dLbls></c:lineChart>");
    let before = inspect_chart(&xml, &mut { LIMIT }).unwrap();
    let (changed, order) =
        set_chart_series_plots(&xml, &[(0, ChartKind::Line, true)], &mut { LIMIT }).unwrap();
    assert_eq!(order, [1, 0, 2]);
    let after = inspect_chart(&changed, &mut { LIMIT }).unwrap();
    assert_eq!(after.plots[0].series, 1);
    assert_eq!(after.plots[1].series, 2);
    for (input, output) in order.iter().enumerate() {
        assert_eq!(before.series_labels[input], after.series_labels[*output]);
    }
    fn axes(xml: &str, tag: &str) -> Vec<String> {
        xml.split(&format!("<c:{tag}"))
            .skip(1)
            .map(|s| s.split(&format!("</c:{tag}>")).next().unwrap().into())
            .collect()
    }
    for tag in ["catAx", "valAx"] {
        assert_eq!(axes(&xml, tag), axes(&changed, tag));
    }
    assert!(
        b.render_chart(0, &changed, [480., 288.], LIMIT)
            .unwrap()
            .contains("Series 1")
    );
}

#[test]
fn invalid_xml_axes_and_exhausted_copy_budgets_fail_without_panics() {
    let b = book();
    let xml = source(&b);
    for invalid in [
        String::new(),
        xml.replace("barChart", "radarChart"),
        xml.replace("43434368", "43424000"),
    ] {
        assert!(
            set_chart_series_plots(&invalid, &[(1, ChartKind::Line, true)], &mut { LIMIT })
                .is_err()
        );
    }
    assert!(
        set_chart_series_plots(xml, &[(1, ChartKind::Line, true)], &mut {
            xml.len() * 64 + 1024
        })
        .is_err()
    );
}

#[test]
fn scatter_series_keep_distinct_imported_line_styles_when_sharing_axes() {
    let b = book();
    let (xml, _) = set_chart_series_plots(
        source(&b),
        &[
            (0, ChartKind::Scatter, false),
            (1, ChartKind::Scatter, true),
            (2, ChartKind::Scatter, false),
        ],
        &mut { LIMIT },
    )
    .unwrap();
    let xml = xml.replacen(
        "scatterStyle val=\"lineMarker\"",
        "scatterStyle val=\"marker\"",
        1,
    );
    let (changed, order) =
        set_chart_series_plots(&xml, &[(2, ChartKind::Scatter, false)], &mut { LIMIT }).unwrap();
    let info = inspect_chart(&changed, &mut { LIMIT }).unwrap();
    assert_eq!(
        info.plots.len(),
        2,
        "distinct scatter styles must stay separate"
    );
    assert!(info.plots.iter().all(|p| p.secondary_axis == Some(false)));
    assert_eq!(order, [0, 1, 2]);
    assert_eq!(changed.matches("scatterStyle val=\"marker\"").count(), 1);
    assert_eq!(
        changed.matches("scatterStyle val=\"lineMarker\"").count(),
        1
    );
    assert_eq!(values(&changed), values(&xml));
}

#[test]
fn circular_series_can_return_to_cartesian_axes_without_losing_sources() {
    let b = Spreadsheet::import_xlsx(include_bytes!("../fixtures/charts/chart_pie01.xlsx"), LIMIT)
        .unwrap();
    let original = source(&b);
    let (line, _) =
        set_chart_series_plots(original, &[(0, ChartKind::Line, true)], &mut { LIMIT }).unwrap();
    assert_eq!(
        inspect_chart(&line, &mut { LIMIT }).unwrap().plots[0].secondary_axis,
        Some(true)
    );
    let (pie, _) =
        set_chart_series_plots(&line, &[(0, ChartKind::Pie, false)], &mut { LIMIT }).unwrap();
    assert_eq!(values(&pie), values(original));
    assert_eq!(
        inspect_chart(&pie, &mut { LIMIT }).unwrap().kind,
        Some(ChartKind::Pie)
    );
    assert!(b.render_chart(0, &pie, [480., 288.], LIMIT).is_ok());
}
