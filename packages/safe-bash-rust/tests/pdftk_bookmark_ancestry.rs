use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(name: &str) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /Outlines 6 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>".to_owned(),
    ];
    for page in 1..=3 {
        let width = if name == "A" { 100 } else { 200 } + page;
        objects.push(format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} 300] >>"
        ));
    }
    objects.extend([
        "<< /First 7 0 R /Last 7 0 R /Count 4 >>".into(),
        format!("<< /Title ({name} root) /Parent 6 0 R /First 8 0 R /Last 10 0 R /Count 3 /Dest [3 0 R /Fit] >>"),
        format!("<< /Title ({name} child) /Parent 7 0 R /First 9 0 R /Last 9 0 R /Count 1 /Next 10 0 R /Dest [4 0 R /Fit] >>"),
        format!("<< /Title ({name} grandchild) /Parent 8 0 R /Dest [5 0 R /Fit] >>"),
        format!("<< /Title ({name} sibling) /Parent 7 0 R /Prev 8 0 R /Dest [4 0 R /Fit] >>"),
    ]);
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn text(value: &Value) -> String {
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
fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    objects
        .get(&format!("obj:{}", text(value)))
        .unwrap()
        .get("value")
        .unwrap()
}
fn run(shell: &mut Shell, command: &str) -> String {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
    assert!(!result.used_typescript_bridge);
    result.stdout
}
fn visit<'a>(
    objects: &'a Value,
    pages: &[Value],
    mut next: Option<&'a Value>,
    parent: &Value,
    parent_index: isize,
    records: &mut Vec<Value>,
    seen: &mut Vec<String>,
) {
    while let Some(reference) = next {
        let identity = text(reference);
        assert!(!seen.contains(&identity));
        seen.push(identity);
        let node = resolve(objects, reference);
        assert_eq!(node.get("/Parent").unwrap(), parent);
        let destination = array(node.get("/Dest").unwrap());
        let page = pages
            .iter()
            .position(|page| page.get("object").unwrap() == &destination[0])
            .unwrap()
            + 1;
        let index = records.len();
        records.push(Value::Array(vec![
            Value::String(
                text(node.get("/Title").unwrap())
                    .strip_prefix("u:")
                    .unwrap()
                    .encode_utf16()
                    .collect(),
            ),
            Value::Number(parent_index as f64),
            Value::Number(page as f64),
        ]));
        visit(
            objects,
            pages,
            node.get("/First"),
            reference,
            index as isize,
            records,
            seen,
        );
        next = node.get("/Next");
    }
}

#[test]
fn selections_preserve_bookmark_ancestry_and_occurrences() {
    let cases = json::parse(
        include_bytes!("../../safe-bash-command-pdftk/src/fixtures/bookmark-selections.json"),
        Default::default(),
    )
    .unwrap();
    for case in array(&cases) {
        let (mut shell, fs) = Shell::with_memory_fs();
        for name in ["A", "B"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{name}.pdf").as_bytes(),
                &input(name),
                &Default::default(),
            ))
            .unwrap();
        }
        let selection = text(case.get("selection").unwrap());
        run(
            &mut shell,
            &format!("pdftk A=/A.pdf B=/B.pdf {selection} output /out.pdf"),
        );
        let report = run(
            &mut shell,
            "qpdf /out.pdf --json --json-key=pages --json-key=qpdf",
        );
        let report = json::parse(report.as_bytes(), Default::default()).unwrap();
        let objects = &array(report.get("qpdf").unwrap())[1];
        let pages = array(report.get("pages").unwrap());
        let expected_pages = array(case.get("pages").unwrap());
        assert_eq!(pages.len(), expected_pages.len());
        for (page, expected) in pages.iter().zip(expected_pages) {
            let expected = text(expected);
            let width = if expected.starts_with('A') { 100 } else { 200 }
                + expected[1..].parse::<usize>().unwrap();
            let page = resolve(objects, page.get("object").unwrap());
            assert_eq!(
                array(page.get("/MediaBox").unwrap())[2],
                Value::Number(width as f64)
            );
        }
        let catalog = resolve(
            objects,
            objects
                .get("trailer")
                .unwrap()
                .get("value")
                .unwrap()
                .get("/Root")
                .unwrap(),
        );
        let root = catalog.get("/Outlines").unwrap();
        let mut records = vec![];
        visit(
            objects,
            pages,
            resolve(objects, root).get("/First"),
            root,
            -1,
            &mut records,
            &mut vec![],
        );
        assert_eq!(
            &Value::Array(records),
            case.get("bookmarks").unwrap(),
            "{selection}"
        );
        for name in ["A", "B"] {
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    format!("/{name}.pdf").as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                input(name)
            );
        }
    }
}
