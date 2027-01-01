use diagram_renderer_rust::{
    DrawingStyle, render_dot_svg, render_dot_svg_with_style, render_mermaid_svg,
    render_mermaid_svg_with_style,
};

#[test]
fn styles_are_local_to_a_render() {
    let source = "flowchart LR\nA[Client] --> B[Server]";
    let classic = render_mermaid_svg(source, 65536).unwrap();
    let sketch = render_mermaid_svg_with_style(source, 65536, &DrawingStyle::sketch()).unwrap();
    assert!(sketch.contains("Chalkboard SE"));
    assert!(sketch.contains("data-id=\"A\""));
    assert_eq!(classic, render_mermaid_svg_with_style(source, 65536, &DrawingStyle::default()).unwrap());
    assert!(render_mermaid_svg_with_style(source, sketch.len()-1, &DrawingStyle::sketch()).is_err());
    let dot = "digraph { a [fillcolor=gold,style=filled]; a -> b }";
    let render = |s: &DrawingStyle| render_dot_svg_with_style(dot, &[], &[], &[], s).unwrap();
    let styled = String::from_utf8(render(&DrawingStyle::sketch())).unwrap();
    assert!(styled.contains("Chalkboard SE") && styled.contains("gold"));
    assert_eq!(render(&DrawingStyle::default()), render_dot_svg(dot, &[], &[], &[]).unwrap());
}
