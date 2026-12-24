use diagram_renderer_rust::render_mermaid;
use document_ast_rust::vector::NodeKind;
use mcp_protocol_rust::json::{self, Value};

#[test]
fn kanban_matches_recorded_mermaid_13_labels_and_card_geometry() {
    let fixture = json::parse(
        include_bytes!("../../safe-bash-command-mmdc/testdata/kanban-mermaid-13.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!("cases")
    };
    for case in cases {
        let Value::String(source) = case.get("source").unwrap() else {
            panic!("source")
        };
        let result = render_mermaid(&String::from_utf16(source).unwrap(), 1_000_000);
        if case.get("accepted") == Some(&Value::Bool(false)) {
            assert!(result.unwrap_err().contains("E_SYNTAX"));
            continue;
        }
        let output = result.unwrap();
        let NodeKind::Group(nodes) = &output.scene.nodes[0].kind else {
            panic!("scene")
        };
        let mut actual: Vec<_> = nodes
            .iter()
            .filter_map(|n| match &n.kind {
                NodeKind::Text(t) => Some(t.text.clone()),
                _ => None,
            })
            .collect();
        let Value::Array(texts) = case.get("texts").unwrap() else {
            panic!("texts")
        };
        let mut expected: Vec<_> = texts
            .iter()
            .map(|s| {
                let Value::String(s) = s else { panic!("text") };
                String::from_utf16(s).unwrap()
            })
            .collect();
        actual.sort();
        expected.sort();
        assert_eq!(actual, expected);
        let paths: Vec<_> = nodes
            .iter()
            .filter(|n| matches!(n.kind, NodeKind::Path { .. }))
            .collect();
        let Value::Array(columns) = case.get("columns").unwrap() else {
            panic!("columns")
        };
        let Value::Array(cards) = case.get("cards").unwrap() else {
            panic!("cards")
        };
        assert_eq!(paths.len(), 1 + columns.len() + cards.len());
        let actual_columns: Vec<_> = paths
            .iter()
            .skip(1)
            .filter(|n| n.bounds[2] > 240.)
            .collect();
        let actual_cards: Vec<_> = paths
            .iter()
            .skip(1)
            .filter(|n| n.bounds[2] < 240.)
            .collect();
        assert_eq!(actual_columns.len(), columns.len());
        assert_eq!(actual_cards.len(), cards.len());
        for (index, (card, reference)) in actual_cards.iter().zip(cards).enumerate() {
            let Value::Array(bounds) = reference.get("bounds").unwrap() else {
                panic!("bounds")
            };
            let Value::Number(reference_x) = bounds[0] else {
                panic!("x")
            };
            let column_index = columns
                .iter()
                .position(|column| {
                    let Value::Array(bounds) = column.get("bounds").unwrap() else {
                        panic!("bounds")
                    };
                    let (Value::Number(x), Value::Number(w)) = (&bounds[0], &bounds[2]) else {
                        panic!("dimensions")
                    };
                    reference_x > *x && reference_x < x + w
                })
                .unwrap();
            let [x, y, w, h] = card.bounds;
            let [cx, cy, cw, ch] = actual_columns[column_index].bounds;
            assert!(x > cx && y > cy && x + w < cx + cw && y + h < cy + ch);
            if let Some(previous) = index.checked_sub(1).map(|i| actual_cards[i]) {
                let [px, py, _, ph] = previous.bounds;
                if (px - x).abs() < 1. {
                    assert!(py + ph < y);
                }
            }
        }
        for pair in actual_columns.windows(2) {
            assert!(pair[0].bounds[0] + pair[0].bounds[2] < pair[1].bounds[0]);
        }
    }
}

#[test]
fn kanban_limits_and_invalid_syntax_are_rejected() {
    for source in [
        "kanban\n todo[Todo",
        "kanban\n todo\n  x[one]\n  x[two]",
        "kanban\n todo\n  task@{priority: [High]}",
    ] {
        assert!(render_mermaid(source, 65536).is_err(), "{source}");
    }
    assert!(
        render_mermaid("kanban\n todo[Todo]\n  task[Task]", 100)
            .unwrap_err()
            .contains("limit")
    );
    let source = format!(
        "kanban\n todo\n{}",
        (0..65).map(|i| format!("  task{i}\n")).collect::<String>()
    );
    assert!(
        render_mermaid(&source, 65536)
            .unwrap_err()
            .contains("limit")
    );
}
