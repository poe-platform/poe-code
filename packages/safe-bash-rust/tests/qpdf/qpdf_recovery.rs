use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn document(length: &str, filter: &str, xref: bool, content: &str) -> (Vec<u8>, usize) {
    let mut text = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Contents 4 0 R >>".to_owned(),
        format!("<< {length} {filter} >>\nstream\n{content}endstream"),
    ]
    .iter()
    .enumerate()
    {
        offsets.push(text.len());
        text.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let stream = text.find("stream\n").unwrap() + "stream\n".len();
    let at = text.len();
    if xref {
        text.push_str("xref\n0 5\n0000000000 65535 f \n");
        for offset in offsets {
            text.push_str(&format!("{offset:010} 00000 n \n"));
        }
    }
    text.push_str(&format!(
        "trailer << /Size 5 /Root 1 0 R >>\nstartxref\n{at}\n%%EOF"
    ));
    (text.into_bytes(), stream)
}

#[test]
fn qpdf_reports_recovery_without_losing_output() {
    let fs = Arc::new(MemoryVfs::new());
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for length in ["/Length 2", "", "/Length 1 /Length 2"] {
        let (bytes, offset) = document(length, "", true, "ABCDEF\n");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let warning = format!("WARNING: in: Recovered stream length at byte offset {offset}\n");
        for mode in [
            "--show-npages",
            "--check",
            "--show-object=4",
            "--show-object=4 --raw-stream-data",
            "out",
            "--pages . 1 -- out",
        ] {
            for flag in ["", "--warning-exit-0"] {
                let result = sh.exec(&format!("qpdf in {mode} {flag}")).unwrap();
                assert_eq!(
                    result.exit_code,
                    if flag.is_empty() && mode != "--show-npages" {
                        3
                    } else {
                        0
                    },
                    "{mode}: {result:?}"
                );
                if mode == "--show-npages" {
                    assert_eq!(result.stderr, "");
                } else {
                    assert!(
                        result.stderr.contains(&warning),
                        "{mode}: {}",
                        result.stderr
                    );
                    assert!(
                        result
                            .stderr
                            .contains("qpdf: operation succeeded with warnings")
                    );
                }
                if mode == "--show-object=4 --raw-stream-data" {
                    assert_eq!(result.stdout, "ABCDEF\n");
                }
                if mode == "--check" {
                    assert!(
                        !result
                            .stdout
                            .contains("No syntax or stream encoding errors")
                    );
                }
                if mode.ends_with("out") {
                    let pages = sh.exec("qpdf out --show-pages").unwrap();
                    assert_eq!((pages.exit_code, pages.stderr.as_str()), (0, ""));
                    let content = pages
                        .stdout
                        .split("  content:\n")
                        .nth(1)
                        .unwrap()
                        .split_whitespace()
                        .next()
                        .unwrap();
                    let check = sh
                        .exec(&format!(
                            "qpdf out --show-object={content} --filtered-stream-data"
                        ))
                        .unwrap();
                    assert_eq!(
                        (
                            check.exit_code,
                            check.stdout.as_str(),
                            check.stderr.as_str()
                        ),
                        (0, "ABCDEF\n", "")
                    );
                }
            }
        }
    }
}

