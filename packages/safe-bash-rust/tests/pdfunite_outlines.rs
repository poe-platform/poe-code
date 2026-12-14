use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{collections::BTreeSet, fmt::Write, sync::Arc};

fn input(label: &str) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /Outlines 7 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R 6 0 R] /Count 4 >>".into(),
    ];
    for _ in 0..4 {
        objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>".into());
    }
    objects.push("<< /Type /Outlines /First 8 0 R /Last 12 0 R /Count 5 >>".into());
    for (title, page, links) in [
        (
            "root",
            5,
            "/Parent 7 0 R /First 9 0 R /Last 11 0 R /Count 3 /Next 12 0 R",
        ),
        (
            "child Δ",
            6,
            "/Parent 8 0 R /First 10 0 R /Last 10 0 R /Count 1 /Next 11 0 R",
        ),
        ("grandchild 日本語", 3, "/Parent 9 0 R"),
        ("second child", 4, "/Parent 8 0 R /Prev 9 0 R"),
        ("second root", 3, "/Parent 7 0 R /Prev 8 0 R"),
    ] {
        let title: String = format!("{label} {title}")
            .encode_utf16()
            .map(|c| format!("{c:04X}"))
            .collect();
        objects.push(format!(
            "<< /Title <FEFF{title}> /Dest [{page} 0 R /Fit] {links} >>"
        ));
    }
    let mut pdf = "%PDF-1.7\n".to_owned();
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
    writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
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
fn resolve<'a>(objects: &'a Value, reference: &Value) -> &'a Value {
    objects
        .get(&format!("obj:{}", text(reference)))
        .unwrap()
        .get("value")
        .unwrap()
}
fn walk(
    objects: &Value,
    parent: &Value,
    pages: &[Value],
    level: usize,
    seen: &mut BTreeSet<String>,
    rows: &mut Vec<(String, usize, usize)>,
) -> usize {
    let owner = resolve(objects, parent);
    let mut current = owner.get("/First");
    let mut previous = None;
    let mut count = 0;
    while let Some(reference) = current {
        assert!(seen.insert(text(reference)), "cycle or duplicate bookmark");
        let item = resolve(objects, reference);
        assert_eq!(item.get("/Parent"), Some(parent));
        assert_eq!(item.get("/Prev"), previous);
        let dest = array(item.get("/Dest").unwrap());
        assert_eq!(text(&dest[1]), "/Fit");
        let page = pages
            .iter()
            .position(|page| page.get("object") == Some(&dest[0]))
            .unwrap()
            + 1;
        rows.push((
            text(item.get("/Title").unwrap())
                .strip_prefix("u:")
                .unwrap()
                .into(),
            level,
            page,
        ));
        count += 1 + walk(objects, reference, pages, level + 1, seen, rows);
        previous = Some(reference);
        current = item.get("/Next");
    }
    assert_eq!(owner.get("/Last"), previous);
    assert_eq!(
        owner.get("/Count"),
        if count == 0 {
            None
        } else {
            Some(Value::Number(count as f64))
        }
        .as_ref()
    );
    count
}
#[test]
fn preserves_outline_trees_for_single_distinct_and_repeated_inputs() {
    for labels in [vec!["A"], vec!["A", "B"], vec!["A", "A"]] {
        let fs = Arc::new(MemoryVfs::new());
        for label in ["A", "B"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                format!("/{label}.pdf").as_bytes(),
                &input(label),
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "pdfunite {} out.pdf",
                labels
                    .iter()
                    .map(|label| format!("{label}.pdf"))
                    .collect::<Vec<_>>()
                    .join(" ")
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        let result = shell.exec("qpdf out.pdf --json").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
        let pages = array(report.get("pages").unwrap());
        assert_eq!(pages.len(), labels.len() * 4);
        let objects = &array(report.get("qpdf").unwrap())[1];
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
        let mut rows = vec![];
        assert_eq!(
            walk(
                objects,
                catalog.get("/Outlines").unwrap(),
                pages,
                1,
                &mut BTreeSet::new(),
                &mut rows
            ),
            labels.len() * 5
        );
        let expected: Vec<_> = labels
            .iter()
            .enumerate()
            .flat_map(|(i, label)| {
                [
                    (format!("{label} root"), 1, i * 4 + 3),
                    (format!("{label} child Δ"), 2, i * 4 + 4),
                    (format!("{label} grandchild 日本語"), 3, i * 4 + 1),
                    (format!("{label} second child"), 2, i * 4 + 2),
                    (format!("{label} second root"), 1, i * 4 + 1),
                ]
            })
            .collect();
        assert_eq!(rows, expected);
    }
}
