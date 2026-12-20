use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const PDF: &[u8] = include_bytes!("fixtures/pdftotext-fixed.pdf");
const FIXED6: &str = "   LEFT              RIGHT\n\n   CODE              VALUE\n\x0c";
const FIXED12: &str = "  LEFT     RIGHT\n\n  CODE     VALUE\n\x0c";

#[test]
fn fixed_pitch_matches_recorded_poppler_layout() {
    // Poppler 24: Courier 12, columns x=18/126, baselines y=108/84.
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        PDF,
        &Default::default(),
    ))
    .unwrap();
    for (flags, expected) in [
        ("", "LEFT\n\nRIGHT\n\nCODE\n\nVALUE\n\n\x0c"),
        ("-fixed 6", FIXED6),
        ("-fixed 12", FIXED12),
        ("-layout -fixed 6", FIXED6),
        ("-fixed 12 -layout", FIXED12),
    ] {
        for destination in ["-", "/output.txt"] {
            let mut args: Vec<String> = flags.split_whitespace().map(str::to_owned).collect();
            args.extend(["/input.pdf".into(), destination.into()]);
            let budget = ExecutionBudget::default();
            let result = try_run_archive_command(
                "pdftotext",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{flags}: {result:?}");
            assert!(result.stderr.is_empty(), "{result:?}");
            let output = if destination == "-" {
                result.stdout.into_bytes()
            } else {
                assert!(result.stdout.is_empty());
                run_fuse_future(read_fuse_file(&fuse, b"/output.txt", &Default::default())).unwrap()
            };
            assert_eq!(output, expected.as_bytes(), "{flags}/{destination}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
        PDF
    );
}

#[test]
fn fixed_spacing_obeys_limits_before_replacing_output() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        PDF,
        &Default::default(),
    ))
    .unwrap();
    for (pitch, output_limit, cancelled, success) in [
        ("6", FIXED6.len(), false, true),
        ("6", FIXED6.len() - 1, false, false),
        ("0.000000000001", 1024, false, false),
        ("6", 1024, true, false),
    ] {
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/output.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_output_bytes: output_limit,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let args = ["-fixed", pitch, "/input.pdf", "/output.txt"].map(str::to_owned);
        let result = try_run_archive_command(
            "pdftotext",
            &args,
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        assert_eq!(
            result.exit_code == 0,
            success,
            "{pitch}/{output_limit}/{cancelled}: {result:?}"
        );
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/output.txt", &Default::default())).unwrap(),
            if success { FIXED6.as_bytes() } else { b"KEEP" }
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn fixed_pitch_positions_words_within_one_line() {
    // Move the second column closer without changing stream lengths or xref offsets.
    let mut input = PDF.to_vec();
    for offset in 0..input.len() - 3 {
        if &input[offset..offset + 4] == b"126 " {
            input[offset..offset + 3].copy_from_slice(b"060");
        }
    }
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/input.pdf",
        &input,
        &Default::default(),
    ))
    .unwrap();
    let result = try_run_archive_command(
        "pdftotext",
        &["-fixed", "6", "/input.pdf", "-"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fuse,
        &ExecutionBudget::default(),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "   LEFT   RIGHT\n\n   CODE   VALUE\n\x0c");
}
