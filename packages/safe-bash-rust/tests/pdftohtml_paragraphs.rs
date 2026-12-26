use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const INPUT: &[u8] = include_bytes!("fixtures/pdftohtml-paragraphs.pdf");

#[test]
fn paragraph_merging_preserves_columns_fonts_colors_and_line_gaps() {
    let original = b"q 0 0 0 rg BT /F1 12 Tf 0 Tr 1 0 0 1 10 68 Tm (Line two)";
    for replacement in [
        "q 0 0 0 rg BT /F1 12 Tf 0 Tr 1 0 0 1 50 68 Tm (Line two)",
        "q 0 0 0 rg BT /F1 13 Tf 0 Tr 1 0 0 1 10 68 Tm (Line two)",
        "q 0 0 1 rg BT /F1 12 Tf 0 Tr 1 0 0 1 10 68 Tm (Line two)",
        "q 0 0 0 rg BT /F1 12 Tf 0 Tr 1 0 0 1 10 60 Tm (Line two)",
        "q 0 0 0 rg BT /F1 12 Tf 0 Tr 1 0 0 1 10 75 Tm (Line two)",
    ] {
        // Equal-length substitutions preserve the original stream lengths/xref.
        let mut input = INPUT.to_vec();
        let at = input
            .windows(original.len())
            .position(|bytes| bytes == original)
            .unwrap();
        input[at..at + original.len()].copy_from_slice(replacement.as_bytes());
        let (mut shell, fs) = safe_bash_rust::Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("pdftohtml -q -i -s -stdout /input.pdf").unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert!(!result.used_typescript_bridge);
        assert!(result.stdout.contains(">Line one</p>"), "{}", result.stdout);
        assert!(result.stdout.contains("Line two</p>"), "{}", result.stdout);
        assert!(!result.stdout.contains("line-height:"), "{}", result.stdout);
    }
}

#[test]
fn positioned_paragraphs_merge_unless_nomerge_or_xml() {
    // Recorded Poppler 26.12: Courier 12 at (10,80) and (10,68), zoom 1.5.
    // Default: one paragraph at (15,229), BR, line-height 18; -nomerge: tops 229/247.
    for mode in ["-s", "-c", "-xml"] {
        for no_merge in [false, true] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            let output = if mode == "-xml" {
                "/report.xml"
            } else {
                "/report.html"
            };
            for (path, bytes) in [
                ("/input.pdf", INPUT),
                ("/keep", b"KEEP"),
                (output, b"SENTINEL"),
            ] {
                run_fuse_future(write_fuse_file(
                    &fuse,
                    path.as_bytes(),
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_output_bytes: 2 * 1024 * 1024,
                    max_memory_bytes: 64 * 1024 * 1024,
                    ..Default::default()
                },
                None,
            );
            let mut args = vec!["-q", "-i", mode, "-noframes"];
            if no_merge {
                args.push("-nomerge");
            }
            args.extend(["/input.pdf", "/report"]);
            let result = try_run_archive_command(
                "pdftohtml",
                &args.into_iter().map(String::from).collect::<Vec<_>>(),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", "")
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let read = |path: &str| {
                run_fuse_future(read_fuse_file(&fuse, path.as_bytes(), &Default::default()))
                    .unwrap()
            };
            assert_eq!(read("/input.pdf"), INPUT);
            assert_eq!(read("/keep"), b"KEEP");
            let html = String::from_utf8(read(output)).unwrap();
            if mode == "-xml" {
                assert!(html.contains("top=\"229\" left=\"15\" width=\"86\" height=\"14\" font=\"0\">Line one</text>"), "{html}");
                assert!(html.contains("top=\"247\" left=\"15\" width=\"86\" height=\"14\" font=\"0\">Line two</text>"), "{html}");
                assert!(!html.contains("<br/>"));
            } else {
                assert!(
                    html.contains(".ft00{font-size:18px;font-family:\"Courier\";color:#000000;}"),
                    "{html}"
                );
                let lines: Vec<_> = html
                    .lines()
                    .filter(|line| line.contains("Line one") || line.contains("Line two"))
                    .collect();
                assert!(lines[0].contains("top:229px;left:15px;"));
                if no_merge {
                    assert_eq!(lines.len(), 2);
                    assert!(lines[0].ends_with(">Line one</p>"));
                    assert!(lines[1].contains("top:247px;left:15px;"));
                    assert!(lines[1].ends_with(">Line two</p>"));
                    assert!(!html.contains("line-height:"));
                } else {
                    assert_eq!(lines.len(), 1, "{html}");
                    assert!(lines[0].contains("line-height:18px;"));
                    assert!(lines[0].ends_with(">Line one<br/>Line two</p>"));
                }
            }
        }
    }
}