#[test]
fn qpdf_recovers_the_first_stream_marker_without_truncating_declared_payloads() {
    use mcp_protocol_rust::json::{self, Value};
    use safe_bash_rust::{commands::archive::base64_decode, vfs::stream_string_to_bytes};
    let fixtures = json::parse(include_bytes!("../fixtures/stream-recovery.json"), Default::default()).unwrap();
    // Native QPDF 12.4.2 honors valid direct/indirect lengths, otherwise the first endstream.
    for (name, expected) in [
        ("embedded", b"A\0\xff ".as_slice()),
        ("original-wrong", b"A\0\xff ".as_slice()),
        ("original-missing", b"A\0\xff ".as_slice()),
        ("original-repeated", b"A\0\xff ".as_slice()),
        ("declared", b"A\0\xff endstream ignored\r\nreal payload".as_slice()),
        ("original-declared", b"A\0\xff endstream endobj \r\nreal payload".as_slice()),
        ("original-indirect", b"A\0\xff endstream ignored\r\nreal payload".as_slice()),
    ] {
        let Value::String(pdf) = fixtures.get("cases").unwrap().get(name).unwrap().get("pdf").unwrap() else { panic!() };
        for reconstructed in [false, true] {
            let mut input = base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
            if reconstructed {
                let at = input.windows(9).rposition(|part| part == b"startxref").unwrap();
                input.truncate(at);
                input.extend_from_slice(b"%%EOF\n");
            }
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &input, &Default::default())).unwrap();
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
                cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
            });
            let status = if reconstructed || expected.len() == 4 { 3 } else { 0 };
            let raw = shell.exec("qpdf in.pdf --show-object=4 --raw-stream-data").unwrap();
            assert_eq!(raw.exit_code, status, "{name}/{reconstructed}: {}", raw.stderr);
            assert_eq!(stream_string_to_bytes(&raw.stdout), expected, "{name}/{reconstructed}");
            assert!(!raw.used_typescript_bridge);
            let written = shell.exec("qpdf in.pdf --stream-data=uncompress out.pdf").unwrap();
            assert_eq!(written.exit_code, status, "{name}/{reconstructed}: {}", written.stderr);
            let pages = shell.exec("qpdf out.pdf --show-pages").unwrap();
            let stream = pages.stdout.split("  content:\n").nth(1).unwrap().split_whitespace().next().unwrap();
            let raw = shell.exec(&format!("qpdf out.pdf --show-object={stream} --raw-stream-data")).unwrap();
            assert_eq!((raw.exit_code, raw.stderr.as_str()), (0, ""), "{name}/{reconstructed}");
            assert_eq!(stream_string_to_bytes(&raw.stdout), expected, "{name}/{reconstructed}");
            let dictionary = shell.exec(&format!("qpdf out.pdf --show-object={stream}")).unwrap();
            assert!(dictionary.stdout.contains(&format!("/Length {} ", expected.len())), "{name}/{reconstructed}: {}", dictionary.stdout);
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), input);
        }
    }
}

