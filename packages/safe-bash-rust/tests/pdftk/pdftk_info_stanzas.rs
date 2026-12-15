use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn document() -> Vec<u8> {
    let bodies = [
        "<< /Type /Catalog /Pages 2 0 R /Outlines 5 0 R /PageLabels 7 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>",
        "<< /Length 19 >>\nstream\n0 0 50 50 re 0 g f\n\nendstream",
        "<< /Type /Outlines /First 6 0 R /Last 6 0 R /Count 1 >>",
        "<< /Title (Original chapter) /Parent 5 0 R /Dest [3 0 R /Fit] >>",
        "<< /Nums [0 << /S /D /P (Original label) /St 1 >>] >>",
        "<< /Title (Original title) /Author (Preserved author) /Count 42 /Flag true /Kind /Custom /Values [1 (two)] >>",
    ];
    let mut out = String::from("%PDF-1.7\n");
    let mut offsets = Vec::new();
    for (i, body) in bodies.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let start = out.len();
    out.push_str("xref\n0 9\n0000000000 65535 f \n");
    for offset in offsets {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer << /Size 9 /Root 1 0 R /Info 8 0 R >>\nstartxref\n{start}\n%%EOF\n"
    ));
    out.into_bytes()
}

#[test]
fn pdftk_info_stanzas_apply_optional_markers_and_preserve_existing_objects() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &document(),
        &Default::default(),
    ))
    .unwrap();
    for operation in ["update_info", "update_info_utf8"] {
        for data in [
            "InfoKey: Title\nInfoValue: Updated title\n",
            "InfoBegin\nInfoKey: Title\nInfoValue: Updated title\n",
            "InfoKey: Title\nInfoValue: First title\nInfoValue: Ignored\nInfoKey: Title\nInfoValue: Updated title\nInfoValue: Also ignored\nInfoKey: CustomTicket\nInfoValue: 123\n",
            "InfoBegin\nInfoKey: Title\nInfoValue: First title\nInfoValue: Ignored\nInfoBegin\nInfoKey: Title\nInfoValue: Updated title\nInfoValue: Also ignored\nInfoBegin\nInfoKey: CustomTicket\nInfoValue: 123\n",
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/info",
                data.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("pdftk /in {operation} /info output /out"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
            assert_eq!(report.exit_code, 0);
            for expected in [
                "InfoKey: Title\nInfoValue: Updated title\n",
                "InfoKey: Author\nInfoValue: Preserved author\n",
                "BookmarkTitle: Original chapter\n",
                "PageLabelPrefix: Original label\n",
            ] {
                assert!(
                    report.stdout.contains(expected),
                    "{operation}: {data}: missing {expected} in {}",
                    report.stdout
                );
            }
            if data.contains("CustomTicket") {
                assert!(
                    report
                        .stdout
                        .contains("InfoKey: CustomTicket\nInfoValue: 123\n")
                );
            }
            let info = shell.exec("qpdf /out --show-object=8").unwrap();
            assert_eq!(info.exit_code, 0);
            for entry in [
                "/Count 42",
                "/Flag true",
                "/Kind /Custom",
                "/Values [ 1 (two) ]",
            ] {
                assert!(
                    info.stdout.contains(entry),
                    "missing {entry} in {}",
                    info.stdout
                );
            }
            for object in ["1", "2", "3", "4 --filtered-stream-data", "5", "6", "7"] {
                let before = shell
                    .exec(&format!("qpdf /in --show-object={object}"))
                    .unwrap();
                let after = shell
                    .exec(&format!("qpdf /out --show-object={object}"))
                    .unwrap();
                assert_eq!((before.exit_code, after.exit_code), (0, 0));
                assert_eq!(before.stdout, after.stdout, "object {object}");
            }
        }
    }
}

