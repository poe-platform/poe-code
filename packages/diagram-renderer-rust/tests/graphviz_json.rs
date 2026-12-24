use diagram_renderer_rust::graphviz::{Options, render_legacy};
use mcp_protocol_rust::json::{self, Value};

fn string(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}
fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("expected array: {value:?}")
    };
    value
}
fn drawing(value: &Value) {
    for op in array(value) {
        let code = string(op.get("op").unwrap());
        let coordinates = match code.as_str() {
            "c" | "C" => {
                assert_eq!(string(op.get("grad").unwrap()), "none");
                assert!(!string(op.get("color").unwrap()).is_empty());
                continue;
            }
            "S" => {
                assert!(!string(op.get("style").unwrap()).is_empty());
                continue;
            }
            "F" => {
                assert!(matches!(op.get("size"), Some(Value::Number(n)) if *n > 0.));
                assert!(!string(op.get("face").unwrap()).is_empty());
                continue;
            }
            "t" => {
                assert!(matches!(op.get("fontchar"), Some(Value::Number(_))));
                continue;
            }
            "T" => {
                assert!(["l", "c", "r"].contains(&string(op.get("align").unwrap()).as_str()));
                assert!(matches!(op.get("width"), Some(Value::Number(n)) if *n >= 0.));
                string(op.get("text").unwrap());
                assert_eq!(array(op.get("pt").unwrap()).len(), 2);
                array(op.get("pt").unwrap()).to_vec()
            }
            "e" | "E" => {
                assert_eq!(array(op.get("rect").unwrap()).len(), 4);
                array(op.get("rect").unwrap()).to_vec()
            }
            "p" | "P" | "L" | "b" | "B" => {
                let points = array(op.get("points").unwrap());
                assert!(points.len() >= 2);
                if code == "b" || code == "B" {
                    assert_eq!(points.len() % 3, 1);
                }
                points
                    .iter()
                    .flat_map(|p| {
                        assert_eq!(array(p).len(), 2);
                        array(p).to_vec()
                    })
                    .collect()
            }
            _ => panic!("unknown drawing operation {code}"),
        };
        assert!(
            coordinates
                .iter()
                .all(|n| matches!(n, Value::Number(n) if n.is_finite()))
        );
    }
}
fn contract(actual: &Value, expected: &Value) {
    for key in [
        "name",
        "directed",
        "strict",
        "xdotversion",
        "_subgraph_cnt",
        "_gvid",
        "tail",
        "head",
        "nodes",
        "edges",
        "subgraphs",
        "label",
        "tailport",
        "headport",
    ] {
        // Graph-level edges are compared recursively below; subgraph edge IDs are scalars.
        if key == "edges" && expected.get("directed").is_some() {
            continue;
        }
        if let Some(value) = expected.get(key) {
            assert_eq!(actual.get(key), Some(value), "field {key}");
        }
    }
    for key in ["bb", "pos", "width", "height", "lp"] {
        if expected.get(key).is_some() {
            let value = string(actual.get(key).unwrap_or_else(|| panic!("missing {key}")));
            assert!(!value.is_empty());
            assert!(
                value
                    .split([' ', ',', ';'])
                    .filter(|v| !["e", "s"].contains(v))
                    .all(|n| n.parse::<f64>().is_ok_and(f64::is_finite)),
                "{key}: {value}"
            );
        }
    }
    for key in ["_draw_", "_ldraw_", "_hdraw_", "_tdraw_"] {
        if let Some(reference) = expected.get(key) {
            let operations = actual.get(key).unwrap_or_else(|| panic!("missing {key}"));
            drawing(operations);
            let texts = |ops: &Value| {
                array(ops)
                    .iter()
                    .filter_map(|op| op.get("text"))
                    .cloned()
                    .collect::<Vec<_>>()
            };
            assert_eq!(texts(operations), texts(reference), "{key} labels");
        } else if key == "_hdraw_"
            || key == "_tdraw_"
            || expected.get("style").is_some_and(|v| string(v) == "invis")
        {
            assert!(actual.get(key).is_none(), "unexpected {key}");
        }
    }
}

#[test]
fn graphviz_json_matches_recorded_upstream_schema() {
    let fixtures = json::parse(
        include_bytes!("fixtures/graphviz-json-16.1.3.json"),
        Default::default(),
    )
    .unwrap();
    for case in array(fixtures.get("cases").unwrap()) {
        let source = string(case.get("source").unwrap());
        let engine = string(case.get("engine").unwrap());
        eprintln!("{} {engine}", string(case.get("name").unwrap()));
        let rendered = render_legacy(&source, "json", &engine, &Options::default());
        if string(case.get("status").unwrap()) == "failure" {
            assert!(rendered.is_err());
            continue;
        }
        let (bytes, _, _) = rendered.unwrap();
        let actual = json::parse(&bytes, Default::default()).unwrap();
        let expected = case.get("output").unwrap();
        contract(&actual, expected);
        for private in ["nodes", "attributes", "clusters", "width", "height"] {
            assert!(actual.get(private).is_none(), "private field {private}");
        }
        for key in ["objects", "edges"] {
            if let Some(expected) = expected.get(key) {
                let objects = array(actual.get(key).unwrap());
                assert_eq!(objects.len(), array(expected).len());
                for (actual, expected) in objects.iter().zip(array(expected)) {
                    contract(actual, expected);
                }
            } else {
                assert!(actual.get(key).is_none());
            }
        }
        if let Some(edges) = actual.get("edges") {
            let objects = array(actual.get("objects").unwrap());
            for edge in array(edges) {
                for key in ["tail", "head"] {
                    let Value::Number(id) = edge.get(key).unwrap() else {
                        panic!("noninteger reference")
                    };
                    assert_eq!(id.fract(), 0.);
                    assert_eq!(
                        objects[*id as usize].get("_gvid"),
                        Some(&Value::Number(*id))
                    );
                }
            }
        }
    }
}

#[test]
fn graphviz_json_keeps_positions_and_drawing_in_the_same_coordinate_system() {
    for engine in ["dot", "neato"] {
        for source in [
            "digraph G { splines=line; a -> b [dir=both]; b -> b; }",
            "digraph G { splines=ortho; a -> b; }",
            "digraph G { subgraph S { a; b; } subgraph S {} -> c; }",
        ] {
            let (bytes, _, _) = render_legacy(source, "json", engine, &Options::default()).unwrap();
            let graph = json::parse(&bytes, Default::default()).unwrap();
            if let Some(edges) = graph.get("edges") {
                for edge in array(edges) {
                    let positions = string(edge.get("pos").unwrap());
                    let positions: Vec<_> = positions
                        .split(' ')
                        .filter(|p| !p.starts_with("e,") && !p.starts_with("s,"))
                        .map(|p| {
                            Value::Array(
                                p.split(',')
                                    .map(|n| Value::Number(n.parse().unwrap()))
                                    .collect(),
                            )
                        })
                        .collect();
                    let curve = array(edge.get("_draw_").unwrap())
                        .iter()
                        .find(|op| string(op.get("op").unwrap()) == "b")
                        .unwrap();
                    assert_eq!(array(curve.get("points").unwrap()), positions);
                    drawing(edge.get("_draw_").unwrap());
                }
            }
        }
    }
}
