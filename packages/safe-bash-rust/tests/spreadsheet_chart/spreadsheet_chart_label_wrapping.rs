// Preserve the original Office layout fractions verbatim.
#![allow(clippy::excessive_precision)]
use safe_bash_rust::commands::spreadsheet::Spreadsheet;

const LIMIT: usize = 64 * 1024 * 1024;
// Original chart part from LibreOffice tdf146487.pptx, chart2/qa/extras/data/pptx,
// d5c36526e8cd74b16bcb9964d3ecd69d13b9e32a. See LICENSE.LibreOffice.
const SOURCE: &str = include_str!("../fixtures/charts/tdf146487-chart.xml");

fn label(svg: &str, index: usize) -> &str {
    svg.split(&format!("<g data-label=\"{index}\">"))
        .nth(1)
        .unwrap()
        .split("</g>")
        .next()
        .unwrap()
}
fn dimension(label: &str, name: &str) -> f64 {
    label
        .split("<rect ")
        .nth(1)
        .unwrap()
        .split(&format!("{name}=\""))
        .nth(1)
        .unwrap()
        .split('"')
        .next()
        .unwrap()
        .parse()
        .unwrap()
}

#[test]
fn original_office_extension_widths_bound_wrapped_chart_labels() {
    let mut book = Spreadsheet::new();
    book.options.theme = Some(include_str!("../fixtures/charts/tdf146487-theme.xml").into());
    let sheet = book.add_sheet("Use Case Exploration").unwrap();
    // Restore the source cells from this standalone chart's original caches.
    book.edit(
        &[
            (sheet, 57, 3, "Green"),
            (sheet, 58, 3, "Redred"),
            (sheet, 59, 3, "Green"),
            (sheet, 57, 4, "112233"),
            (sheet, 58, 4, "1234567"),
            (sheet, 59, 4, "7654321"),
        ],
        LIMIT,
    )
    .unwrap();
    let before = book.to_json();
    for canvas in [[180., 227.], [360., 454.]] {
        let svg = book.render_chart(0, SOURCE, canvas, LIMIT).unwrap();
        for (index, fraction) in [
            0.38009319344558284,
            0.30584866815770179,
            0.36702429291674288,
        ]
        .into_iter()
        .enumerate()
        {
            let label = label(&svg, index);
            let width = dimension(label, "width");
            assert!(
                width <= canvas[0] * fraction + 0.001,
                "label {index}: text box {width} exceeds custom width {}",
                canvas[0] * fraction
            );
        }
    }
    assert_eq!(book.to_json(), before);
}

