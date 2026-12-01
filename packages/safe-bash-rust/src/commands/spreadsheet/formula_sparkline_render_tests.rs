use crate::commands::spreadsheet::Spreadsheet;
const LIMIT: usize = 32 * 1024 * 1024;
fn svg(formula: &str) -> String {
    let mut book = Spreadsheet::new();
    book.edit(&[(0, 0, 0, formula)], LIMIT).unwrap();
    book.formula_sparkline(0, 0, 0)
        .unwrap()
        .render([100., 30.], Some("#123456"), LIMIT)
        .unwrap()
}
#[test]
fn formula_chart_types_colors_scales_and_axes_render_without_network() {
    let line = svg("=SPARKLINE({1,3,2})");
    assert!(line.contains("#123456"));
    assert!(line.contains("<path"));
    let column = svg(
        r#"=SPARKLINE({-1,3,2},{"charttype","column";"axis",TRUE;"axiscolor","red";"highcolor","lime";"negcolor","blue"})"#,
    );
    assert_eq!(column.matches("<rect").count(), 3);
    assert!(column.contains("#00FF00"));
    assert!(column.contains("#0000FF"));
    assert!(column.contains("#FF0000"));
    let win = svg(r#"=SPARKLINE({-1,0,2},{"charttype","winloss"})"#);
    assert_eq!(win.matches("<rect").count(), 2);
    let bar =
        svg(r#"=SPARKLINE({2,3,5},{"charttype","bar";"max",20;"color1","red";"color2","blue"})"#);
    assert_eq!(bar.matches("<rect").count(), 3);
    assert!(bar.contains("width=\"10.000\""));
    assert!(bar.contains("width=\"15.000\""));
    assert!(bar.contains("width=\"25.000\""));
    assert_ne!(
        bar,
        svg(
            r#"=SPARKLINE({2,3,5},{"charttype","bar";"max",20;"color1","red";"color2","blue";"rtl",TRUE})"#
        )
    );
}
#[test]
fn explicit_x_bounds_clip_segments_without_changing_their_slope() {
    let line = svg(r#"=SPARKLINE({0,0;10,10},{"xmin",2;"xmax",8;"ymin",0;"ymax",10})"#);
    // The visible endpoints are (2,2) and (8,8), not the original (0,0)/(10,10).
    assert!(line.contains("M3.000 22.200"), "{line}");
    assert!(line.contains("L97.000 7.800"), "{line}");
}
#[test]
fn rendering_limits_and_extreme_values_remain_finite() {
    for formula in [
        "=SPARKLINE({-1e308,1e308,0})",
        r#"=SPARKLINE({1e308,1e308},{"charttype","bar"})"#,
        r#"=SPARKLINE({0,1e308;1e308,-1e308},{"xmin",1;"xmax",10})"#,
    ] {
        let image = svg(formula);
        assert!(!image.contains("NaN") && !image.contains("inf"), "{image}");
    }
    let mut b = Spreadsheet::new();
    b.edit(&[(0, 0, 0, "=SPARKLINE({1,2})")], LIMIT).unwrap();
    let chart = b.formula_sparkline(0, 0, 0).unwrap();
    assert!(chart.render([100., 30.], None, 16).is_err());
    assert!(chart.render([f64::NAN, 30.], None, LIMIT).is_err());
    assert!(chart.render([100., 30.], Some("url(bad)"), LIMIT).is_err());
}

#[test]
fn chart_specific_options_do_not_enable_other_chart_features() {
    assert_eq!(
        svg("=SPARKLINE({1,3,2})"),
        svg(r#"=SPARKLINE({1,3,2},{"axis",TRUE;"firstcolor","red";"highcolor","lime"})"#)
    );
    assert_eq!(
        svg(r#"=SPARKLINE({1,3,2},{"charttype","winloss"})"#),
        svg(r#"=SPARKLINE({1,3,2},{"charttype","winloss";"ymin",100;"ymax",200})"#)
    );
}
