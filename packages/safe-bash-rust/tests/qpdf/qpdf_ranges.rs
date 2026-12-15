use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
    vfs::stream_string_to_bytes,
};
use std::sync::Arc;

#[test]
fn page_exclusions_only_filter_the_preceding_inclusion_group() {
    // Page identities recorded from QPDF 12.4.3 on this labelled input.
    let input = include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/exclusion-groups.pdf");
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", input, &Default::default())).unwrap();
    let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
        cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
    });
    for (spec, expected) in [
        ("1-3,2-5,x3", vec![1, 2, 3, 2, 4, 5]),
        ("1-3,x2,2,x1:even", vec![3]),
        ("1-3,2-5,x3,x4", vec![1, 2, 3, 2, 5]),
        ("1-3,2-5,x3:even", vec![2, 2, 5]),
        ("1-3,2-5,x3,3", vec![1, 2, 3, 2, 4, 5, 3]),
        ("1-3,x2", vec![1, 3]),
        ("r1-r4,xr2:odd", vec![6, 3]),
        ("1,1,2:even", vec![1]),
        ("1-z,x2-5:even", vec![6]),
        ("1,1,2", vec![1, 1, 2]),
    ] {
        let source = if spec == "1-z,x2-5:even" { "--empty --pages in.pdf" } else { "in.pdf --pages ." };
        let result = shell.exec(&format!("qpdf {source} {spec} -- out.pdf")).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (0, "", ""), "{spec}");
        assert!(!result.used_typescript_bridge);
        let text = shell.exec("pdftotext out.pdf -").unwrap();
        assert_eq!(text.exit_code, 0, "{}", text.stderr);
        assert_eq!(text.stdout.split_whitespace().collect::<Vec<_>>().join(" "),
            expected.iter().map(|page| format!("PAGE {page}")).collect::<Vec<_>>().join(" "), "{spec}");
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), input);
    }
}

#[test]
fn page_range_diagnostics_match_qualified_expectations() {
    let strict = json::parse(
        include_bytes!("../fixtures/strict-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let recovered = json::parse(
        include_bytes!("../fixtures/recovered-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let streams = json::parse(
        include_bytes!("../fixtures/stream-recovery.json"),
        Default::default(),
    )
    .unwrap();
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/qpdf-range-parity.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let text = |value: &Value| {
        let Value::String(value) = value else {
            panic!()
        };
        String::from_utf16(value).unwrap()
    };
    let mut failures = Vec::new();
    for fixture in fixtures {
        let name = text(fixture.get("name").unwrap());
        let Value::Array(args) = fixture.get("args").unwrap() else {
            panic!()
        };
        let flags = args.iter().map(text).collect::<Vec<_>>().join(" ");
        let corpus = text(fixture.get("corpus").unwrap());
        let sources = match corpus.as_str() {
            "strict-catalogs" => &strict,
            "stream-recovery" => &streams,
            _ => &recovered,
        };
        let source = sources.get("cases").unwrap().get(&name).unwrap();
        let bytes = base64_decode(&text(source.get("pdf").unwrap())).unwrap();
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in.pdf",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"KEEP",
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
        let result = shell.exec(&format!("qpdf {flags}")).unwrap();
        // Native overrides are qualified against QPDF 12.4.2.
        let report = fixture.get("native").unwrap_or(&fixture);
        let Value::Number(status) = report.get("status").unwrap() else {
            panic!()
        };
        let expected = (
            *status as i32,
            text(report.get("stderr").unwrap()),
            base64_decode(&text(report.get("stdout").unwrap())).unwrap(),
        );
        let actual = (
            result.exit_code,
            result.stderr,
            stream_string_to_bytes(&result.stdout),
        );
        if actual != expected {
            failures.push(format!("{name}/{flags}: {actual:?} != {expected:?}"));
        }
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn empty_comma_groups_preserve_files_and_valid_selections() {
    use safe_bash_rust::document::pdf::{Page, PdfDocument, serialize_pdf};

    let document = PdfDocument {
        pages: (1..=6)
            .map(|page| Page {
                width: 100. + f64::from(page),
                height: 200.,
                paints: vec![],
                links: vec![],
            })
            .collect(),
        ..Default::default()
    };
    let input = serialize_pdf(&document, &Default::default()).unwrap();
    // QPDF 12.4.3 range controls, plus the native command's accepted empty range.
    let cases: &[(&str, Option<&[u8]>)] = &[
        (",1", None),
        ("1,,2", None),
        ("1,,,2:even", None),
        (",1-3:odd", None),
        ("1-3,,x2", None),
        ("1,2,", None),
        ("1,:odd", None),
        ("", Some(&[])),
        (":odd", Some(&[])),
        (":even", Some(&[])),
        ("1-z", Some(&[1, 2, 3, 4, 5, 6])),
        ("1,1,2:even", Some(&[1])),
        ("1-3,x2", Some(&[1, 3])),
        ("z-r3,1-2:even", Some(&[5, 1])),
    ];
    for &(spec, expected) in cases {
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        run_fuse_future(mkdir_fuse_path(
            &fs.fuse(),
            b"/scratch",
            &Default::default(),
        ))
        .unwrap();
        let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!(
                "TMPDIR=/scratch qpdf in.pdf --pages . '{spec}' -- out.pdf"
            ))
            .unwrap();
        assert_eq!(
            result.exit_code,
            if expected.is_some() { 0 } else { 2 },
            "{spec}: {}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, "");
        if let Some(expected) = expected {
            assert_eq!(result.stderr, "");
            let report = shell
                .exec("qpdf out.pdf --json --json-key=pages --json-key=qpdf")
                .unwrap();
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
            let Value::Array(pages) = report.get("pages").unwrap() else {
                panic!()
            };
            let Value::Array(qpdf) = report.get("qpdf").unwrap() else {
                panic!()
            };
            let widths: Vec<_> = pages
                .iter()
                .map(|page| {
                    let Value::String(reference) = page.get("object").unwrap() else {
                        panic!()
                    };
                    let key = format!("obj:{}", String::from_utf16(reference).unwrap());
                    let page = qpdf[1].get(&key).unwrap().get("value").unwrap();
                    let Value::Array(bounds) = page.get("/MediaBox").unwrap() else {
                        panic!()
                    };
                    bounds[2].clone()
                })
                .collect();
            assert_eq!(
                widths,
                expected
                    .iter()
                    .map(|page| Value::Number(100. + f64::from(*page)))
                    .collect::<Vec<_>>(),
                "{spec}"
            );
        } else {
            assert!(
                result.stderr.contains("numeric range"),
                "{spec}: {}",
                result.stderr
            );
            assert!(
                result.stderr.contains(if spec.ends_with(',') {
                    "trailing comma"
                } else {
                    "invalid range syntax"
                }),
                "{spec}: {}",
                result.stderr
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
            before
        );
        assert!(
            read_fuse_directory(&fs.fuse(), b"/scratch", &Default::default())
                .unwrap()
                .is_empty()
        );
    }
}
