use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input() -> Vec<u8> {
    let bodies = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Annots [5 0 R] /AF [6 0 R] >>",
        "<< /Type /Annot /Subtype /FileAttachment /P 4 0 R /Rect [20 20 40 40] /FS 6 0 R >>",
        "<< /Type /Filespec /F (page.bin) /EF << /F 7 0 R >> >>",
        "<< /Length 8 >>\nstream\npagefile\nendstream",
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![];
    for (index, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{body}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 8\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}
fn run(shell: &mut Shell, command: &str) -> String {
    let result = shell.exec(command).unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
    assert!(!result.used_typescript_bridge);
    result.stdout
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
    if matches!(value, Value::String(_))
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object
            .get("value")
            .unwrap_or_else(|| object.get("stream").unwrap().get("dict").unwrap());
    }
    value
}

#[test]
fn assembly_keeps_page_attachments_with_their_owners() {
    for (selection, owners) in [
        ("", vec![false, true]),
        ("1", vec![false]),
        ("2-1", vec![true, false]),
        ("2 2", vec![true, true]),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &input(),
            &Default::default(),
        ))
        .unwrap();
        run(
            &mut shell,
            &format!("pdftk /in.pdf cat {selection} output /out.pdf"),
        );
        let report = run(
            &mut shell,
            "qpdf /out.pdf --json --json-key=pages --json-key=qpdf",
        );
        let report = json::parse(report.as_bytes(), Default::default()).unwrap();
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
        assert!(catalog.get("/AF").is_none(), "{selection}");
        assert!(
            catalog
                .get("/Names")
                .is_none_or(|names| resolve(objects, names).get("/EmbeddedFiles").is_none()),
            "{selection}: document attachment leak"
        );
        let pages = array(report.get("pages").unwrap());
        assert_eq!(pages.len(), owners.len());
        for (page, owns) in pages.iter().zip(owners) {
            let reference = page.get("object").unwrap();
            let page = resolve(objects, reference);
            let annots = page
                .get("/Annots")
                .map(|v| array(resolve(objects, v)))
                .unwrap_or_default();
            let associated = page
                .get("/AF")
                .map(|v| array(resolve(objects, v)))
                .unwrap_or_default();
            assert_eq!(annots.len(), usize::from(owns));
            assert_eq!(associated.len(), usize::from(owns));
            if !owns {
                continue;
            }
            let annotation = resolve(objects, &annots[0]);
            assert_eq!(annotation.get("/P").unwrap(), reference);
            for spec in [annotation.get("/FS").unwrap(), &associated[0]] {
                let spec = resolve(objects, spec);
                let ef = resolve(objects, spec.get("/EF").unwrap());
                let stream = text(ef.get("/F").unwrap());
                assert_eq!(
                    run(
                        &mut shell,
                        &format!(
                            "qpdf /out.pdf --show-object={} --filtered-stream-data",
                            stream.split_whitespace().next().unwrap()
                        )
                    ),
                    "pagefile"
                );
            }
        }
    }
}

#[test]
fn assembly_preserves_document_attachment_collision_policy() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), input()),
        (b"/page.bin", b"first".to_vec()),
        (b"/empty", vec![]),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    run(
        &mut shell,
        "pdftk /in.pdf attach_files /page.bin /empty output /a.pdf",
    );
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/page.bin",
        b"last",
        &Default::default(),
    ))
    .unwrap();
    run(
        &mut shell,
        "pdftk /in.pdf attach_files /page.bin output /b.pdf",
    );
    run(
        &mut shell,
        "pdftk A=/a.pdf B=/b.pdf cat A1 B1 output /out.pdf",
    );
    assert_eq!(
        run(&mut shell, "qpdf /out.pdf --show-attachment=page.bin"),
        "last"
    );
    assert_eq!(run(&mut shell, "qpdf /out.pdf --show-attachment=empty"), "");
}