#[test]
fn qpdf_retains_declared_streams_without_endobj_and_warns_only_when_inspected() {
    use mcp_protocol_rust::json::{self, Value};
    use safe_bash_rust::{commands::archive::base64_decode, vfs::stream_string_to_bytes};
    let fixtures = json::parse(include_bytes!("../fixtures/stream-recovery.json"), Default::default()).unwrap();
    let Value::String(pdf) = fixtures.get("cases").unwrap().get("declared").unwrap().get("pdf").unwrap() else { panic!() };
    let source = base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
    // Native QPDF 12.4.2 retains this stream with or without a later physical stream.
    for reconstructed in [false, true] {
        for later_stream in [false, true] {
            let mut input = source[..source.windows(5).position(|part| part == b"xref\n").unwrap()].to_vec();
            let marker = b"payloadendstream\nendobj";
            let at = input.windows(marker.len()).position(|part| part == marker).unwrap() + marker.len() - 6;
            input.drain(at..at + 6);
            if later_stream {
                let marker = b"5 0 obj\n4\nendobj";
                let at = input.windows(marker.len()).position(|part| part == marker).unwrap();
                input.splice(at..at + marker.len(), b"5 0 obj\n<< /Length 1 >>\nstream\nZendstream\nendobj".iter().copied());
            }
            let xref = input.len();
            if !reconstructed {
                input.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
                for number in 1..=5 {
                    let header = format!("{number} 0 obj");
                    let offset = input.windows(header.len()).position(|part| part == header.as_bytes()).unwrap();
                    input.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
                }
            }
            input.extend_from_slice(b"trailer\n<< /Size 6 /Root 1 0 R >>\n");
            if !reconstructed { input.extend_from_slice(format!("startxref\n{xref}\n").as_bytes()); }
            input.extend_from_slice(b"%%EOF\n");
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &input, &Default::default())).unwrap();
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions { cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default() });
            let reconstruction = if reconstructed { "WARNING: in.pdf: file is damaged\nWARNING: in.pdf: can't find startxref\nWARNING: in.pdf: Attempting to reconstruct cross-reference table\n" } else { "" };
            let pages = shell.exec("qpdf in.pdf --show-npages").unwrap();
            assert_eq!((pages.exit_code, pages.stdout.as_str()), (if reconstructed { 3 } else { 0 }, "1\n"));
            let index = shell.exec("qpdf in.pdf --show-xref").unwrap();
            assert!(index.stdout.contains("4/0: uncompressed; offset = 218\n"), "{reconstructed}/{later_stream}: {index:?}");
            for result in [&pages, &index] { assert_eq!(result.stderr, if reconstructed { format!("{reconstruction}qpdf: operation succeeded with warnings\n") } else { String::new() }); }
            let raw = shell.exec("qpdf in.pdf --show-object=4 --raw-stream-data").unwrap();
            assert_eq!(raw.exit_code, 3, "{reconstructed}/{later_stream}: {raw:?}");
            assert_eq!(stream_string_to_bytes(&raw.stdout), b"A\0\xff endstream ignored\r\nreal payload");
            let warning = "WARNING: in.pdf (object 4 0, offset 296): expected endobj\n";
            assert_eq!(raw.stderr, format!("{reconstruction}{warning}qpdf: operation succeeded with warnings\n"));
            assert!(!raw.used_typescript_bridge);
            let pages_json = shell.exec("qpdf in.pdf --json --json-key=pages").unwrap();
            assert_eq!((pages_json.exit_code, pages_json.stderr.as_str()), (3, raw.stderr.as_str()));
            let written = shell.exec("qpdf in.pdf --stream-data=uncompress out.pdf").unwrap();
            assert_eq!(written.exit_code, 3, "{reconstructed}/{later_stream}: {written:?}");
            assert!(written.stderr.contains(warning));
            let pages = shell.exec("qpdf out.pdf --show-pages").unwrap();
            let stream = pages.stdout.split("  content:\n").nth(1).unwrap().split_whitespace().next().unwrap();
            let reopened = shell.exec(&format!("qpdf out.pdf --show-object={stream} --raw-stream-data")).unwrap();
            assert_eq!((reopened.exit_code, reopened.stderr.as_str()), (0, ""));
            assert_eq!(reopened.stdout, raw.stdout);
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), input);
            if reconstructed && later_stream {
                // Native diagnostics follow content reference order and warn once per object.
                for (from, to) in [
                    (b"/Contents 4 0 R".as_slice(), b"/Contents [5 0 R 4 0 R 5 0 R]".as_slice()),
                    (b"Zendstream\nendobj".as_slice(), b"Zendstream\n".as_slice()),
                ] {
                    let at = input.windows(from.len()).position(|part| part == from).unwrap();
                    input.splice(at..at + from.len(), to.iter().copied());
                }
                run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &input, &Default::default())).unwrap();
                let result = shell.exec("qpdf in.pdf --json --json-key=pages").unwrap();
                assert_eq!(result.exit_code, 3);
                assert_eq!(result.stderr, format!("{reconstruction}WARNING: in.pdf (object 5 0, offset 353): expected endobj\nWARNING: in.pdf (object 4 0, offset 310): expected endobj\nqpdf: operation succeeded with warnings\n"));
                assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), input);
            }
        }
    }
}