#[test]
fn rich_runs_wrap_across_style_boundaries_without_losing_text_or_formatting() {
    let mut book = Spreadsheet::new();
    book.options.theme = Some(include_str!("../fixtures/charts/tdf146487-theme.xml").into());
    let sheet = book.add_sheet("Use Case Exploration").unwrap();
    book.edit(&[(sheet, 57, 3, "Green"), (sheet, 57, 4, "112233")], LIMIT)
        .unwrap();
    let source = SOURCE.replacen("<c:idx val=\"0\"/><c:layout>",
        r#"<c:idx val="0"/><c:tx><c:rich><a:bodyPr wrap="square"/><a:p><a:r><a:rPr sz="900"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:rPr><a:t>Red small </a:t></a:r><a:r><a:rPr sz="1800" b="1"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill></a:rPr><a:t>blue large words</a:t></a:r></a:p></c:rich></c:tx><c:layout>"#, 1);
    let svg = book.render_chart(0, &source, [180., 227.], LIMIT).unwrap();
    let label = label(&svg, 0);
    assert!(
        dimension(label, "width") <= 180. * 0.38009319344558284 + 0.001,
        "{label}"
    );
    assert!(
        label.contains("#FF0000")
            && label.contains("#0000FF")
            && label.contains("font-weight=\"bold\"")
    );
    let text: String = label
        .split("<tspan ")
        .skip(1)
        .map(|s| {
            s.split_once('>')
                .unwrap()
                .1
                .split("</tspan>")
                .next()
                .unwrap()
        })
        .collect();
    assert_eq!(
        text.split_whitespace().collect::<String>(),
        "Redsmallbluelargewords"
    );
}

#[test]
fn invalid_foreign_and_disabled_widths_keep_existing_label_layout() {
    let mut book = Spreadsheet::new();
    book.options.theme = Some(include_str!("../fixtures/charts/tdf146487-theme.xml").into());
    let sheet = book.add_sheet("Use Case Exploration").unwrap();
    book.edit(&[(sheet, 57, 3, "Green"), (sheet, 57, 4, "112233")], LIMIT)
        .unwrap();
    let render = |source: &str| book.render_chart(0, source, [180., 227.], LIMIT).unwrap();
    let foreign = SOURCE.replace(
        "http://schemas.microsoft.com/office/drawing/2012/chart",
        "urn:foreign",
    );
    let unchanged = render(&foreign);
    let standard = foreign.replacen(
        "<c:manualLayout><c:x",
        "<c:manualLayout><c:w val=\"0.25\"/><c:x",
        1,
    );
    let extension = SOURCE.replace("0.38009319344558284", "0.25");
    assert_eq!(label(&render(&standard), 0), label(&render(&extension), 0));
    let no_wrap = SOURCE.replace("wrap=\"square\"", "wrap=\"none\"");
    assert_eq!(label(&render(&no_wrap), 0), label(&unchanged, 0));
    for width in ["0", "-1", "NaN", "INF", "1e308"] {
        let source = SOURCE.replace("0.38009319344558284", width);
        assert_eq!(label(&render(&source), 0), label(&unchanged, 0), "{width}");
    }
    let before = book.to_json();
    assert!(book.render_chart(0, SOURCE, [180., 227.], 1024).is_err());
    assert_eq!(book.to_json(), before);
}

#[test]
fn wrapped_rich_labels_survive_edits_json_and_excel_without_rewriting_labels() {
    let mut book = Spreadsheet::import_xlsx(
        include_bytes!("../fixtures/charts/chart_wrapped_labels.xlsx"),
        LIMIT,
    )
    .unwrap();
    let source = book.options.drawings[&0].charts.values().next().unwrap();
    let original_label = source
        .split("<c:dLbl>")
        .nth(1)
        .unwrap()
        .split("</c:dLbl>")
        .next()
        .unwrap()
        .to_owned();
    for stage in 0..3 {
        let before = book.to_json();
        let source = book.options.drawings[&0].charts.values().next().unwrap();
        for width in [320., 480., 800.] {
            let svg = book.render_chart(0, source, [width, 480.], LIMIT).unwrap();
            let label = label(&svg, 0);
            assert!(
                dimension(label, "width") <= width * 0.25 + 0.001,
                "{width}: {label}"
            );
            assert!(
                label.contains("#C93434")
                    && label.contains("#2760C5")
                    && label.contains("0.650000")
            );
            let text: String = label
                .split("<tspan ")
                .skip(1)
                .map(|s| {
                    s.split_once('>')
                        .unwrap()
                        .1
                        .split("</tspan>")
                        .next()
                        .unwrap()
                })
                .collect();
            assert_eq!(
                text.split_whitespace().collect::<String>(),
                "Revenue€42net&lt;forecast&gt;&amp;actualUpdatedtoday"
            );
        }
        assert_eq!(book.to_json(), before);
        // Export refreshes derived series caches; authored label XML stays exact.
        assert_eq!(
            source
                .split("<c:dLbl>")
                .nth(1)
                .unwrap()
                .split("</c:dLbl>")
                .next()
                .unwrap(),
            original_label
        );
        if stage == 0 {
            book = Spreadsheet::from_json(&before, LIMIT).unwrap();
            book.edit(&[(0, 20, 15, "Independent edit")], LIMIT)
                .unwrap();
        } else if stage == 1 {
            book = Spreadsheet::import_xlsx(&book.export_xlsx(LIMIT).unwrap(), LIMIT).unwrap();
        }
    }
}
