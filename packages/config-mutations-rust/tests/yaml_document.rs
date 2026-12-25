use config_mutations_rust::yaml::document::{Kind, scan};
fn text(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}
#[test]
fn block_maps_keep_key_value_offsets_and_comments() {
    let source = text(
        "# store\nlists:\n  work:\n    # task\n    ship:\n      name: 'Ship it' # inline\n      state: draft\n",
    );
    let document = scan(&source).unwrap();
    let root = &document.nodes[document.root];
    assert_eq!(root.kind, Kind::Mapping);
    assert_eq!(root.children.len(), 2);
    let key = &document.nodes[root.children[0]];
    assert_eq!(key.text, text("lists"));
    assert_eq!(&source[key.start..key.start + 5], text("lists"));
    let list = &document.nodes[root.children[1]];
    assert_eq!(list.kind, Kind::Mapping);
    let work = &document.nodes[list.children[1]];
    let task = &document.nodes[work.children[1]];
    let name = &document.nodes[task.children[0]];
    let value = &document.nodes[task.children[1]];
    assert_eq!(name.text, text("name"));
    assert!(value.quoted);
    assert_eq!(value.text, text("Ship it"));
    assert_eq!(root.end, source.len());
}
#[test]
fn flow_sequences_aliases_and_utf16_offsets_remain_distinct() {
    let source = text(
        "lists: {work: {ship: &task {name: A, state: draft}}}\ncopy: *task\nvalues: [one, two]\n",
    );
    let document = scan(&source).unwrap();
    assert_eq!(
        document
            .nodes
            .iter()
            .find(|n| n.kind == Kind::Alias)
            .unwrap()
            .text,
        text("task")
    );
    assert!(document.nodes.iter().any(|n| n.kind == Kind::Sequence));
    assert!(document.nodes.iter().any(|n| n.flow));
    let surrogate = [text("name: \""), vec![0xd800], text("\"\n")].concat();
    let doc = scan(&surrogate).unwrap();
    assert_eq!(
        doc.nodes[doc.nodes[doc.root].children[1]].text,
        vec![0xd800]
    );
}
#[test]
fn invalid_input_and_multiple_documents_are_rejected() {
    assert!(scan(&text("lists: [unterminated")).is_err());
    assert!(scan(&text("a: 1\n---\nb: 2\n")).is_err());
}
#[test]
fn block_collection_end_at_eof_includes_the_final_line() {
    let source = text("lists:\n  work:\n    ship:\n      name: A");
    let document = scan(&source).unwrap();
    for node in &document.nodes {
        if node.kind == Kind::Mapping {
            assert_eq!(node.end, source.len());
        }
    }
}
#[test]
fn scalar_types_respect_quoting_tags_and_document_schema() {
    use config_mutations_rust::value::Value;
    let document = scan(&text("values: {1: A, \"2\": B, true: C}\n")).unwrap();
    let values = &document.nodes[document.nodes[document.root].children[1]];
    assert_eq!(
        document.nodes[values.children[0]].scalar,
        Some(Value::Number(1.0))
    );
    assert_eq!(document.nodes[values.children[2]].scalar, None);
    assert_eq!(
        document.nodes[values.children[4]].scalar,
        Some(Value::Bool(true))
    );
    let document = scan(&text("%YAML 1.1\n---\nyes: A\n!!str 1: B\n")).unwrap();
    let root = &document.nodes[document.root];
    assert_eq!(
        document.nodes[root.children[0]].scalar,
        Some(Value::Bool(true))
    );
    assert_eq!(document.nodes[root.children[2]].scalar, None);
}
#[test]
fn syntax_nesting_budget_rejects_before_unbounded_tree_growth() {
    let source = format!("{}x{}", "[".repeat(513), "]".repeat(513));
    assert!(
        scan(&text(&source))
            .unwrap_err()
            .reason
            .contains("syntax budget")
    );
}