#[test]
fn qpdf_reconstruction_defers_unrelated_stream_length_warnings() {
    use mcp_protocol_rust::json::{self, Value};
    use safe_bash_rust::commands::archive::base64_decode;
    let fs = Arc::new(MemoryVfs::new());
    let mut sh = Shell::new(Arc::new(fs.fuse()), ShellOptions {
        mode: BackendMode::NativeOnly,
        ..Default::default()
    });
    let fixtures = json::parse(include_bytes!("../fixtures/stream-recovery.json"), Default::default()).unwrap();
    let Value::String(pdf) = fixtures.get("cases").unwrap().get("reconstructed").unwrap().get("pdf").unwrap() else { panic!() };
    let bytes = base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", &bytes, &Default::default())).unwrap();
    // Native QPDF 12.4.2 reconstructs the index without inspecting page content.
    let warning = "WARNING: in: file is damaged\nWARNING: in: can't find startxref\nWARNING: in: Attempting to reconstruct cross-reference table\nqpdf: operation succeeded with warnings\n";
    for (mode, stdout) in [
        ("--show-npages", "1\n"),
        ("--show-xref", "1/0: uncompressed; offset = 9\n2/0: uncompressed; offset = 58\n3/0: uncompressed; offset = 115\n4/0: uncompressed; offset = 218\n5/0: uncompressed; offset = 270\n"),
        ("--show-object=1", "<< /Pages 2 0 R /Type /Catalog >>\n"),
    ] {
        let result = sh.exec(&format!("qpdf in {mode}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (3, warning), "{mode}");
        assert_eq!(result.stdout, stdout, "{mode}");
    }
    let result = sh.exec("qpdf in --show-object=4 --raw-stream-data").unwrap();
    assert_eq!((result.exit_code, result.stdout.as_str()), (3, "q Q\n"));
    assert!(result.stderr.contains("Recovered stream length at byte offset 249"));
    assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(), bytes);
}

#[test]
fn qpdf_warns_on_xref_reconstruction_but_does_not_decode_inspection_streams() {
    let fs = Arc::new(MemoryVfs::new());
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for xref in [false, true] {
        let (bytes, _) = document("/Length 6", "/Filter /FlateDecode", xref, "ABCDEF\n");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        let result = sh
            .exec("qpdf in --show-object=4 --raw-stream-data")
            .unwrap();
        assert_eq!(result.stdout, "ABCDEF");
        assert_eq!(result.exit_code, if xref { 0 } else { 3 });
        assert_eq!(
            result.stderr,
            if xref {
                ""
            } else {
                "WARNING: in: file is damaged\nWARNING: in (offset 276): xref not found\nWARNING: in: Attempting to reconstruct cross-reference table\nqpdf: operation succeeded with warnings\n"
            }
        );
    }
}

#[test]
fn qpdf_reports_missing_page_tree_without_recovery_success_warnings() {
    let fs = Arc::new(MemoryVfs::new());
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for bytes in [
        &b"prefix\n%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n"[..],
        &b"%PDF-1.7\n12 0 obj << /Title (no catalog) >> endobj\ntrailer << /Root 12 0 R >>"[..],
        &b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 12 0 R >> endobj\n%%EOF\n"[..],
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            bytes,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"original",
            &Default::default(),
        ))
        .unwrap();
        for mode in [
            "--show-npages",
            "--show-xref",
            "--check",
            "--json --json-key=pages out",
            "out",
        ] {
            let result = sh.exec(&format!("qpdf in {mode}")).unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (2, ""),
                "{mode}: {result:?}"
            );
            assert!(
                result
                    .stderr
                    .ends_with("qpdf: in: unable to find page tree\n"),
                "{mode}: {}",
                result.stderr
            );
            assert!(!result.stderr.contains("operation succeeded"));
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                b"original"
            );
        }
        let result = sh
            .exec("cat in | qpdf - --json=1 --json-key=qpdf out")
            .unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str()), (2, ""));
        assert!(
            result
                .stderr
                .ends_with("qpdf: -: unable to find page tree\n")
        );
        assert!(!result.stderr.contains("operation succeeded"));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"original"
        );
    }
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        b"%PDF-1.7\n12 0 obj << /Title (no catalog) >> endobj\n",
        &Default::default(),
    ))
    .unwrap();
    let result = sh.exec("qpdf in --show-npages").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            2,
            "",
            "WARNING: in: file is damaged\nWARNING: in: can't find startxref\nWARNING: in: Attempting to reconstruct cross-reference table\nWARNING: in (object 12 0, offset 51): EOF after endobj\nqpdf: in: unable to find trailer dictionary while recovering damaged file\n"
        )
    );
}

