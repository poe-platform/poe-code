use diagram_renderer_rust::{render_graphviz, render_mermaid};
use document_ast_rust::vector::{Node, NodeKind};
fn inspect(nodes: &[Node], text: &mut Vec<String>, paths: &mut usize) {
    for node in nodes {
        assert!(node.clip.is_none(), "Native diagram geometry must not need clipping");
        match &node.kind {
            NodeKind::Group(nodes) => inspect(nodes, text, paths),
            NodeKind::Text(run) => {
                assert!(run.width > 0.);
                text.push(run.text.clone());
            }
            NodeKind::Path { path, .. } => {
                assert!(!path.segments.is_empty());
                *paths += 1;
            }
            NodeKind::Raster(_) => panic!("A native diagram must remain editable vectors and text"),
        }
    }
}
#[test]
fn every_native_mermaid_family_keeps_text_and_geometry() {
    for (source, expected) in [
        (
            "flowchart LR\n A[Start] --> B{Ready?}\n B -->|yes| C[Done]",
            "Start",
        ),
        (
            "sequenceDiagram\n participant A as Alice\n participant B as Bob\n A->>B: Hello\n B-->>A: Thanks",
            "Hello",
        ),
        (
            "stateDiagram-v2\n [*] --> Active\n Active --> [*]",
            "Active",
        ),
        (
            "classDiagram\n class Person\n class Team\n Person --> Team",
            "Person",
        ),
        ("erDiagram\n PERSON ||--o{ ORDER : places", "PERSON"),
        ("pie title Sample\n \"Done\": 2\n \"Pending\": 1", "Done"),
        (
            "gantt\n title Schedule\n dateFormat YYYY-MM-DD\n section Build\n Work :a, 2025-01-01, 2d",
            "Work",
        ),
        (
            "gitGraph\n commit\n branch work\n checkout work\n commit",
            "work",
        ),
        ("mindmap\n root((Root))\n  Child", "Root"),
        ("timeline\n title Timeline\n 2025 : Launch", "Launch"),
        (
            "journey\n title Day\n section Work\n Plan: 5: Alice",
            "Plan",
        ),
    ] {
        let output = render_mermaid(source, 16 * 1024 * 1024)
            .unwrap_or_else(|error| panic!("{source}\n{error}"));
        assert!(output.svg.contains("<svg") && output.svg.contains("<text"));
        let (mut text, mut paths) = (vec![], 0);
        inspect(&output.scene.nodes, &mut text, &mut paths);
        assert!(paths > 0);
        assert!(
            text.iter().any(|s| s.contains(expected)),
            "{source}: {text:?}"
        );
        assert!(output.scene.width > 0. && output.scene.height > 0.);
    }
}
#[test]
fn graphviz_shapes_records_labels_and_arrows_remain_editable() {
    let output=render_graphviz(r##"digraph {rankdir=LR; bgcolor="#fff"; subgraph cluster_team {label="Team"; a [shape=record,label="{Name|Value}"];} b [shape=diamond,label="Ready?"]; c [shape=cylinder,label="Data"]; a -> b [label="check",style=dashed]; b -> c; }"##,16*1024*1024).unwrap();
    let (mut text, mut paths) = (vec![], 0);
    inspect(&output.scene.nodes, &mut text, &mut paths);
    for expected in ["Team", "Name", "Value", "Ready?", "Data", "check"] {
        assert!(text.iter().any(|s| s == expected), "{text:?}");
    }
    assert!(paths >= 10);
    assert!(output.svg.contains("Ready?"));
}
#[test]
fn diagram_admission_is_bounded_and_unknown_families_fail() {
    assert!(
        render_mermaid("flowchart LR\n A-->B", 1)
            .unwrap_err()
            .contains("limit")
    );
    assert!(
        render_graphviz("digraph {a->b}", 1)
            .unwrap_err()
            .contains("limit")
    );
    assert!(
        render_mermaid("imaginaryDiagram\n A-->B", 65536)
            .unwrap_err()
            .contains("Unsupported")
    );
    assert!(render_graphviz("digraph { a -> }", 65536).is_err());
    let graph = format!(
        "digraph {{{}}}",
        (0..257).map(|n| format!("n{n};")).collect::<String>()
    );
    assert!(
        render_graphviz(&graph, 65536)
            .unwrap_err()
            .contains("node limit")
    );
}
#[test]
fn mermaid_normalizes_source_viewport_to_document_points() {
    let output = render_mermaid(
        "---\nconfig:\n  width: 400\n---\nflowchart LR\n A-->B",
        16 * 1024 * 1024,
    )
    .unwrap();
    assert_eq!(output.scene.width, 300.);
    assert!(output.svg.contains("width=\"400\""));
}

#[test]
fn public_svg_serializes_the_same_editable_scene() {
    for output in [
        render_mermaid("flowchart LR\n A[Start] --> B[Done]", 65536).unwrap(),
        render_graphviz("digraph {a [label=\"Start\"]; a->b}", 65536).unwrap(),
    ] {
        let canonical = document_ast_rust::cooperate::block_on(
            diagram_renderer_rust::svg::to_svg(&output.scene),
        ).unwrap();
        assert_eq!(output.svg, canonical);
    }
}

#[test]
fn graphviz_retains_endpoint_labels_and_label_font() {
    let output = render_graphviz(
        r#"digraph {a -> b [label="edge",headlabel="head",taillabel="tail",labelfontsize=18,labelfontcolor=red,labeldistance=2,labelangle=30]}"#,
        65536,
    ).unwrap();
    let (mut labels, mut paths) = (Vec::new(), 0);
    inspect(&output.scene.nodes, &mut labels, &mut paths);
    for expected in ["edge", "head", "tail"] {
        assert!(labels.iter().any(|label| label == expected));
        assert!(output.svg.contains(expected));
    }
    let edge = output.scene.nodes.iter().find(|node| node.id.as_deref() == Some("edge-0")).unwrap();
    let NodeKind::Group(children) = &edge.kind else { panic!("edge group") };
    for child in children {
        if let NodeKind::Text(run) = &child.kind {
            if matches!(run.text.as_str(), "head" | "tail") {
                assert_eq!(run.font_size, 18.);
                assert_eq!(run.color, [255, 0, 0, 255]);
            }
        }
    }
}

#[test]
fn endpoint_label_extents_expand_the_viewport() {
    fn check(nodes: &[Node], offset: [f64; 2], size: [f64; 2]) {
        for node in nodes {
            let offset = [offset[0] + node.transform[4], offset[1] + node.transform[5]];
            match &node.kind {
                NodeKind::Group(children) => check(children, offset, size),
                NodeKind::Text(run) if run.text.starts_with("Outside") => {
                    let [x, y, w, h] = node.bounds;
                    assert!(x + offset[0] >= 0. && y + offset[1] >= 0.);
                    assert!(x + offset[0] + w <= size[0] && y + offset[1] + h <= size[1]);
                }
                _ => {}
            }
        }
    }
    let output = render_graphviz(
        r#"digraph {a -> b [headlabel="Outside graph: a long endpoint label",taillabel="Outside tail",labelangle=90,labeldistance=30]}"#,
        65536,
    ).unwrap();
    check(&output.scene.nodes, [0., 0.], [output.scene.width, output.scene.height]);
}

#[test]
fn compacted_branches_keep_long_labels_clear_in_every_direction() {
    for direction in ["LR", "RL", "TD", "BT"] {
        let source = format!(r#"flowchart {direction}
A["Interactive server
Configured in deployment settings"] -->|"interactive prototype HTTP"| P["Request proxy service"]
B["Session transport caller
Activation unverified"] -->|"SESSION_TRANSPORT + usage authorization"| P
Q["Inference queue"] --> W["Optional durable worker
Not enabled by deployment defaults"]
W <-->|"claims / heartbeat / progress / results"| C["Task coordinator"]
W -->|"Private transport: service or direct-user"| P
P --> G["Validation / routes / spend gate / gateways"]
G -->|"provider network calls"| V["Providers / configured gateways"]
G <-->|"network"| D["Catalog / calibration / billing"]"#);
        render_mermaid(&source, 16 * 1024 * 1024).unwrap();
    }
}

#[test]
fn diagram_titles_add_text_without_an_opaque_backplate() {
    for body in ["flowchart LR\n A-->B", "timeline\n 2026 : Launch", "journey\n section Start\n Register: 5: Customer"] {
        let mut counts = Vec::new();
        for title in ["", "title: Release\n"] {
            let output = render_mermaid(&format!("---\n{title}config:\n  theme: dark\n---\n{body}"), 65536).unwrap();
            let (mut text, mut paths) = (Vec::new(), 0);
            inspect(&output.scene.nodes, &mut text, &mut paths);
            assert_eq!(text.iter().filter(|t| t.as_str() == "Release").count(), usize::from(!title.is_empty()));
            counts.push(paths);
        }
        assert_eq!(counts[0], counts[1], "Title added a painted backdrop: {body}");
    }
}

#[test]
fn sequence_branch_labels_are_painted_once() {
    let output = render_mermaid("sequenceDiagram\n alt Success\n A->>B: Save result\n else Retry needed\n B->>B: Retry\n end", 65536).unwrap();
    let (mut text, mut paths) = (Vec::new(), 0);
    inspect(&output.scene.nodes, &mut text, &mut paths);
    for label in ["ALT  [Success]", "[Retry needed]"] {
        assert_eq!(text.iter().filter(|t| t.as_str() == label).count(), 1, "{label}");
    }
}

#[test]
fn state_note_text_is_centered_inside_its_card() {
    use diagram_renderer_rust::{render_mermaid_with_config, theme::Config};
    for text in ["OK", "A longer note that wraps across several lines within its card", "First\\n\\nLast"] {
        for size in [13., 18.] {
            let value = mcp_protocol_rust::json::parse(format!(r#"{{"theme":{{"light":{{"secondaryFontSize":{size},"wrappingWidth":120}}}}}}"#).as_bytes(), Default::default()).unwrap();
            let config = Config::parse(&value, false).unwrap();
            let output = render_mermaid_with_config(&format!("stateDiagram-v2\n A --> B\n note right of B : {text}"), 16 * 1024 * 1024, &config).unwrap();
            let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else { panic!() };
            let note_index = nodes.iter().rposition(|n| matches!(&n.kind, NodeKind::Path { fill: Some([254, 252, 232, 255]), .. })).unwrap();
            let [x, y, w, h] = nodes[note_index].bounds;
            let lines = nodes[note_index+1..].iter().filter_map(|n| match &n.kind { NodeKind::Text(t) => Some(t), _ => None }).collect::<Vec<_>>();
            assert!(!lines.is_empty());
            for line in &lines {
                assert!((line.baseline[0] + line.width / 2. - (x + w / 2.)).abs() < 1e-9);
            }
            let first = lines[0];
            let last = lines.last().unwrap();
            let center = (first.baseline[1] - size * 0.8 + last.baseline[1] + size * 0.2) / 2.;
            assert!((center - (y + h / 2.)).abs() < 1e-9);
        }
    }
}

#[test]
fn apostrophes_in_unquoted_labels_are_text() {
    for source in [
        "flowchart TD\n A[Queue the agent's next step] --> B[Done]",
        "sequenceDiagram\n participant A\n Note over A: User's chat is stuck!\n A->>A: Don't retry",
    ] { render_mermaid(source, 16*1024*1024).unwrap(); }
}

#[test]
fn return_paths_keep_their_outer_rail_around_intervening_nodes() {
    render_mermaid(r#"flowchart LR
    UI["UI<br>(Chat, Auth, Billing)"] -- "Private API<br>Client calls" --> SVC["Agent Service<br>(Client + Worker APIs)"]
    SVC -- "RLS Scoped" --> DB[("RDS PostgreSQL<br>Sessions, Turns, Outbox")]
    SVC -- "SQS Queues" --> INF["Inference Workers<br>(LLM & Image Models)"]
    SVC -- "SQS Queues" --> TOOL["Tool Workers<br>(Web Search, APIs)"]
    INF -- "Worker API<br>Claim / Stream / Result" --> SVC
    TOOL -- "Worker API<br>Claim / Stream / Result" --> SVC
    INF --> MP["Model Proxy"]
    SVC -- "Auth & Capture" --> MB["Monetization Bridge"]"#, 16*1024*1024).unwrap();
}

#[test]
fn group_heading_stays_inside_frame_with_incoming_connectors() {
    let source = "flowchart TD\n subgraph G[Shared environment database server]\n A[Database A]\n B[Database B]\n end\n X[Environment A] --> A\n Y[Environment B] --> B";
    let output = render_mermaid(source, 1_000_000).unwrap();
    let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else { panic!() };
    let title = nodes.iter().find_map(|n| match &n.kind {
        NodeKind::Text(t) if t.text == "Shared environment database server" => Some(t),
        _ => None,
    }).unwrap();
    assert!(title.baseline[0] + title.width <= output.scene.width / 0.75 - 40.);
}
