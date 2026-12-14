use safe_bash_rust::commands::spreadsheet::Spreadsheet;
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
fn render(book: &Spreadsheet) -> String {
    book.render_chart(0, source(book), [480., 288.], LIMIT)
        .unwrap()
}
fn labels(svg: &str) -> Vec<&str> {
    svg.split("<g data-label=")
        .skip(1)
        .map(|s| s.split("</g>").next().unwrap())
        .collect()
}
fn texts(svg: &str) -> Vec<String> {
    labels(svg)
        .iter()
        .map(|s| {
            s.split("<tspan ")
                .skip(1)
                .map(|s| {
                    s.split_once('>')
                        .unwrap()
                        .1
                        .split("</tspan>")
                        .next()
                        .unwrap()
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .collect()
}
// Original XlsxWriter comparison workbooks, BSD-2-Clause; see fixtures/charts/README.md.
#[test]
fn original_label_positions_render_for_every_supported_chart_family() {
    for (bytes, count) in [
        (fixture!("01"), 10),
        (fixture!("02"), 10),
        (fixture!("03"), 10),
        (fixture!("04"), 10),
        (fixture!("05"), 15),
        (fixture!("06"), 15),
        (fixture!("07"), 5),
        (fixture!("08"), 5),
        (fixture!("09"), 10),
        (fixture!("10"), 10),
        (fixture!("11"), 5),
        (fixture!("12"), 5),
        (fixture!("13"), 5),
        (fixture!("14"), 5),
        (fixture!("15"), 5),
    ] {
        let b = book(bytes);
        let before = b.to_json();
        let svg = render(&b);
        assert_eq!(labels(&svg).len(), count, "{svg}");
        assert_eq!(b.to_json(), before);
        assert!(!svg.contains("NaN") && !svg.contains("Infinity"));
        let exported = Spreadsheet::import_xlsx(&b.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        assert_eq!(texts(&render(&exported)), texts(&svg));
    }
}
#[test]
fn custom_labels_replace_values_and_deleted_labels_stay_hidden() {
    for (bytes, expected) in [
        (fixture!("26"), vec!["33", "2", "3", "4", "5"]),
        (fixture!("28"), vec!["123", "abc", "3", "foo", "bar"]),
        (fixture!("29"), vec!["2", "3", "4", "5"]),
        (fixture!("30"), vec!["2", "4"]),
        (
            fixture!("31"),
            vec![
                "33",
                "Series 1\n2\n2",
                "Series 1\n3\n3",
                "Series 1\n4\n4",
                "Series 1\n5\n5",
            ],
        ),
    ] {
        assert_eq!(texts(&render(&book(bytes))), expected);
    }
}
#[test]
fn linked_labels_use_live_cells_in_preview_worksheet_and_excel_roundtrip() {
    let mut b = book(fixture!("27"));
    assert_eq!(texts(&render(&b))[0], "10");
    b.edit(&[(0, 0, 3, "<script> & live"), (0, 1, 0, "123.25")], LIMIT)
        .unwrap();
    let before = b.to_json();
    let svg = render(&b);
    assert_eq!(&texts(&svg)[..2], ["&lt;script&gt; &amp; live", "123.25"]);
    assert!(!svg.contains("<script>"));
    let chart = b.render_charts(0, [0., 0., 2000., 2000.], LIMIT).unwrap();
    assert_eq!(texts(chart[0].svg.as_ref().unwrap()), texts(&svg));
    assert_eq!(b.to_json(), before);
    let b = book(&b.export_xlsx(LIMIT).unwrap());
    assert_eq!(texts(&render(&b)), texts(&svg));
}
#[test]
fn label_number_formats_and_separators_are_applied() {
    assert_eq!(
        texts(&render(&book(fixture!("22"))))[..5],
        ["1.00", "2.00", "3.00", "4.00", "5.00"]
    );
    let svg = render(&book(fixture!("18")));
    let t = texts(&svg);
    assert_eq!(t[0], "1\n1");
    assert_eq!(t[5], "1; 2");
    assert_eq!(t[10], "1. 3");
    let svg = render(&book(fixture!("19")));
    let t = texts(&svg);
    assert_eq!(t[5], "1\n2");
    assert_eq!(t[10], "1 3");
}
#[test]
fn point_overrides_inherit_series_settings_and_fonts() {
    let svg = render(&book(fixture!("54")));
    assert_eq!(texts(&svg), ["1", "2", "3", "4", "5"]);
    let first = labels(&svg)[0];
    assert!(
        first.contains("#00B050") && first.contains("#FF0000"),
        "{first}"
    );
    assert!(
        first.contains("font-weight=\"bold\"") && first.contains("font-style=\"italic\""),
        "{first}"
    );
    assert!(!labels(&svg)[1].contains("#00B050"));
}

#[test]
fn labels_follow_namespaces_and_group_series_point_inheritance() {
    let b = book(fixture!("01"));
    let xml = source(&b).replace(
        "<c:barDir",
        "<c:dLbls><c:showCatName val=\"1\"/></c:dLbls><c:barDir",
    );
    let svg = b.render_chart(0, &xml, [480., 288.], LIMIT).unwrap();
    assert_eq!(texts(&svg)[0], "1\n1");
    assert_eq!(texts(&svg).len(), 15);
    let xml = xml
        .replace("xmlns:c=", "xmlns:q=")
        .replace("<c:", "<q:")
        .replace("</c:", "</q:");
    assert_eq!(
        texts(&b.render_chart(0, &xml, [480., 288.], LIMIT).unwrap()),
        texts(&svg)
    );
    let xml = source(&b).replace(
        "<c:dLbls>",
        "<c:dLbls><evil:showCatName xmlns:evil=\"urn:foreign\" val=\"1\"/>",
    );
    assert_eq!(
        texts(&b.render_chart(0, &xml, [480., 288.], LIMIT).unwrap())[0],
        "1"
    );
}
#[test]
fn label_date_formats_use_the_workbook_date_system_and_obey_work_limits() {
    let mut b = book(fixture!("22"));
    let xml = source(&b).replace("#,##0.00", "yyyy-mm-dd");
    assert_eq!(
        texts(&b.render_chart(0, &xml, [480., 288.], LIMIT).unwrap())[0],
        "1900-01-01"
    );
    b.options.date1904 = true;
    assert_eq!(
        texts(&b.render_chart(0, &xml, [480., 288.], LIMIT).unwrap())[0],
        "1904-01-02"
    );
    let xml = xml.replace("yyyy-mm-dd", &"0".repeat(100000));
    assert!(b.render_chart(0, &xml, [480., 288.], 3000000).is_err());
}

#[test]
fn original_percentage_legend_key_font_and_rotation_cases() {
    let svg = render(&book(fixture!("21")));
    assert_eq!(texts(&svg)[0], "Series 1; 1; 1.00; 0.07");
    assert_eq!(svg.matches("data-legend-key=").count(), 5);
    assert!(labels(&svg)[0].contains("font-family=\"&quot;Consolas&quot;"));
    let svg = render(&book(fixture!("20")));
    assert_eq!(svg.matches("data-legend-key=").count(), 5);
    let svg = render(&book(fixture!("23")));
    assert!(labels(&svg)[0].contains("font-family=\"&quot;Consolas&quot;"));
    let svg = render(&book(fixture!("24")));
    assert!(labels(&svg)[0].contains("font-size=\"16.000\""));
    let svg = render(&book(fixture!("25")));
    assert!(labels(&svg)[0].contains("rotate(45.000)"));
    assert!(labels(&svg)[5].contains("rotate(-45.000)"));
}

fn center(label: &str) -> [f64; 2] {
    let s = label
        .split("translate(")
        .nth(1)
        .unwrap()
        .split(')')
        .next()
        .unwrap();
    let p: Vec<_> = s.split_whitespace().map(|n| n.parse().unwrap()).collect();
    [p[0], p[1]]
}
fn rectangle_attributes(element: &str) -> [f64; 4] {
    ["x", "y", "width", "height"].map(|a| {
        element
            .split(&format!("{a}=\""))
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .parse()
            .unwrap()
    })
}

#[test]
fn automatic_point_labels_stay_clear_of_axes_and_legend() {
    for bytes in [fixture!("05"), fixture!("08")] {
        let b = book(bytes);
        let before = b.to_json();
        for width in [320., 480.] {
            for rotation in [0, 45] {
                let xml = source(&b)
                    .replace("axPos val=\"l\"", "axPos val=\"r\"")
                    .replace("<c:dLbls>", &format!("<c:dLbls><c:numFmt formatCode=\"0.00000000\" sourceLinked=\"0\"/><c:txPr><a:bodyPr rot=\"{}\"/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr></a:p></c:txPr>", rotation * 60000));
                let svg = b.render_chart(0, &xml, [width, 288.], LIMIT).unwrap();
                let clip = svg
                    .split("<clipPath ")
                    .nth(1)
                    .unwrap()
                    .split("<rect ")
                    .nth(1)
                    .unwrap();
                let [left, top, pw, ph] = rectangle_attributes(clip);
                // The first series has no authored position; later series do.
                for label in labels(&svg).into_iter().take(5) {
                    let [_, _, width, height] =
                        rectangle_attributes(label.split("<rect ").nth(1).unwrap());
                    let bounds = safe_bash_rust::commands::spreadsheet::chart::oriented_bounds(
                        safe_bash_rust::commands::spreadsheet::chart::OrientedRectangle {
                            center: center(label),
                            width,
                            height,
                            angle: f64::from(rotation).to_radians(),
                        },
                    );
                    assert!(
                        bounds.x >= left - 0.002
                            && bounds.y >= top - 0.002
                            && bounds.x + bounds.width <= left + pw + 0.002
                            && bounds.y + bounds.height <= top + ph + 0.002,
                        "automatic label overlaps axis/legend space: {bounds:?}, plot {left},{top},{pw},{ph}"
                    );
                }
            }
        }
        assert_eq!(b.to_json(), before);
    }
}

#[test]
fn automatic_layout_preserves_authored_positions_and_excel_content() {
    let mut b = book(fixture!("08"));
    let xml = source(&b).replace(
        "<c:dLbls>",
        "<c:dLbls><c:numFmt formatCode=\"0.00000000\" sourceLinked=\"0\"/>",
    );
    *b.options
        .drawings
        .get_mut(&0)
        .unwrap()
        .charts
        .values_mut()
        .next()
        .unwrap() = xml.clone();
    let automatic = render(&b);
    let explicit = b
        .render_chart(
            0,
            &xml.replace("<c:dLbls>", "<c:dLbls><c:dLblPos val=\"r\"/>"),
            [480., 288.],
            LIMIT,
        )
        .unwrap();
    assert!(center(labels(&automatic)[4])[0] < center(labels(&explicit)[4])[0]);
    assert_eq!(source(&b), xml);
    let reopened = book(&b.export_xlsx(LIMIT).unwrap());
    assert_eq!(render(&reopened), automatic);
    assert!(!source(&reopened).contains("dLblPos"));

    // An oversized label has no fitting candidate. Keep its content and the
    // existing canvas fallback instead of hiding it or changing the workbook.
    let long = xml.replace("0.00000000", &format!("&quot;{}&quot;", "w".repeat(100)));
    let svg = b.render_chart(0, &long, [120., 100.], LIMIT).unwrap();
    assert_eq!(labels(&svg).len(), 5);
    assert!(!svg.contains("NaN") && !svg.contains("Infinity"));
}
fn rect(svg: &str) -> [f64; 4] {
    let s = svg
        .split("data-series=\"0\"")
        .nth(1)
        .unwrap()
        .split("<rect ")
        .nth(1)
        .unwrap()
        .split('>')
        .next()
        .unwrap();
    ["x", "y", "width", "height"].map(|a| {
        s.split(&format!("{a}=\""))
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .parse()
            .unwrap()
    })
}
#[test]
fn point_positions_override_series_positions_and_labels_are_not_plot_clipped() {
    for bytes in [fixture!("48"), fixture!("53")] {
        let svg = render(&book(bytes));
        assert_eq!(
            texts(&svg),
            ["31", "2", "3", "4", "5", "32", "4", "6", "8", "10"]
        );
        assert!(svg.find("data-label=").unwrap() > svg.rfind("data-series=").unwrap());
    }
    let svg = render(&book(fixture!("49")));
    assert_eq!(
        texts(&svg),
        ["2", "2", "3", "4", "5", "4", "4", "6", "8", "10"]
    );
    for bytes in [fixture!("50"), fixture!("52"), fixture!("54")] {
        let svg = render(&book(bytes));
        let [x, y, w, h] = rect(&svg);
        let [lx, ly] = center(labels(&svg)[0]);
        assert!(
            (lx - x - w / 2.).abs() < 0.002 && (ly - y - h / 2.).abs() < 0.002,
            "{svg}"
        );
    }
    assert_eq!(
        texts(&render(&book(fixture!("51")))),
        ["1", "2", "3", "4", "5", "2", "4", "6", "8", "10"]
    );
}
#[test]
fn negative_bars_place_outside_labels_beyond_the_value_end() {
    for (bytes, horizontal) in [(fixture!("01"), false), (fixture!("03"), true)] {
        let mut b = book(bytes);
        b.edit(&[(0, 0, 0, "-3")], LIMIT).unwrap();
        let svg = render(&b);
        let [x, y, w, h] = rect(&svg);
        let [lx, ly] = center(labels(&svg)[0]);
        assert_eq!(texts(&svg)[0], "-3");
        if horizontal {
            assert!(lx < x, "{lx} >= {x}");
        } else {
            assert!(ly > y + h, "{ly} <= {}", y + h);
        }
        assert!(w > 0. && h > 0.);
    }
}

#[test]
fn outside_pie_labels_fit_inside_the_chart_canvas() {
    let svg = render(&book(fixture!("12")));
    for label in labels(&svg) {
        let [x, y] = center(label);
        let rect = label.split("<rect ").nth(1).unwrap();
        let width: f64 = rect
            .split("width=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        let height: f64 = rect
            .split("height=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .parse()
            .unwrap();
        assert!(
            x - width / 2. >= 0.
                && x + width / 2. <= 480.
                && y - height / 2. >= 0.
                && y + height / 2. <= 288.,
            "label clipped at [{x}, {y}]: {label}"
        );
    }
}

#[test]
fn visible_only_pie_excludes_hidden_orders_from_slices_and_percentages() {
    let mut b = book(include_bytes!("../fixtures/charts/hidden-order-share.xlsx"));
    let before = b.to_json();
    assert_eq!(texts(&render(&b)), ["40%", "60%"]);
    let charts = b.render_charts(0, [0., 0., 2000., 2000.], LIMIT).unwrap();
    assert_eq!(texts(charts[0].svg.as_ref().unwrap()), ["40%", "60%"]);
    assert_eq!(b.to_json(), before);

    // Export retains the hidden order and its cache for consumers plotting all rows.
    let exported = book(&b.export_xlsx(LIMIT).unwrap());
    assert_eq!(texts(&render(&exported)), ["40%", "60%"]);
    assert!(source(&exported).contains(">950<"));
    let all = source(&b).replace("plotVisOnly val=\"1\"", "plotVisOnly val=\"0\"");
    assert_eq!(
        texts(&b.render_chart(0, &all, [480., 288.], LIMIT).unwrap()),
        ["2%", "3%", "95%"]
    );
    b.sheets[0].rows.entry(2).or_default().hidden = false;
    assert_eq!(texts(&render(&b)), ["2%", "3%", "95%"]);

    // A hidden middle point must not change the surviving point identities.
    b.sheets[0].rows.entry(1).or_default().hidden = true;
    let svg = render(&b);
    assert_eq!(texts(&svg), ["2%", "98%"]);
    assert!(svg.contains("data-label=\"2\""));
    assert!(!svg.contains("data-label=\"1\""));
}