#[test]
fn qpdf_empty_workflows_remain_valid_without_recovery() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let empty = shell.exec("qpdf --empty in.pdf").unwrap();
    assert_eq!(
        (
            empty.exit_code,
            empty.stdout.as_str(),
            empty.stderr.as_str()
        ),
        (0, "", "")
    );
    for command in [
        "qpdf in.pdf --show-npages",
        "qpdf in.pdf out.pdf",
        "qpdf out.pdf --show-npages",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            result.stdout,
            if command.ends_with("--show-npages") {
                "0\n"
            } else {
                ""
            }
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn qpdf_empty_recovery_is_fatal_and_preserves_existing_output() {
    use mcp_protocol_rust::json::{self, Value};
    use safe_bash_rust::commands::archive::base64_decode;
    let Value::Array(fixtures) = json::parse(
        include_bytes!("../fixtures/qpdf-selection-parity.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!()
    };
    let fixture = fixtures
        .iter()
        .find(|fixture| {
            fixture.get("name") == Some(&Value::String("zeroPages".encode_utf16().collect()))
        })
        .unwrap();
    let Some(Value::String(pdf)) = fixture.get("pdf") else {
        panic!()
    };
    let input = base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for mode in ["--show-npages", "out.pdf"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.pdf",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec(&format!("qpdf in.pdf {mode} --warning-exit-0"))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{mode}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(
            result.stderr.ends_with(
                "qpdf: in.pdf: unable to find any pages while recovering damaged file\n"
            )
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn qpdf_stream_recovery_preserves_line_endings_and_declared_lengths() {
    // Recorded with native QPDF 11.9.0: recovery includes LF, CRLF, and CR;
    // valid lengths select exactly that many bytes.
    for ending in ["\n", "\r\n", "\r"] {
        let content = format!("q Q{ending}");
        for length in [1, 3, content.len()] {
            let recovered = length == 1;
            let expected = if recovered {
                &content
            } else {
                &content[..length]
            };
            let (input, _) = document(&format!("/Length {length}"), "", true, &content);
            let fs = Arc::new(MemoryVfs::new());
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in.pdf",
                &input,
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
            for flags in ["", "--warning-exit-0"] {
                let status = if recovered && flags.is_empty() { 3 } else { 0 };
                for operation in [
                    "--show-object=4 --raw-stream-data",
                    "--stream-data=uncompress out.pdf",
                ] {
                    let command = format!("qpdf in.pdf {operation} {flags}");
                    let result = shell.exec(&command).unwrap();
                    assert!(!result.used_typescript_bridge);
                    assert_eq!(
                        result.exit_code, status,
                        "{ending:?}, length {length}, {command}: {}",
                        result.stderr
                    );
                    assert_eq!(
                        result.stderr.is_empty(),
                        !recovered,
                        "{command}: {}",
                        result.stderr
                    );
                    if operation.starts_with("--show-object") {
                        assert_eq!(
                            result.stdout, expected,
                            "{ending:?}, length {length}, {command}"
                        );
                        continue;
                    }
                    assert!(result.stdout.is_empty());
                    let pages = shell.exec("qpdf out.pdf --show-pages").unwrap();
                    assert_eq!((pages.exit_code, pages.stderr.as_str()), (0, ""));
                    let object = pages
                        .stdout
                        .split("content:\n")
                        .nth(1)
                        .unwrap()
                        .split_whitespace()
                        .next()
                        .unwrap();
                    let reopened = shell
                        .exec(&format!(
                            "qpdf out.pdf --show-object={object} --raw-stream-data"
                        ))
                        .unwrap();
                    assert_eq!(
                        (
                            reopened.exit_code,
                            reopened.stdout.as_str(),
                            reopened.stderr.as_str()
                        ),
                        (0, expected, ""),
                        "{ending:?}, length {length}, {command}"
                    );
                    let dictionary = shell
                        .exec(&format!("qpdf out.pdf --show-object={object}"))
                        .unwrap();
                    assert_eq!(
                        dictionary.stdout,
                        format!(
                            "Object is stream.  Dictionary:\n<< /Length {} >>\n",
                            expected.len()
                        )
                    );
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}

#[test]
fn qpdf_validates_ranges_before_recovering_content_streams() {
    use mcp_protocol_rust::json::{self, Value};
    use safe_bash_rust::commands::archive::base64_decode;
    // Native QPDF 12.4.2 rejects these ranges without inspecting /Contents.
    let fixture = json::parse(
        include_bytes!("../fixtures/stream-recovery.json"),
        Default::default(),
    )
    .unwrap();
    let Some(Value::String(pdf)) = fixture
        .get("cases")
        .and_then(|cases| cases.get("short"))
        .and_then(|case| case.get("pdf"))
    else {
        panic!("missing short-stream fixture")
    };
    let input =
        String::from_utf8(base64_decode(&String::from_utf16(pdf).unwrap()).unwrap()).unwrap();
    let offset = input.find("stream\n").unwrap() + "stream\n".len();
    for length in [1, 3, 4] {
        // Single-digit corrections preserve the strict xref offsets.
        let input = input
            .replace("/Length 1", &format!("/Length {length}"))
            .into_bytes();
        let fs = Arc::new(MemoryVfs::new());
        for path in [b"/in.pdf".as_slice(), b"/source.pdf"] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                &input,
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
        for flags in [
            "",
            "--warning-exit-0",
            "--no-warn",
            "--no-warn --warning-exit-0",
        ] {
            for (operation, context) in [
                ("--pages . 99 --", "in.pdf"),
                ("--pages source.pdf 99 --", "source.pdf"),
                ("--pages . 1 . 99 --", "in.pdf"),
                ("--overlay in.pdf --from=99 --", "overlay file in.pdf"),
                ("--underlay in.pdf --from=99 --", "underlay file in.pdf"),
                ("--overlay source.pdf --to=99 --", "overlay \"to\" pages"),
                (
                    "--underlay source.pdf --repeat=99 --",
                    "underlay file source.pdf",
                ),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out.pdf",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let command = format!("qpdf in.pdf {operation} out.pdf {flags}");
                let result = shell.exec(&command).unwrap();
                assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()),
                    (2, "", format!("qpdf: parsing numeric range for {context}: error at * in numeric range *99: number 99 out of range\n").as_str()),
                    "length {length}, {command}");
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                        .unwrap(),
                    b"KEEP"
                );
            }
            for operation in [
                "--pages . 1 --",
                "--overlay in.pdf --from=1 --",
                "--underlay in.pdf --from=1 --",
                "--pages . 1,1 -- --overlay in.pdf --to=2 --",
            ] {
                let command = format!("qpdf in.pdf {operation} out.pdf {flags}");
                let result = shell.exec(&command).unwrap();
                assert_eq!(
                    result.exit_code,
                    if length == 1 && !flags.contains("--warning-exit-0") {
                        3
                    } else {
                        0
                    },
                    "{command}: {}",
                    result.stderr
                );
                assert_eq!(
                    result.stderr,
                    if length == 1 && !flags.contains("--no-warn") {
                        format!(
                            "WARNING: in.pdf: Recovered stream length at byte offset {offset}\nqpdf: operation succeeded with warnings; resulting file may have some problems\n"
                        )
                    } else {
                        String::new()
                    },
                    "{command}"
                );
                assert!(result.stdout.is_empty());
                assert!(!result.used_typescript_bridge);
            }
        }
        for path in [b"/in.pdf".as_slice(), b"/source.pdf"] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                input
            );
        }
    }
}

#[test]
fn qpdf_suppressed_recovery_announces_only_successful_backups() {
    for length in ["/Length 2", "/Length 7"] {
        for operation in ["", "--pages . 2 --"] {
            for status_flag in ["", "--warning-exit-0"] {
                let (input, _) = document(length, "", true, "ABCDEF\n");
                let fs = Arc::new(MemoryVfs::new());
                for (path, bytes) in [
                    (b"/in.pdf".as_slice(), input.as_slice()),
                    (b"/in.pdf.~qpdf-orig", b"old backup"),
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
                let command =
                    format!("qpdf in.pdf --replace-input --no-warn {status_flag} {operation}");
                let result = shell.exec(&command).unwrap();
                assert!(!result.used_typescript_bridge);
                assert!(result.stdout.is_empty());
                let warned = length == "/Length 2";
                let backup = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf.~qpdf-orig",
                    &Default::default(),
                ))
                .unwrap();
                if operation.is_empty() {
                    assert_eq!(
                        result.exit_code,
                        if warned && status_flag.is_empty() {
                            3
                        } else {
                            0
                        },
                        "{command}"
                    );
                    // Recorded QPDF 12.4.3 behavior: --no-warn keeps this notice.
                    assert_eq!(
                        result.stderr,
                        if warned {
                            "qpdf: there are warnings; original file kept in in.pdf.~qpdf-orig\n"
                        } else {
                            ""
                        },
                        "{command}"
                    );
                    assert_eq!(
                        backup,
                        if warned {
                            input.as_slice()
                        } else {
                            b"old backup"
                        }
                    );
                    let check = shell.exec("qpdf in.pdf --check").unwrap();
                    assert_eq!((check.exit_code, check.stderr.as_str()), (0, ""));
                } else {
                    assert_eq!(result.exit_code, 2, "{command}: {}", result.stderr);
                    assert!(!result.stderr.contains("original file kept"));
                    assert_eq!(backup, b"old backup");
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/in.pdf",
                            &Default::default(),
                        ))
                        .unwrap(),
                        input
                    );
                }
            }
        }
    }
}
