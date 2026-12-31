use diagram_renderer_rust::render_mermaid_svg;

#[test]
fn semantic_svg_retains_nodes_edges_and_accessibility() {
    let svg = render_mermaid_svg(
        "flowchart LR\naccTitle: A & B\naccDescr: <Overview>\nA[Start] -->|next| B[Finish]",
        65536,
    )
    .unwrap();
    assert!(svg.starts_with("<svg xmlns="));
    assert!(svg.contains("role=\"img\""));
    assert_eq!(svg.matches("class=\"mmdc-node\"").count(), 3);
    assert_eq!(svg.matches("class=\"mmdc-edge\"").count(), 1);
    assert!(svg.contains("<title>A &amp; B</title>"));
    assert!(svg.contains("<desc>&lt;Overview&gt;</desc>"));
    assert!(svg.contains("id=\"mmdc-shadow\""));
    assert!(svg.contains("id=\"mmdc-dart\""));
    assert!(svg.contains(">Start</text>"));
}

#[test]
fn semantic_svg_retains_authored_viewport_theme_and_chart_title() {
    let svg = render_mermaid_svg("---\nconfig:\n  width: 400\n  theme: dark\n  backgroundColor: transparent\n---\npie title Shares\n\"Done\": 2\n\"Pending\": 1", 65536).unwrap();
    assert!(svg.contains("width=\"400\""));
    assert!(svg.contains("<title>Shares</title>"));
    assert!(!svg.lines().any(|line| line.starts_with("<rect width=")));
}

#[test]
fn semantic_svg_rejects_invalid_source_and_input_or_output_overflow() {
    assert!(render_mermaid_svg("imaginaryDiagram\nA-->B", 65536).is_err());
    assert!(
        render_mermaid_svg("flowchart LR\nA-->B", 1)
            .unwrap_err()
            .contains("input byte limit")
    );
    assert!(
        render_mermaid_svg("flowchart LR\nA-->B", 1024)
            .unwrap_err()
            .contains("output byte limit")
    );
}

#[test]
fn semantic_svg_keeps_sequence_notes_and_pie_slices_selectable() {
    let sequence = render_mermaid_svg(
        "sequenceDiagram\nAlice->>Bob: Hello\nNote over Bob: Read",
        65536,
    )
    .unwrap();
    assert!(sequence.contains("data-id=\"seq_msg_1\""));
    assert!(sequence.contains("class=\"mmdc-note\""));
    let pie = render_mermaid_svg("pie\n\"A\": 1\n\"B\": 2", 65536).unwrap();
    assert_eq!(pie.matches("class=\"mmdc-pie-slice\"").count(), 2);
}
