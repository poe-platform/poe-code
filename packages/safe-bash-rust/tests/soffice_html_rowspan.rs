use office_package_rust::xml::{Element, Node, parse};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn elements<'a>(nodes: &'a [Node], tag: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for node in nodes {
        if let Node::Element(el) = node {
            if el.tag == tag {
                found.push(el);
            }
            found.extend(elements(&el.children, tag));
        }
    }
    found
}

#[test]
fn html_rowspan_survives_native_docx_conversion() {
    for (html, expected) in [
        (
            r#"<tr><td rowspan="2">Tall</td><td>Top</td></tr><tr><td>Bottom</td></tr>"#,
            vec![
                vec!["Tall:1:restart", "Top:1:"],
                vec![":1:continue", "Bottom:1:"],
            ],
        ),
        (
            r#"<tr><td>Left</td><th rowspan="3" colspan="2">Wide</th></tr><tr><td>Middle</td></tr><tr></tr><tr><td>After</td></tr>"#,
            vec![
                vec!["Left:1:", "Wide:2:restart"],
                vec!["Middle:1:", ":2:continue"],
                vec![":1:", ":2:continue"],
                vec!["After:1:"],
            ],
        ),
        (
            r#"<tr><td rowspan="2">A</td><td rowspan="3">B</td><td>C</td></tr><tr><td>D</td></tr><tr><td>E</td><td>F</td></tr>"#,
            vec![
                vec!["A:1:restart", "B:1:restart", "C:1:"],
                vec![":1:continue", ":1:continue", "D:1:"],
                vec!["E:1:", ":1:continue", "F:1:"],
            ],
        ),
        (
            r#"<tbody><tr><td rowspan="0">A</td><td>B</td></tr><tr><td>C</td></tr></tbody><tbody><tr><td>D</td></tr></tbody>"#,
            vec![
                vec!["A:1:restart", "B:1:"],
                vec![":1:continue", "C:1:"],
                vec!["D:1:"],
            ],
        ),
        (
            r#"<thead><tr><th rowspan="999999999999999999999">A</th><th>B</th></tr><tr><th>C</th></tr></thead><tbody><tr><td>D</td></tr></tbody>"#,
            vec![
                vec!["A:1:restart", "B:1:"],
                vec![":1:continue", "C:1:"],
                vec!["D:1:"],
            ],
        ),
        (
            r#"<tr><td rowspan="-2">A</td><td rowspan="invalid">B</td><td rowspan="1">C</td></tr><tr><td>D</td></tr>"#,
            vec![vec!["A:1:", "B:1:", "C:1:"], vec!["D:1:"]],
        ),
    ] {
        let input = format!(
            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><table border=\"1\">{html}</table><table><tr><td>Plain</td></tr></table></body></html>"
        );
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.html",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec("soffice --convert-to 'docx:Office Open XML Text' --outdir /output /input.html")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let bytes = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/output/input.docx",
            &Default::default(),
        ))
        .unwrap();
        let parts = parse_zip_archive(&bytes).unwrap();
        let xml = String::from_utf8(
            parts
                .into_iter()
                .find(|part| part.name == "word/document.xml")
                .unwrap()
                .content,
        )
        .unwrap();
        let doc = parse(&xml, None, None).unwrap();
        let tables = elements(&doc.nodes, "w:tbl");
        assert_eq!(tables.len(), 2);
        let projection: Vec<Vec<String>> = elements(&tables[0].children, "w:tr")
            .iter()
            .map(|row| {
                elements(&row.children, "w:tc")
                    .into_iter()
                    .map(|cell| {
                        assert_eq!(elements(&cell.children, "w:tcPr").len(), 1);
                        assert_eq!(elements(&cell.children, "w:tcBorders").len(), 1);
                        let value = |tag, default| {
                            elements(&cell.children, tag)
                                .first()
                                .and_then(|el| el.attrs.iter().find(|(key, _)| key == "w:val"))
                                .map_or(default, |(_, value)| value.as_str())
                        };
                        let text: String = elements(&cell.children, "w:t")
                            .iter()
                            .flat_map(|el| el.children.iter())
                            .filter_map(|node| match node {
                                Node::Text(text, _) => Some(text.as_str()),
                                _ => None,
                            })
                            .collect();
                        format!(
                            "{text}:{}:{}",
                            value("w:gridSpan", "1"),
                            value("w:vMerge", "")
                        )
                    })
                    .collect()
            })
            .collect();
        assert_eq!(projection, expected, "{html}");
        assert!(elements(&tables[1].children, "w:vMerge").is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.html",
                &Default::default()
            ))
            .unwrap(),
            input.as_bytes()
        );
    }
}