#[test]
fn pdftk_info_keys_flush_bookmark_label_and_page_media_stanzas() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &document(),
        &Default::default(),
    ))
    .unwrap();
    let data = "BookmarkBegin\nBookmarkTitle: Chapter\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n\
                InfoKey: Title\nInfoValue: New title\n\
                PageLabelBegin\nPageLabelPrefix: Appendix\nPageLabelNewIndex: 1\nPageLabelStart: 1\nPageLabelNumStyle: DecimalArabicNumerals\n\
                InfoKey: Subject\nInfoValue: New subject\n\
                PageMediaBegin\nPageMediaNumber: 1\nPageMediaRotation: 90\n\
                InfoKey: Creator\nInfoValue: New creator\n";
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/info",
        data.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("pdftk /in update_info_utf8 /info output /out")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
    assert_eq!(report.exit_code, 0);
    for expected in [
        "InfoKey: Title\nInfoValue: New title\n",
        "InfoKey: Subject\nInfoValue: New subject\n",
        "InfoKey: Creator\nInfoValue: New creator\n",
        "BookmarkTitle: Chapter\n",
        "PageLabelPrefix: Appendix\n",
        "PageMediaRotation: 90\n",
    ] {
        assert!(
            report.stdout.contains(expected),
            "missing {expected} in {}",
            report.stdout
        );
    }
}

