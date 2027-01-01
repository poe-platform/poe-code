use diagram_renderer_rust::{
    DrawingStyle, render_dot_svg, render_dot_svg_with_style, render_mermaid_svg,
    render_mermaid_svg_with_style,
};

#[test]
fn styles_are_local_to_a_render() {
    let source = "flowchart LR\nA[Client] --> B[Server]";
    let classic = render_mermaid_svg(source, 65536).unwrap();
    let sketch = render_mermaid_svg_with_style(source, 65536, &DrawingStyle::sketch()).unwrap();
    assert!(sketch.contains("font-family=\"Gallery Ink, Chalkboard SE"));
    assert_eq!(sketch.matches("@font-face").count(), 1);
    assert!(sketch.contains("data-id=\"A\""));
    assert_eq!(
        classic,
        render_mermaid_svg_with_style(source, 65536, &DrawingStyle::default()).unwrap()
    );
    assert!(
        render_mermaid_svg_with_style(source, sketch.len() - 1, &DrawingStyle::sketch()).is_err()
    );
    let dot = "digraph { a [fillcolor=gold,style=filled]; a -> b }";
    let render = |s: &DrawingStyle| render_dot_svg_with_style(dot, &[], &[], &[], s).unwrap();
    let styled = String::from_utf8(render(&DrawingStyle::sketch())).unwrap();
    assert!(styled.contains("font-family=\"Gallery Ink, Chalkboard SE") && styled.contains("gold"));
    assert_eq!(styled.matches("@font-face").count(), 1);
    assert_eq!(
        render(&DrawingStyle::default()),
        render_dot_svg(dot, &[], &[], &[]).unwrap()
    );
}

#[test]
fn handwritten_labels_are_measured_before_layout() {
    let source = "flowchart LR\nA[Server request validation] --> B[Done]";
    let sketch = DrawingStyle::sketch();
    let svg = render_mermaid_svg_with_style(source, 65536, &sketch).unwrap();
    assert!(svg.contains("font-size=\"15\""));
    let width = |svg: &str| {
        svg.split("width=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .parse::<f64>()
            .unwrap()
    };
    assert!(width(&svg) > width(&render_mermaid_svg(source, 65536).unwrap()));
    let svg = sketch
        .apply(
            "<svg><rect width='50' height='20' stroke='gold' stroke-width='1.25'/></svg>".into(),
            65536,
        )
        .unwrap();
    assert!(svg.contains("stroke-width='1.25'"));
}

#[test]
fn short_segments_keep_their_terminals() {
    let svg = DrawingStyle::sketch()
        .apply("<svg><line x2='8'/></svg>".into(), 1024)
        .unwrap();
    assert!(svg.contains("M 0 0 Q 4 -0.067 8 0"));
}

#[test]
fn dark_flow_uses_gallery_advances_only_for_gallery_labels() {
    let source = "---\nconfig:\n  theme: dark\n---\nflowchart LR\nA[AAAA] --> B[Done]";
    let mut style = DrawingStyle::sketch();
    let svg = render_mermaid_svg_with_style(source, 65536, &style).unwrap();
    assert!(svg.contains("background-color:#0b1120"));
    assert!(svg.contains("textLength=\"47.04\""));
    assert_eq!(svg.matches("@font-face").count(), 1);

    style.font_family = Some("Custom Hand, Arial, cursive".into());
    let custom = render_mermaid_svg_with_style(source, 65536, &style).unwrap();
    assert!(!custom.contains("textLength=\"47.04\""));
    assert!(!custom.contains("@font-face"));
    assert!(custom.contains("Custom Hand, Arial, cursive"));
    let classic = render_mermaid_svg(source, 65536).unwrap();
    assert!(!classic.contains("Gallery Ink"));
    assert!(!classic.contains("textLength=\"47.04\""));
}
