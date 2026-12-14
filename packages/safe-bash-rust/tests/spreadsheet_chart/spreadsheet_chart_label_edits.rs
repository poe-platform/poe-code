use safe_bash_rust::commands::spreadsheet::{
    ChartLabelEdit, ChartLabelProperty as P, Spreadsheet, inspect_chart, set_chart_labels,
};
const LIMIT: usize = 64 * 1024 * 1024;
macro_rules! fixture {
    ($n:literal) => {
        include_bytes!(concat!("../fixtures/charts/chart_data_labels", $n, ".xlsx")).as_slice()
    };
}
fn book(bytes: &[u8]) -> Spreadsheet {
    Spreadsheet::import_xlsx(bytes, LIMIT).unwrap()
}
fn source(book: &Spreadsheet) -> &str {
    book.options.drawings[&0].charts.values().next().unwrap()
}
fn edit(series: usize, point: Option<usize>, properties: Vec<P>) -> ChartLabelEdit {
    ChartLabelEdit {
        series,
        point,
        properties,
    }
}
fn labels(svg: &str) -> Vec<String> {
    svg.split("<g data-label=")
        .skip(1)
        .map(|s| s.split("</g>").next().unwrap().to_owned())
        .collect()
}
#[test]
fn original_defaults_and_point_overrides_are_inspected_without_changes() {
    let b = book(fixture!("01"));
    let xml = source(&b);
    let info = inspect_chart(xml, &mut { LIMIT }).unwrap();
    assert!(info.series_labels[0].defaults.value);
    assert_eq!(info.series_labels[0].defaults.position.as_deref(), None);
    assert_eq!(
        set_chart_labels(
            xml,
            &[edit(0, None, vec![P::Value(true), P::Position(None)])],
            &mut { LIMIT }
        )
        .unwrap(),
        xml
    );
    let b = book(fixture!("29"));
    let info = inspect_chart(source(&b), &mut { LIMIT }).unwrap();
    assert!(!info.series_labels[0].defaults.hidden);
    assert!(info.series_labels[0].points[0].1.hidden);
    assert!(info.series_labels[0].points[0].1.value);
}
#[test]
fn series_edits_preserve_custom_text_linked_sources_deleted_points_and_excel_roundtrips() {
    for bytes in [
        fixture!("26"),
        fixture!("27"),
        fixture!("29"),
        fixture!("31"),
        fixture!("54"),
    ] {
        let mut b = book(bytes);
        let original = source(&b).to_owned();
        let before = inspect_chart(&original, &mut { LIMIT }).unwrap();
        let changed = set_chart_labels(
            &original,
            &[edit(
                0,
                None,
                vec![
                    P::Category(true),
                    P::SeriesName(true),
                    P::Separator(Some(" / ".into())),
                    P::NumberFormat(Some("0.00".into())),
                ],
            )],
            &mut { LIMIT },
        )
        .unwrap();
        let info = inspect_chart(&changed, &mut { LIMIT }).unwrap();
        assert_eq!(info.sources, before.sources);
        assert_eq!(
            info.series_labels[0].points.len(),
            before.series_labels[0].points.len()
        );
        // Series edits retain every original point subtree, including deleted/custom labels.
        for part in original.split("<c:dLbl>").skip(1) {
            let part = part.split("</c:dLbl>").next().unwrap();
            assert!(changed.contains(&format!("<c:dLbl>{part}</c:dLbl>")));
        }
        *b.options
            .drawings
            .get_mut(&0)
            .unwrap()
            .charts
            .values_mut()
            .next()
            .unwrap() = changed;
        let svg = b.render_chart(0, source(&b), [480., 288.], LIMIT).unwrap();
        assert!(!labels(&svg).is_empty());
        let reopened = book(&b.export_xlsx(LIMIT).unwrap());
        assert_eq!(
            inspect_chart(source(&reopened), &mut { LIMIT })
                .unwrap()
                .series_labels,
            info.series_labels
        );
    }
}
#[test]
fn individual_points_override_inheritance_and_can_restore_the_series_position() {
    let b = book(fixture!("01"));
    let xml = source(&b);
    let changed = set_chart_labels(
        xml,
        &[
            edit(
                0,
                Some(1),
                vec![
                    P::Value(false),
                    P::Category(true),
                    P::Position(Some("ctr".into())),
                ],
            ),
            edit(1, None, vec![P::Value(false)]),
        ],
        &mut { LIMIT },
    )
    .unwrap();
    let info = inspect_chart(&changed, &mut { LIMIT }).unwrap();
    assert!(info.series_labels[0].defaults.value);
    assert!(!info.series_labels[1].defaults.value);
    assert_eq!(info.series_labels[0].points[0].0, 1);
    assert!(!info.series_labels[0].points[0].1.value);
    assert!(info.series_labels[0].points[0].1.category);
    let reset = set_chart_labels(
        &changed,
        &[edit(0, Some(1), vec![P::Position(None)])],
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(
        inspect_chart(&reset, &mut { LIMIT }).unwrap().series_labels[0].points[0]
            .1
            .position
            .as_deref(),
        None
    );
    assert_eq!(
        set_chart_labels(&reset, &[edit(0, Some(1), vec![P::Position(None)])], &mut {
            LIMIT
        })
        .unwrap(),
        reset
    );
}
#[test]
fn invalid_batches_are_rejected_without_changing_the_source() {
    let b = book(fixture!("01"));
    let xml = source(&b);
    for edits in [
        vec![edit(0, None, vec![P::Position(Some("bestFit".into()))])],
        vec![edit(0, None, vec![P::Percentage(true)])],
        vec![edit(99, None, vec![P::Value(true)])],
        vec![edit(0, Some(1048576), vec![P::Value(true)])],
        vec![edit(0, None, vec![P::Value(true), P::Value(false)])],
        vec![
            edit(0, None, vec![P::Value(true)]),
            edit(0, None, vec![P::Category(true)]),
        ],
    ] {
        assert!(set_chart_labels(xml, &edits, &mut { LIMIT }).is_err());
    }
    assert!(set_chart_labels(xml, &[edit(0, None, vec![P::Value(false)])], &mut 1).is_err());
    assert_eq!(set_chart_labels(xml, &[], &mut { LIMIT }).unwrap(), xml);
}
#[test]
fn a_point_can_keep_its_current_value_while_the_same_batch_changes_the_series() {
    let b = book(fixture!("01"));
    let xml = source(&b);
    for edits in [
        vec![
            edit(0, None, vec![P::Value(false)]),
            edit(0, Some(1), vec![P::Value(true)]),
        ],
        vec![
            edit(0, Some(1), vec![P::Value(true)]),
            edit(0, None, vec![P::Value(false)]),
        ],
    ] {
        let changed = set_chart_labels(xml, &edits, &mut { LIMIT }).unwrap();
        let info = inspect_chart(&changed, &mut { LIMIT }).unwrap();
        assert!(!info.series_labels[0].defaults.value);
        assert!(info.series_labels[0].points[0].1.value);
    }
}

#[test]
fn inspection_bounds_inherited_strings_before_cloning_them_for_each_point() {
    let b = book(fixture!("01"));
    let xml = source(&b);
    let points = (0..1000)
        .map(|i| format!("<c:dLbl><c:idx val=\"{i}\"/></c:dLbl>"))
        .collect::<String>();
    let xml = xml.replacen(
        "<c:dLbls>",
        &format!(
            "<c:dLbls>{points}<c:separator>{}</c:separator>",
            "x".repeat(20000)
        ),
        1,
    );
    let budget = xml.len() * 64 + 5_000_000;
    assert!(
        inspect_chart(&xml, &mut { budget })
            .unwrap_err()
            .contains("work limit")
    );
}
#[test]
fn aliases_foreign_properties_and_group_point_inheritance_survive_sparse_edits() {
    let b = book(fixture!("01"));
    let xml = source(&b)
        .replace(
            "<c:dLbls>",
            "<c:dLbls><x:showVal xmlns:x=\"urn:foreign\" val=\"0\"/>",
        )
        .replace("xmlns:c=", "xmlns:q=")
        .replace("<c:", "<q:")
        .replace("</c:", "</q:");
    let changed = set_chart_labels(
        &xml,
        &[
            edit(0, None, vec![P::Value(false), P::LegendKey(true)]),
            edit(0, Some(0), vec![P::Hidden(true)]),
            edit(1, Some(1), vec![P::NumberFormat(Some("0.000".into()))]),
        ],
        &mut { LIMIT },
    )
    .unwrap();
    assert!(changed.contains("<x:showVal xmlns:x=\"urn:foreign\" val=\"0\"/>"));
    let info = inspect_chart(&changed, &mut { LIMIT }).unwrap();
    assert!(!info.series_labels[0].defaults.value);
    assert!(info.series_labels[0].defaults.legend_key);
    assert!(info.series_labels[0].points[0].1.hidden);
    let reset = set_chart_labels(
        &changed,
        &[edit(1, Some(1), vec![P::NumberFormat(None)])],
        &mut { LIMIT },
    )
    .unwrap();
    assert_eq!(
        inspect_chart(&reset, &mut { LIMIT }).unwrap().series_labels[1].points[0]
            .1
            .number_format,
        None
    );
}

#[test]
fn unlabeled_charts_gain_live_formatted_labels_and_point_edits_render() {
    let mut b = book(include_bytes!("../fixtures/charts/chart_format02.xlsx"));
    let original = source(&b).to_owned();
    assert!(labels(&b.render_chart(0, &original, [480., 288.], LIMIT).unwrap()).is_empty());
    let changed = set_chart_labels(
        &original,
        &[
            edit(
                0,
                None,
                vec![
                    P::Value(true),
                    P::NumberFormat(Some("0.0".into())),
                    P::Position(Some("r".into())),
                ],
            ),
            edit(0, Some(1), vec![P::Hidden(true)]),
        ],
        &mut { LIMIT },
    )
    .unwrap();
    let svg = b.render_chart(0, &changed, [480., 288.], LIMIT).unwrap();
    assert_eq!(labels(&svg).len(), 4);
    assert!(
        labels(&svg)
            .iter()
            .all(|label| label.contains(".0</tspan>"))
    );
    assert_eq!(
        inspect_chart(&changed, &mut { LIMIT }).unwrap().sources,
        inspect_chart(&original, &mut { LIMIT }).unwrap().sources
    );
    *b.options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = changed;
    b.edit(&[(0, 0, 1, "42")], LIMIT).unwrap();
    let before = b.to_json();
    let svg = b.render_chart(0, source(&b), [480., 288.], LIMIT).unwrap();
    assert!(svg.contains("42.0</tspan>"));
    assert_eq!(b.to_json(), before);
}