#[test]
fn pdftk_incomplete_bookmarks_skip_records_without_losing_other_updates() {
    use mcp_protocol_rust::json::{self, Value};
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-pdftk/src/fixtures/incomplete-bookmarks.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases");
    };
    let (mut shell, fs) = Shell::with_memory_fs();
    let source = document();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &source,
        &Default::default(),
    ))
    .unwrap();
    for operation in ["update_info", "update_info_utf8"] {
        for case in &cases {
            let text = |key| {
                let Value::String(value) = case.get(key).unwrap() else {
                    panic!("expected string");
                };
                String::from_utf16(value).unwrap()
            };
            let name = text("name");
            let replacement = case.get("replacement") == Some(&Value::Bool(true));
            let data = format!(
                "InfoBegin\nInfoKey: Title\nInfoValue: NEW\n{}",
                text("records")
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/info",
                data.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("pdftk /in {operation} /info output /out"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{operation} {name}: {}", result.stderr);
            let report = shell.exec("pdftk /out dump_data_utf8").unwrap();
            assert_eq!(report.exit_code, 0);
            for expected in [
                "InfoKey: Title\nInfoValue: NEW\n",
                "InfoKey: Author\nInfoValue: Preserved author\n",
                "PageLabelPrefix: Original label\n",
            ] {
                assert!(
                    report.stdout.contains(expected),
                    "{operation} {name}: {}",
                    report.stdout
                );
            }
            assert!(
                !report.stdout.contains("UNFINISHED"),
                "{operation} {name}: {}",
                report.stdout
            );
            if replacement {
                assert!(
                    report
                        .stdout
                        .contains("BookmarkTitle: NEW ROOT\nBookmarkLevel: 1\n")
                );
                assert!(report.stdout.contains(
                    "BookmarkTitle: NEW CHILD\nBookmarkLevel: 2\nBookmarkPageNumber: 1\n"
                ));
                assert!(!report.stdout.contains("Original chapter"));
                let parent = shell.exec("qpdf /out --show-object=10").unwrap();
                assert_eq!(parent.exit_code, 0);
                assert!(parent.stdout.contains("/First 11 0 R"));
                assert_eq!(
                    parent.stdout.contains("/Dest"),
                    name != "heading",
                    "{}",
                    parent.stdout
                );
                assert!(!parent.stdout.contains("/A "));
            } else {
                assert!(report.stdout.contains(
                    "BookmarkTitle: Original chapter\nBookmarkLevel: 1\nBookmarkPageNumber: 1\n"
                ));
                let before = shell.exec("qpdf /in --show-object=1").unwrap();
                let after = shell.exec("qpdf /out --show-object=1").unwrap();
                assert_eq!(before.stdout, after.stdout);
            }
            for object in ["2", "3", "4 --filtered-stream-data", "5", "6", "7"] {
                let before = shell
                    .exec(&format!("qpdf /in --show-object={object}"))
                    .unwrap();
                let after = shell
                    .exec(&format!("qpdf /out --show-object={object}"))
                    .unwrap();
                assert_eq!((before.exit_code, after.exit_code), (0, 0));
                assert_eq!(
                    before.stdout, after.stdout,
                    "{operation} {name}: object {object}"
                );
            }
            let info = shell.exec("qpdf /out --show-object=8").unwrap();
            for expected in [
                "/Count 42",
                "/Flag true",
                "/Kind /Custom",
                "/Values [ 1 (two) ]",
            ] {
                assert!(
                    info.stdout.contains(expected),
                    "{operation} {name}: {}",
                    info.stdout
                );
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                source
            );
        }
    }
}

#[test]
fn pdftk_info_values_preserve_whitespace_and_empty_strings() {
    use mcp_protocol_rust::json::{self, Value};
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../safe-bash-command-pdftk/src/fixtures/info-value-whitespace.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases");
    };
    let (mut shell, fs) = Shell::with_memory_fs();
    let source = document();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &source,
        &Default::default(),
    ))
    .unwrap();
    for operation in ["update_info", "update_info_utf8"] {
        for case in &cases {
            let text = |key| {
                let Value::String(value) = case.get(key).unwrap() else {
                    panic!("expected string");
                };
                String::from_utf16(value).unwrap()
            };
            let expected = text(
                if operation == "update_info" && case.get("ascii").is_some() {
                    "ascii"
                } else {
                    "expected"
                },
            );
            let data = ["Title", "Author", "NotPreviouslySet"]
                .map(|key| {
                    format!(
                        "InfoBegin\nInfoKey: {key}\nInfoValue:{}{}",
                        text("suffix"),
                        text("ending")
                    )
                })
                .join("\n");
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/info",
                data.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec(&format!("pdftk /in {operation} /info output /out"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let report = shell
                .exec("qpdf /out --json --json-key=qpdf --json-object=8")
                .unwrap();
            assert_eq!(report.exit_code, 0, "{}", report.stderr);
            let report = json::parse(report.stdout.as_bytes(), Default::default()).unwrap();
            let Value::Array(sections) = report.get("qpdf").unwrap() else {
                panic!("expected objects");
            };
            let info = sections[1].get("obj:8 0 R").unwrap().get("value").unwrap();
            for key in ["Title", "Author", "NotPreviouslySet"] {
                assert_eq!(
                    info.get(&format!("/{key}")),
                    Some(&Value::String(
                        format!("u:{expected}").encode_utf16().collect()
                    )),
                    "{operation}: {}: {key}",
                    text("name")
                );
            }
            assert_eq!(info.get("/Count"), Some(&Value::Number(42.)));
            assert_eq!(info.get("/Flag"), Some(&Value::Bool(true)));
            assert_eq!(
                info.get("/Kind"),
                Some(&Value::String("/Custom".encode_utf16().collect()))
            );
            assert_eq!(
                info.get("/Values"),
                Some(&Value::Array(vec![
                    Value::Number(1.),
                    Value::String("u:two".encode_utf16().collect())
                ]))
            );
            for object in ["1", "2", "3", "4 --filtered-stream-data", "5", "6", "7"] {
                let before = shell
                    .exec(&format!("qpdf /in --show-object={object}"))
                    .unwrap();
                let after = shell
                    .exec(&format!("qpdf /out --show-object={object}"))
                    .unwrap();
                assert_eq!((before.exit_code, after.exit_code), (0, 0));
                assert_eq!(before.stdout, after.stdout, "object {object}");
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                source
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/info", &Default::default())).unwrap(),
                data.as_bytes()
            );
        }
    }
}
