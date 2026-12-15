use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn selects_imported_primary_json_without_reopening_json_as_pdf() {
    for (input, flags, pages) in [
        ("in.json", "--json-input", 1),
        ("in.json", "--json-input --pages . 1,1 --", 2),
        ("in.pdf", "--pages . 1,1 --", 2),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        for (path, bytes) in [
            (
                b"/in.json".as_slice(),
                include_bytes!("../fixtures/qpdf-json-primary.json").as_slice(),
            ),
            (
                b"/in.pdf",
                include_bytes!("../fixtures/qpdf-json-primary.pdf").as_slice(),
            ),
            (b"/out.pdf", b"KEEP".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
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
        let command = format!("qpdf {input} {flags} out.pdf");
        let result = shell.exec(&command).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout, result.stderr),
            (0, String::new(), String::new()),
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
        let count = shell.exec("qpdf out.pdf --show-npages").unwrap();
        assert_eq!((count.exit_code, count.stdout), (0, format!("{pages}\n")));
        let text = shell.exec("pdftotext out.pdf -").unwrap();
        assert_eq!(text.exit_code, 0, "{}", text.stderr);
        assert_eq!(text.stdout.matches("Round trip").count(), pages);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.json", &Default::default())).unwrap(),
            include_bytes!("../fixtures/qpdf-json-primary.json")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            include_bytes!("../fixtures/qpdf-json-primary.pdf")
        );
    }
}

#[test]
fn rejects_stream_schema_without_publishing_edits() {
    for mode in ["import", "update"] {
        for stream in [
            r#""data":123"#,
            r#""data":null"#,
            r#""data":false"#,
            r#""data":[]"#,
            r#""data":{}"#,
            r#""datafile":123"#,
            r#""datafile":null"#,
            r#""datafile":false"#,
            r#""datafile":[]"#,
            r#""datafile":{}"#,
            r#""data":"","datafile":"data""#,
            "",
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let number = if stream.is_empty() { 99 } else { 4 };
            let patch = format!(
                r#"{{"objects":{{"obj:90 0 R":{{"value":{{"/Type":"/Catalog","/Pages":"91 0 R"}}}},"obj:91 0 R":{{"value":{{"/Type":"/Pages","/Count":0,"/Kids":[]}}}},"obj:8 0 R":{{"value":{{"/Title":"u:UPDATED Ω"}}}},"obj:{number} 0 R":{{"stream":{{{stream}}}}}}}}}"#
            );
            let originals = [
                (
                    b"/in.pdf".as_slice(),
                    include_bytes!("../fixtures/qpdf-json-primary.pdf").as_slice(),
                ),
                (b"/in.json", patch.as_bytes()),
                (b"/out.pdf", b"KEEP".as_slice()),
            ];
            for (path, bytes) in originals {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>();
            let command = if mode == "import" {
                "qpdf --json-input /in.json /out.pdf"
            } else {
                "qpdf /in.pdf --update-from-json=/in.json /out.pdf"
            };
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 2, "{mode}: {stream}: {}", result.stderr);
            assert!(
                result
                    .stderr
                    .contains(if stream.is_empty() || stream.contains("\"data\":\"\"") {
                        "exactly one"
                    } else {
                        "must be a string"
                    }),
                "{}",
                result.stderr
            );
            assert!(result.stdout.is_empty());
            assert!(!result.used_typescript_bridge);
            for (path, bytes) in originals {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    bytes
                );
            }
            assert_eq!(
                read_fuse_directory(&fs.fuse(), b"/", &Default::default())
                    .unwrap()
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect::<Vec<_>>(),
                before
            );
        }
    }
}

#[test]
fn dictionary_only_stream_update_preserves_bytes() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (
            b"/in.pdf".as_slice(),
            include_bytes!("../fixtures/qpdf-json-primary.pdf").as_slice(),
        ),
        (
            b"/patch.json",
            br#"{"objects":{"obj:4 0 R":{"stream":{"dict":{"/Label":"u:changed","/Filter":"/FlateDecode"}}}}}"#.as_slice(),
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let before = shell
        .exec("qpdf /in.pdf --show-object=4 --raw-stream-data")
        .unwrap();
    let result = shell
        .exec("qpdf /in.pdf --update-from-json=/patch.json --stream-data=preserve /out.pdf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let after = shell
        .exec("qpdf /out.pdf --show-object=4 --raw-stream-data")
        .unwrap();
    assert_eq!(
        (before.exit_code, before.stdout),
        (after.exit_code, after.stdout)
    );
}
