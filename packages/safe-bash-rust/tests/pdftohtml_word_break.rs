use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

// Poppler 24.02.0: Courier 12, LEFT at x=18 and RIGHT at x=50 on
// baseline y=36. The 3.2-point gap contains no literal space.
#[test]
fn word_break_threshold_changes_spacing_without_changing_geometry() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        include_bytes!("fixtures/pdftohtml-word-break.pdf"),
        &Default::default(),
    ))
    .unwrap();
    for (threshold, text) in [
        ("", "LEFT RIGHT"),
        ("-wbt 10", "LEFT RIGHT"),
        ("-wbt 100", "LEFTRIGHT"),
        ("-wbt 35.5", "LEFTRIGHT"),
    ] {
        for mode in ["-xml", "", "-c"] {
            let result = shell
                .exec(&format!(
                    "pdftohtml {mode} -stdout -i -zoom 1 {threshold} /input.pdf"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{mode} {threshold}: {result:?}");
            assert!(!result.used_typescript_bridge);
            let output = result.stdout;
            if mode == "-xml" {
                assert!(output.contains("height=\"72\" width=\"144\""), "{output}");
                assert!(
                    output.contains(
                        "<fontspec id=\"0\" size=\"12\" family=\"Courier\" color=\"#000000\"/>"
                    ),
                    "{output}"
                );
                assert!(output.contains(&format!("<text top=\"28\" left=\"18\" width=\"68\" height=\"9\" font=\"0\">{text}</text>")), "{output}");
                assert_eq!(output.matches("<text ").count(), 1);
            } else if mode == "-c" {
                assert!(output.contains("top:28px;left:18px;"), "{output}");
                assert!(output.contains(&format!(">{text}</p>")), "{output}");
            } else {
                assert!(output.contains(&format!("{text}<br/>")), "{output}");
            }
        }
    }
}

#[test]
fn word_break_threshold_preserves_literal_spaces() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let mut input = include_bytes!("fixtures/pdftohtml-word-break.pdf").to_vec();
    let offset = input
        .windows(6)
        .position(|bytes| bytes == b"(LEFT)")
        .unwrap();
    input[offset..offset + 6].copy_from_slice(b"(L FT)");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec("pdftohtml -xml -stdout -i -zoom 1 -wbt 100 /input.pdf")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.contains(">L FTRIGHT</text>"), "{result:?}");
}

#[test]
fn invalid_word_break_threshold_fails_before_reading_or_writing_files() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out.xml",
        b"KEEP",
        &Default::default(),
    ))
    .unwrap();
    for value in ["bad", "NaN", "inf", "1e999"] {
        let result = shell
            .exec(&format!(
                "pdftohtml -xml -wbt {value} /missing.pdf /out.xml"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 99, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "Command Line Error: Invalid word break threshold\n"
        );
    }
    let result = shell.exec("pdftohtml -wbt").unwrap();
    assert_eq!(result.exit_code, 99, "{result:?}");
    assert_eq!(
        result.stderr,
        "Command Line Error: Invalid word break threshold\n"
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.xml", &Default::default())).unwrap(),
        b"KEEP"
    );
}
