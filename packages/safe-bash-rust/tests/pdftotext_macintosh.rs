use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const INPUTS: [&[u8]; 2] = [
    include_bytes!("fixtures/macintosh-format0.pdf"),
    include_bytes!("fixtures/macintosh-format6.pdf"),
];

#[test]
fn symbolic_macintosh_cmaps_preserve_text_and_geometry() {
    // The pair embeds the same symbolic TrueType subset, widths and ToUnicode.
    // Only the cmap representation differs: format 0 versus format 6 with
    // firstCode 33, entryCount 55. Recorded Poppler 24.02 output is b"Imp\n".
    let mut bounds = Vec::new();
    for input in INPUTS {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/input.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        for mode in ["-layout", "-bbox"] {
            let budget = ExecutionBudget::default();
            let result = try_run_archive_command(
                "pdftotext",
                &[mode, "-nopgbrk", "/input.pdf", "/out.txt"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stderr.is_empty(), "{}", result.stderr);
            let output =
                run_fuse_future(read_fuse_file(&fuse, b"/out.txt", &Default::default())).unwrap();
            if mode == "-layout" {
                assert_eq!(output, b"Imp\n");
            } else {
                assert!(String::from_utf8_lossy(&output).contains(">Imp</word>"));
                bounds.push(output);
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
                input
            );
        }
    }
    assert_eq!(bounds[0], bounds[1]);
}

#[test]
fn symbolic_macintosh_invalid_cmap_and_limits_preserve_destination_and_release_memory() {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    // Same format-6 PDF, with its cmap subtable length reduced to 10 while
    // entryCount remains 55. Stream length and PDF xref offsets are rebuilt.
    let truncated = include_bytes!("fixtures/macintosh-format6-truncated.pdf").as_slice();
    for (input, input_limit, output_limit, memory_limit, cancelled) in [
        (INPUTS[1], 8, 1024, 64 * 1024 * 1024, false),
        (INPUTS[1], 2 * 1024 * 1024, 1, 64 * 1024 * 1024, false),
        (INPUTS[1], 2 * 1024 * 1024, 1024, 1024, false),
        (INPUTS[1], 2 * 1024 * 1024, 1024, 64 * 1024 * 1024, true),
        (truncated, 2 * 1024 * 1024, 1024, 64 * 1024 * 1024, false),
    ] {
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/input.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/out.txt",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: input_limit,
                max_output_bytes: output_limit,
                max_memory_bytes: memory_limit,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "pdftotext",
            &["-layout", "-nopgbrk", "/input.pdf", "/out.txt"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/out.txt", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
