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
fn html_colspan_survives_native_docx_conversion() {
    for (tag, value, span) in [
        ("td", "2", 2),
        ("th", "3", 3),
        ("td", "", 1),
        ("td", "1", 1),
        ("td", "0", 1),
        ("td", "-2", 1),
        ("td", "invalid", 1),
        ("td", " +2tail", 2),
        ("td", "1001", 1000),
        ("td", &"9".repeat(400), 1000),
    ] {
        let input = format!(
            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><table border=\"1\"><tr><{tag} colspan=\"{value}\">Wide</{tag}></tr><tr><td>Left</td><td>Right</td></tr></table><table><tr><td>Plain</td></tr></table></body></html>"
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
        let rows = elements(&tables[0].children, "w:tr");
        let projection: Vec<Vec<(String, u32)>> = rows
            .iter()
            .map(|row| {
                elements(&row.children, "w:tc")
                    .into_iter()
                    .map(|cell| {
                        assert_eq!(elements(&cell.children, "w:tcPr").len(), 1);
                        assert_eq!(elements(&cell.children, "w:tcBorders").len(), 1);
                        let spans = elements(&cell.children, "w:gridSpan");
                        assert!(spans.len() <= 1);
                        let span = spans
                            .first()
                            .map(|el| {
                                el.attrs
                                    .iter()
                                    .find(|(key, _)| key == "w:val")
                                    .unwrap()
                                    .1
                                    .parse()
                                    .unwrap()
                            })
                            .unwrap_or(1);
                        let text = elements(&cell.children, "w:t")
                            .iter()
                            .flat_map(|el| el.children.iter())
                            .filter_map(|node| match node {
                                Node::Text(text, _) => Some(text.as_str()),
                                _ => None,
                            })
                            .collect();
                        (text, span)
                    })
                    .collect()
            })
            .collect();
        assert_eq!(
            projection,
            vec![
                vec![("Wide".into(), span)],
                vec![("Left".into(), 1), ("Right".into(), 1)]
            ],
            "{value}"
        );
        assert!(elements(&tables[1].children, "w:gridSpan").is_empty());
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
