use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn fixed_columns_match_recorded_poppler_output() {
    let input = include_bytes!("../../pdf-ast/src/fixtures/fixed-columns.pdf");
    // Recorded Poppler 26.12 output, including the same-input controls.
    for (flags, expected) in [
        (
            "-fixed 12",
            "  ColAColB\n\n  Left2\n      Right2\n\n\n\n  A<&>\"Z\n\x0c",
        ),
        (
            "-fixed 3",
            "       ColA            ColB\n\n       Left2           Right2\n\n\n\n       A<&>\"Z\n\x0c",
        ),
        (
            "-layout",
            "ColA     ColB\n\nLeft2    Right2\n\n\n\nA<&>\"Z\n\x0c",
        ),
        ("", "ColA\n\nColB\n\nLeft2\n\nRight2\n\nA<&>\"Z\n\n\x0c"),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        for (path, bytes) in [
            (b"/input.pdf".as_slice(), input.as_slice()),
            (b"/out.txt", b"KEEP"),
            (b"/control", b"UNCHANGED"),
        ] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let budget = ExecutionBudget::default();
        let mut args: Vec<_> = ["-f", "1", "-l", "1"].map(str::to_owned).into();
        args.extend(flags.split_whitespace().map(str::to_owned));
        args.extend(["/input.pdf".into(), "/out.txt".into()]);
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
        assert!(result.stdout.is_empty(), "{result:?}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/out.txt", &Default::default())).unwrap(),
            expected.as_bytes(),
            "{flags}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/control", &Default::default())).unwrap(),
            b"UNCHANGED"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