#[test]
fn root_mapping_slots_ignore_quoted_and_nested_delimiters() {
    use config_mutations_rust::yaml::document::mapping_slot;
    let flow = text("{'a:b': {other: [x, y]}, next: ' } '}");
    let doc = scan(&flow).unwrap();
    let (colon, end) = mapping_slot(&flow, &doc, doc.root, &text("a:b"));
    assert_eq!(&flow[colon.unwrap()..end], text(": {other: [x, y]}"));
    assert_eq!(
        mapping_slot(&flow, &doc, doc.root, &text("missing")),
        (None, flow.len() - 1)
    );
    let block = text("key: |-\n  not: a key\nother: x\n...\n");
    let doc = scan(&block).unwrap();
    let (colon, end) = mapping_slot(&block, &doc, doc.root, &text("key"));
    assert_eq!(&block[colon.unwrap()..end], text(": |-\n  not: a key\n"));
    assert_eq!(
        &block[mapping_slot(&block, &doc, doc.root, &text("missing")).1..],
        text("...\n")
    );
}

#[test]
fn nested_mapping_slots_stop_before_the_sibling_host() {
    use config_mutations_rust::yaml::document::mapping_slot;
    let source = text("one:\n    user: {name: 'a,b', keep: x}\nother: untouched\n");
    let doc = scan(&source).unwrap();
    let host = doc.nodes[doc.root].children[1];
    let user = doc.nodes[host].children[1];
    let (colon, end) = mapping_slot(&source, &doc, user, &text("name"));
    assert_eq!(&source[colon.unwrap()..end], text(": 'a,b'"));
    let (_, end) = mapping_slot(&source, &doc, host, &text("editor"));
    assert_eq!(&source[end..], text("other: untouched\n"));
}

#[test]
fn unicode_breaks_are_opt_in_and_keep_error_positions() {
    use config_mutations_rust::yaml::document::scan_yq;
    for line_break in ['\u{85}', '\u{2028}', '\u{2029}'] {
        let source = text(&format!("|\n  one{line_break}  two\n"));
        let config = scan(&source).unwrap();
        assert_eq!(
            config.nodes[config.root].text,
            text(&format!("one{line_break}  two\n"))
        );
        let yq = scan_yq(&source).unwrap();
        let retained = if line_break == '\u{85}' {
            '\n'
        } else {
            line_break
        };
        assert_eq!(yq.nodes[yq.root].text, text(&format!("one{retained}two\n")));
        let error = scan_yq(&text(&format!("a: 1{line_break}b: *absent"))).unwrap_err();
        assert_eq!(error.line, 2);
        assert_eq!(error.column, 4);
    }
}

#[test]
fn block_scalar_spans_include_headers_and_comments() {
    for input in [
        "|- # header\n  hello\n",
        ">+ # header\n  hello\n\n  world\n\n",
        "a: !custom |- # header\n  hello\nb: next\n",
        "- &value >- # header\n  hello\n  world\n",
        "# before\n|- # header\n",
        "a: |2 # header\n    \nb: next\n",
        "|- # header\r\n\r\n  hello\r\n",
    ] {
        let source = text(input);
        let doc = scan(&source).unwrap();
        let node = doc.nodes.iter().find(|node| node.block.is_some()).unwrap();
        let header = source
            .iter()
            .position(|unit| matches!(unit, 124 | 62))
            .unwrap();
        assert_eq!(node.start, header, "{input:?}");
        assert!(String::from_utf16_lossy(&source[node.start..node.end]).contains("# header"));
    }
}

#[test]
fn root_flow_spans_stop_at_the_closing_delimiter() {
    use config_mutations_rust::yaml::document::{mapping_slot, scan_yq, scan_yq_first};
    for collection in ["{x: 1}", "[one, two]"] {
        let source = text(&format!("{collection} # tail\n"));
        for doc in [scan(&source).unwrap(), scan_yq(&source).unwrap()] {
            assert_eq!(doc.nodes[doc.root].end, collection.len());
            assert_eq!(doc.end, source.len());
            if collection.starts_with('{') {
                let (colon, end) = mapping_slot(&source, &doc, doc.root, &text("x"));
                assert_eq!(&source[colon.unwrap()..end], text(": 1"));
                assert_eq!(
                    mapping_slot(&source, &doc, doc.root, &text("new")),
                    (None, collection.len() - 1)
                );
            }
        }
        let end = source.len();
        let multiple = [source, text("---\n[broken")].concat();
        let doc = scan_yq_first(&multiple).unwrap();
        assert_eq!(doc.nodes[doc.root].end, collection.len());
        assert_eq!(doc.end, end);
    }
}

