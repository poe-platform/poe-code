use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const INPUT: &[u8] =
    include_bytes!("../../safe-bash-command-pdftotext/src/fixtures/html-encoding.pdf");

#[test]
fn saved_html_and_xml_match_poppler_output_encodings() {
    for (encoding, charset, text) in [
        ("UTF-8", "UTF-8", "café résumé €"),
        ("Latin1", "ISO-8859-1", "café résumé "),
        ("ASCII7", "ASCII7", "cafe resume "),
    ] {
        for flags in [
            vec!["-noframes"],
            vec!["-xml"],
            vec![],
            vec!["-c"],
            vec!["-s"],
        ] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/input.pdf",
                INPUT,
                &Default::default(),
            ))
            .unwrap();
            let args = flags
                .iter()
                .copied()
                .chain(["-i", "-enc", encoding, "/input.pdf", "/out"])
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let budget = ExecutionBudget::default();
            let result = try_run_archive_command(
                "pdftohtml",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{encoding} {flags:?}: {result:?}");
            assert!(result.stdout.is_empty());
            assert!(result.stderr.is_empty(), "{result:?}");
            let paths = match flags.as_slice() {
                ["-xml"] => vec!["/out.xml"],
                ["-noframes"] => vec!["/out.html"],
                ["-c"] => vec!["/out-1.html", "/out.html", "/out_ind.html"],
                ["-s"] => vec!["/out-html.html", "/outs.html"],
                _ => vec!["/outs.html", "/out.html", "/out_ind.html"],
            };
            for (index, path) in paths.iter().enumerate() {
                let bytes =
                    run_fuse_future(read_fuse_file(&fuse, path.as_bytes(), &Default::default()))
                        .unwrap();
                let output = if encoding == "Latin1" {
                    bytes.iter().copied().map(char::from).collect::<String>()
                } else {
                    if encoding == "ASCII7" {
                        assert!(bytes.is_ascii());
                    }
                    String::from_utf8(bytes).unwrap()
                };
                let declaration = output.to_ascii_lowercase();
                let charset = charset.to_ascii_lowercase();
                assert!(
                    declaration.contains(&format!("encoding=\"{charset}\""))
                        || declaration.contains(&format!("charset={charset}"))
                        || declaration.contains(&format!("charset=\"{charset}\"")),
                    "{path}: {output}"
                );
                if index == 0 {
                    assert!(output.contains(text), "{encoding}: {output}");
                    assert_eq!(output.contains('€'), encoding == "UTF-8");
                    assert!(output.contains("&amp; &lt; &gt;"), "{output}");
                    if flags == ["-xml"] {
                        assert!(output.contains("height=\"240\" width=\"450\""), "{output}");
                        assert!(
                            output.contains(
                                "<text top=\"75\" left=\"30\" width=\"189\" height=\"19\""
                            ),
                            "{output}"
                        );
                    } else {
                        let title = if encoding == "ASCII7" {
                            "Resume"
                        } else {
                            "Résumé"
                        };
                        assert!(
                            output.contains(&format!(
                                "<title>{title} &amp; &lt;Guide&gt; &quot;Q&quot;</title>"
                            )),
                            "{output}"
                        );
                        let author = if encoding == "ASCII7" { "Andre" } else { "André" };
                        assert!(
                            output.contains(&format!("<meta name=\"author\" content=\"{author} &amp; &quot;A&quot;\"/>")),
                            "{output}"
                        );
                    }
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
                INPUT
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn encoded_output_limits_and_invalid_encoding_preserve_destination() {
    for encoding in ["Latin1", "ASCII7"] {
        for flags in [vec!["-noframes"], vec!["-xml"]] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            let path = if flags == ["-xml"] {
                b"/out.xml".as_slice()
            } else {
                b"/out.html"
            };
            run_fuse_future(write_fuse_file(
                &fuse,
                b"/input.pdf",
                INPUT,
                &Default::default(),
            ))
            .unwrap();
            let args = flags
                .iter()
                .copied()
                .chain(["-i", "-enc", encoding, "/input.pdf", "/out"])
                .map(str::to_owned)
                .collect::<Vec<_>>();
            let result = try_run_archive_command(
                "pdftohtml",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &ExecutionBudget::default(),
            )
            .unwrap();
            assert!(result.stderr.is_empty(), "{result:?}");
            let expected =
                run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap();
            for limit in [expected.len() - 1, expected.len()] {
                run_fuse_future(write_fuse_file(&fuse, path, b"KEEP", &Default::default()))
                    .unwrap();
                let budget = ExecutionBudget::new(
                    ShellLimits {
                        max_output_bytes: limit,
                        ..Default::default()
                    },
                    None,
                );
                let result = try_run_archive_command(
                    "pdftohtml",
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fuse,
                    &budget,
                )
                .unwrap();
                let output =
                    run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap();
                if limit < expected.len() {
                    assert!(
                        result.stderr.contains("Couldn't open html file"),
                        "{result:?}"
                    );
                    assert!(budget.check_exceeded().is_err());
                    assert_eq!(output, b"KEEP");
                } else {
                    assert!(result.stderr.is_empty(), "{result:?}");
                    assert_eq!(output, expected);
                }
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
            }
            let mut args = args;
            let index = args.iter().position(|arg| arg == "-enc").unwrap() + 1;
            args[index] = "UTF-16".into();
            let before = fs.export_entries().unwrap();
            let result = try_run_archive_command(
                "pdftohtml",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &ExecutionBudget::default(),
            )
            .unwrap();
            assert_eq!(result.exit_code, 99);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}

#[test]
fn encoding_substitutions_are_escaped_and_stdout_keeps_bytes() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    let input = "%PDF-1.4\n%%PAGE%%\n‹tag› & “quote” café €\n%%EOF\n";
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        input.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    for mode in ["-noframes", "-xml"] {
        let args = ["-i", mode, "-enc", "Latin1", "/input.pdf", "/out"].map(str::to_owned);
        let result = try_run_archive_command(
            "pdftohtml",
            &args,
            "",
            "/",
            &Default::default(),
            &fuse,
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.is_empty(), "{result:?}");
        let path = if mode == "-xml" {
            b"/out.xml".as_slice()
        } else {
            b"/out.html"
        };
        let bytes = run_fuse_future(read_fuse_file(&fuse, path, &Default::default())).unwrap();
        let text = bytes.iter().copied().map(char::from).collect::<String>();
        assert!(
            text.contains("&lt;tag&gt; &amp; &quot;quote&quot; café"),
            "{text}"
        );
        assert!(!text.contains('€'));
        let mut args = args.to_vec();
        args.push("-stdout".into());
        let result = try_run_archive_command(
            "pdftohtml",
            &args,
            "",
            "/",
            &Default::default(),
            &fuse,
            &ExecutionBudget::default(),
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            bytes
        );
    }
}
