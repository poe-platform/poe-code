use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, Shell, commands::archive::try_run_archive_command};
use std::fmt::Write;

fn input(id: Option<u8>) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Rotate 90 >>",
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = Vec::new();
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{body}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    let id = id
        .map(|n| {
            format!(
                " /ID [<{}> <{}>]",
                format!("{n:02x}").repeat(16),
                format!("{:02x}", n + 1).repeat(16)
            )
        })
        .unwrap_or_default();
    write!(
        pdf,
        "trailer << /Size 5 /Root 1 0 R{id} >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

fn ids(shell: &mut Shell, path: &str) -> Option<Value> {
    let result = shell
        .exec(&format!("qpdf {path} --json --json-key=qpdf"))
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
        panic!("missing qpdf objects")
    };
    qpdf[1]
        .get("trailer")
        .unwrap()
        .get("value")
        .unwrap()
        .get("/ID")
        .cloned()
}

fn fresh(pair: &Option<Value>, sources: &[Option<Value>]) {
    let Some(Value::Array(pair)) = pair else {
        panic!("missing ID pair: {pair:?}")
    };
    assert_eq!(pair.len(), 2);
    for id in pair {
        let Value::String(text) = id else {
            panic!("invalid ID")
        };
        let text = String::from_utf16(text).unwrap();
        assert!(text.starts_with("b:"), "{text}");
        assert_eq!(text.len(), 34);
        assert!(text[2..].bytes().all(|b| b.is_ascii_hexdigit()));
    }
    for source in sources {
        assert_ne!(&Some(Value::Array(pair.clone())), source);
    }
}

#[test]
fn reports_only_authored_ids_in_both_text_encodings() {
    for id in [None, Some(0), Some(17)] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let source = input(id);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &source,
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(ids(&mut shell, "/in").is_some(), id.is_some());
        let prefix = id
            .map(|n| {
                format!(
                    "PdfID0: {}\nPdfID1: {}\n",
                    format!("{n:02x}").repeat(16),
                    format!("{:02x}", n + 1).repeat(16)
                )
            })
            .unwrap_or_default();
        let expected = format!(
            "{prefix}NumberOfPages: 2\nPageMediaBegin\nPageMediaNumber: 1\nPageMediaRotation: 0\nPageMediaRect: 0 0 100 100\nPageMediaDimensions: 100 100\nPageMediaBegin\nPageMediaNumber: 2\nPageMediaRotation: 90\nPageMediaRect: 0 0 200 100\nPageMediaDimensions: 200 100\n"
        );
        for operation in ["dump_data", "dump_data_utf8"] {
            let args = ["/in", operation, "output", "/report"].map(str::to_owned);
            let budget = ExecutionBudget::new(Default::default(), None);
            let result = try_run_archive_command(
                "pdftk",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, "Warning: no info dictionary found\n"));
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/report", &Default::default()))
                    .unwrap(),
                expected.as_bytes()
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                source
            );
        }
    }
}

#[test]
fn assemblies_get_fresh_ids_and_keep_flags_select_declared_inputs() {
    for authored in [false, true] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let a = input(authored.then_some(1));
        let b = input(authored.then_some(3));
        for (path, bytes) in [(b"/a".as_slice(), &a), (b"/b", &b)] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let a_id = ids(&mut shell, "/a");
        let b_id = ids(&mut shell, "/b");
        for operation in ["cat", "shuffle"] {
            let mut previous = vec![a_id.clone(), b_id.clone()];
            for _ in 0..2 {
                let args =
                    ["A=/a", "B=/b", operation, "B2", "A1", "output", "/out"].map(str::to_owned);
                let budget = ExecutionBudget::new(Default::default(), None);
                let result = try_run_archive_command(
                    "pdftk",
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &budget,
                )
                .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
                let pair = ids(&mut shell, "/out");
                fresh(&pair, &previous);
                previous.push(pair);
                let report = shell.exec("pdftk /out dump_data").unwrap();
                assert!(report.stdout.contains("NumberOfPages: 2\n"));
                assert!(
                    report
                        .stdout
                        .contains("PageMediaNumber: 1\nPageMediaRotation: 90\n")
                );
            }
        }
        if authored {
            for (operation, flag, expected) in [
                ("cat B2 A1", "keep_first_id", &a_id),
                ("shuffle B2 A1", "keep_final_id", &b_id),
                ("cat A1", "keep_final_id", &b_id),
            ] {
                let result = shell
                    .exec(&format!("pdftk A=/a B=/b {operation} output /out {flag}"))
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                assert_eq!(&ids(&mut shell, "/out"), expected);
            }
        }
        for flag in ["", "keep_first_id", "keep_final_id"] {
            let result = shell.exec(&format!("pdftk /a output /out {flag}")).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(ids(&mut shell, "/out"), a_id);
        }
        for (path, bytes) in [(b"/a".as_slice(), a), (b"/b", b)] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
    }
}

#[test]
fn burst_assigns_each_page_a_fresh_identity_even_with_keep_flags() {
    // pdftk-java 3.3.3 generates separate IDs for burst; keep flags apply to assembly.
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = input(Some(1));
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let mut previous = vec![ids(&mut shell, "/in")];
    for flag in ["", "keep_first_id", "keep_final_id"] {
        let result = shell
            .exec(&format!("pdftk /in burst output /page_%d.pdf {flag}"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        for path in ["/page_1.pdf", "/page_2.pdf"] {
            let pair = ids(&mut shell, path);
            fresh(&pair, &previous);
            previous.push(pair);
        }
    }
}
