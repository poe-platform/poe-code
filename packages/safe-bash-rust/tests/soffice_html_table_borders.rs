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
fn authored_html_table_borders_survive_native_docx_conversion() {
    for (attributes, size) in [
        ("border=\"1\"", 6),
        ("border=\"3\"", 18),
        ("border=\"100\"", 96),
        ("border", 6),
        ("", 0),
        ("border=\"0\"", 0),
        ("border=\"-1\"", 0),
    ] {
        let input = format!(
            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body><table {attributes}><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table><table><tr><td>Plain</td></tr></table></body></html>"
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
        let text: Vec<Vec<String>> = rows
            .iter()
            .map(|row| {
                elements(&row.children, "w:t")
                    .iter()
                    .map(|text| {
                        text.children
                            .iter()
                            .filter_map(|node| match node {
                                Node::Text(text, _) => Some(text.as_str()),
                                _ => None,
                            })
                            .collect()
                    })
                    .collect()
            })
            .collect();
        assert_eq!(text, [["A", "B"], ["C", "D"]]);
        for cell in elements(&tables[0].children, "w:tc") {
            let borders = elements(&cell.children, "w:tcBorders");
            assert_eq!(borders.len(), usize::from(size > 0), "{attributes}: {xml}");
            for borders in borders {
                for side in ["w:top", "w:left", "w:bottom", "w:right"] {
                    let sides = elements(&borders.children, side);
                    assert_eq!(sides.len(), 1);
                    let attr = |name| {
                        sides[0]
                            .attrs
                            .iter()
                            .find(|(key, _)| key == name)
                            .map(|(_, value)| value.as_str())
                    };
                    assert_eq!(attr("w:sz"), Some(size.to_string().as_str()));
                    assert!(matches!(attr("w:val"), Some("single" | "double")));
                }
            }
        }
        assert!(elements(&tables[1].children, "w:tcBorders").is_empty());
        assert!(elements(&tables[1].children, "w:tblBorders").is_empty());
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
