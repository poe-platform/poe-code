use office_package_rust::xml::{self, Element, Node};
use safe_bash_rust::commands::codecs::parse_zip_archive;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn elements<'a>(nodes: &'a [Node], tag: &str) -> Vec<&'a Element> {
    let mut found = Vec::new();
    for node in nodes {
        if let Node::Element(element) = node {
            if element.tag == tag {
                found.push(element);
            }
            found.extend(elements(&element.children, tag));
        }
    }
    found
}

fn attr<'a>(element: &'a Element, name: &str) -> Option<&'a str> {
    element
        .attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

fn text(nodes: &[Node]) -> String {
    let mut result = String::new();
    for node in nodes {
        match node {
            Node::Text(value, _) => result.push_str(value),
            Node::Element(element) => match element.tag.as_str() {
                "text:s" => result
                    .push_str(&" ".repeat(attr(element, "text:c").unwrap_or("1").parse().unwrap())),
                "text:line-break" => result.push('\n'),
                "text:tab" => result.push('\t'),
                _ => result.push_str(&text(&element.children)),
            },
            _ => {}
        }
    }
    result
}

#[test]
fn xlsx_legacy_comments_keep_their_cells_text_and_authors_in_ods() {
    // Independently authored with XlsxWriter 3.2.0. The first case records the
    // original LibreOffice 27.2.0.0.alpha0 result (7528c0d406012e10c6ce34c3f24bf277302ec695):
    // A1=Value, office:annotation with dc:creator=Audit and text:p=Audit note.
    // The remaining cells cover typed values, sparse blanks and another sheet.
    let input = include_bytes!("../fixtures/ssconvert-comments.xlsx");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/comments.xlsx",
        input,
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
    for (source, destination) in [
        ("comments.xlsx", "comments.ods"),
        ("comments.ods", "again.ods"),
    ] {
        let result = shell
            .exec(&format!("ssconvert /{source} /{destination}"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let output = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            format!("/{destination}").as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let parts = parse_zip_archive(&output).unwrap();
        let content = parts
            .iter()
            .find(|part| part.name == "content.xml")
            .unwrap();
        let doc = xml::parse(std::str::from_utf8(&content.content).unwrap(), None, None).unwrap();
        let mut actual = Vec::new();
        for sheet in elements(&doc.nodes, "table:table") {
            let name = attr(sheet, "table:name").unwrap();
            let mut row_index = 0;
            for row in elements(&sheet.children, "table:table-row") {
                let mut column = 0;
                for cell in elements(&row.children, "table:table-cell") {
                    for note in elements(&cell.children, "office:annotation") {
                        assert_eq!(attr(row, "table:number-rows-repeated"), None);
                        assert_eq!(attr(cell, "table:number-columns-repeated"), None);
                        if name == "Review" && row_index == 8 && column == 5 {
                            assert_eq!(
                                attr(cell, "office:value-type"),
                                None,
                                "comment-only cells stay blank"
                            );
                        }
                        let author = elements(&note.children, "dc:creator");
                        let paragraphs = elements(&note.children, "text:p");
                        actual.push((
                            name.to_owned(),
                            row_index,
                            column,
                            text(&author[0].children),
                            paragraphs
                                .iter()
                                .map(|p| text(&p.children))
                                .collect::<Vec<_>>()
                                .join("\n"),
                        ));
                    }
                    column += attr(cell, "table:number-columns-repeated")
                        .unwrap_or("1")
                        .parse::<usize>()
                        .unwrap();
                }
                row_index += attr(row, "table:number-rows-repeated")
                    .unwrap_or("1")
                    .parse::<usize>()
                    .unwrap();
            }
        }
        let expected = [
            ("Review", 0, 0, "Audit", "Audit note"),
            ("Review", 1, 1, "Reviewer", "Numeric note"),
            ("Review", 2, 2, "Reviewer", "Boolean note"),
            ("Review", 3, 3, "Reviewer", "Formula note"),
            ("Review", 8, 5, "A & B", "Blank & <note>\nsecond line"),
            ("Other", 0, 0, "Owner", "Other note"),
        ]
        .map(|(sheet, row, col, author, content)| {
            (
                sheet.to_owned(),
                row,
                col,
                author.to_owned(),
                content.to_owned(),
            )
        });
        assert_eq!(actual, expected, "{source} -> {destination}");
    }
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 1024,
        ..Default::default()
    });
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/limited.ods",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    let result = shell.exec("ssconvert /comments.xlsx /limited.ods").unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/limited.ods",
            &Default::default()
        ))
        .unwrap(),
        b"KEEP"
    );
}