#[test]
fn yq_flow_root_span_excludes_trailing_document_comments() {
    use config_mutations_rust::yaml::document::{scan_yq, scan_yq_first};
    for body in ["{x: 1}", "[1, {x: 2}]"] {
        let source = text(&format!("# lead\n{body} # tail\n"));
        let doc = scan_yq(&source).unwrap();
        let root = &doc.nodes[doc.root];
        assert_eq!(&source[root.start..root.end], text(body));
        let first = scan_yq_first(&source).unwrap();
        assert_eq!(first.end, source.len());
        let config = scan(&source).unwrap();
        assert_eq!(config.end, source.len());
    }
}

#[test]
fn implicit_flow_mappings_keep_spans_and_entry_slots() {
    use config_mutations_rust::yaml::document::{mapping_slot, scan_yq, scan_yq_first};
    for (input, entries) in [
        ("[a: b]", vec![("a", "a: b", ": b")]),
        (
            "[a: b, c: d]",
            vec![("a", "a: b", ": b"), ("c", "c: d", ": d")],
        ),
        ("[: b]", vec![("", ": b", ": b")]),
        ("[: ]", vec![("", ": ", ": ")]),
        ("[a:]", vec![("a", "a:", ":")]),
        ("[😀: b]", vec![("😀", "😀: b", ": b")]),
        ("[a: b,]", vec![("a", "a: b", ": b")]),
        (
            "[\n  a: b,\n  c: d\n]",
            vec![("a", "a: b", ": b"), ("c", "c: d\n", ": d\n")],
        ),
        ("[? a: b]", vec![("a", "? a: b", ": b")]),
        ("[{a: b}]", vec![("a", "{a: b}", ": b")]),
        (
            "[{a: b}, {c: d}]",
            vec![("a", "{a: b}", ": b"), ("c", "{c: d}", ": d")],
        ),
    ] {
        let source = text(input);
        for doc in [
            scan(&source).unwrap(),
            scan_yq(&source).unwrap(),
            scan_yq_first(&source).unwrap(),
        ] {
            for node in &doc.nodes {
                assert!(
                    node.start <= node.end && node.end <= source.len(),
                    "{input:?}: {node:?}"
                );
            }
            let root = &doc.nodes[doc.root];
            assert_eq!(root.children.len(), entries.len(), "{input:?}");
            for (&id, (name, span, slot)) in root.children.iter().zip(&entries) {
                let mapping = &doc.nodes[id];
                assert_eq!(mapping.kind, Kind::Mapping);
                assert!(mapping.flow, "{input:?}: {mapping:?}");
                assert_eq!(&source[mapping.start..mapping.end], text(span), "{input:?}");
                let key = &doc.nodes[mapping.children[0]];
                assert_eq!(
                    &source[key.start..key.start + text(name).len()],
                    text(name),
                    "{input:?}"
                );
                let (colon, end) = mapping_slot(&source, &doc, id, &text(name));
                assert_eq!(&source[colon.unwrap()..end], text(slot), "{input:?}");
                assert_eq!(
                    mapping_slot(&source, &doc, id, &text("missing")),
                    (None, end),
                    "{input:?}"
                );
            }
        }
    }
}

#[test]
fn implicit_flow_mappings_retain_nested_key_spans() {
    use config_mutations_rust::yaml::document::{scan_yq, scan_yq_first};
    for (input, key_span, mapping_span) in [
        ("[[a, b]: c]", "[a, b]", "[a, b]: c"),
        ("[[[a], b]: c, d: e]", "[[a], b]", "[[a], b]: c"),
        ("[{a: b}: c]", "{a: b}", "{a: b}: c"),
        ("[? [a, b]: c]", "[a, b]", "? [a, b]: c"),
        ("[{[a, b]: c}]", "[a, b]", "{[a, b]: c}"),
    ] {
        let source = text(input);
        for doc in [
            scan(&source).unwrap(),
            scan_yq(&source).unwrap(),
            scan_yq_first(&source).unwrap(),
        ] {
            for node in &doc.nodes {
                assert!(
                    node.start <= node.end && node.end <= source.len(),
                    "{input:?}: {node:?}"
                );
            }
            let mapping = &doc.nodes[doc.nodes[doc.root].children[0]];
            assert!(mapping.flow, "{input:?}: {mapping:?}");
            assert_eq!(
                &source[mapping.start..mapping.end],
                text(mapping_span),
                "{input:?}"
            );
            let key = &doc.nodes[mapping.children[0]];
            assert_eq!(&source[key.start..key.end], text(key_span), "{input:?}");
        }
    }
}
