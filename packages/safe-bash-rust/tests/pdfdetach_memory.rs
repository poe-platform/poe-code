use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, Shell, ShellLimits, commands::archive::try_run_archive_command,
};

// Supplied 5,339-byte PDF, independently verified with Poppler and pypdf.
// SHA-256: 9bdd7ebf52c467674b89b970fd9578fe2c905975065fc5d744d4c0a843787f32
const INPUT: &[u8] = include_bytes!("fixtures/flate-recovery/attachment-good.pdf");
const SMALL: &[u8] = b"SMALL ATTACHMENT\n";
const LIST: &str = "2 embedded files\n1: large.bin\n2: small.txt\n";

#[test]
fn pdfdetach_honors_shared_memory_before_reporting_or_replacing_files() {
    let input = INPUT;
    for list in [true, false] {
        for (maximum, held, succeeds) in [
            (0, 0, false),
            (1, 0, false),
            (4096, 0, false),
            (8_388_608, 8_388_608, false),
            (8_388_608, 8_388_607, false),
            (5_000_000, 512, true),
            (9_000_000, 512, true),
        ] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/saved", b"KEEP")] {
                run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
            }
            let budget = ExecutionBudget::new(
                ShellLimits {
                    max_memory_bytes: maximum,
                    ..Default::default()
                },
                None,
            );
            let parent = budget.alloc_guard.scope();
            parent.reserve(held).unwrap();
            let args = if list {
                vec!["-list", "/in.pdf"]
            } else {
                vec!["-savefile", "small.txt", "-o", "/saved", "/in.pdf"]
            };
            let result = try_run_archive_command(
                "pdfdetach",
                &args.into_iter().map(String::from).collect::<Vec<_>>(),
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(
                result.exit_code == 0,
                succeeds,
                "list={list}, max={maximum}, held={held}: {result:?}"
            );
            if succeeds {
                assert_eq!(result.stdout, if list { LIST } else { "" });
                assert!(result.stderr.is_empty(), "{result:?}");
                assert!(budget.check_exceeded().is_ok());
            } else {
                assert!(result.stdout.is_empty());
                let expected = ShellLimits::limit_error("maxMemoryBytes", maximum);
                assert!(result.stderr.contains(&expected), "{result:?}");
                assert_eq!(budget.check_exceeded().unwrap_err(), expected);
            }
            assert_eq!(budget.alloc_guard.current_bytes(), held);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
                input
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/saved", &Default::default())).unwrap(),
                if succeeds && !list { SMALL } else { b"KEEP" }
            );
            drop(parent);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}

#[test]
fn pdfdetach_preserves_resource_failures_and_real_input_diagnostics() {
    for (input, selection, limits, cancelled, diagnostic) in [
        (
            INPUT,
            "large.bin",
            ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
            false,
            "maxMemoryBytes",
        ),
        (
            INPUT,
            "small.txt",
            ShellLimits {
                max_pdf_parser_tokens: 1,
                ..Default::default()
            },
            false,
            "token limit",
        ),
        (
            INPUT,
            "small.txt",
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            false,
            "maxInputBytes",
        ),
        (
            INPUT,
            "small.txt",
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            false,
            "output byte limit",
        ),
        (
            INPUT,
            "small.txt",
            ShellLimits::default(),
            true,
            "Execution aborted",
        ),
        (
            INPUT,
            "missing.txt",
            ShellLimits::default(),
            false,
            "Invalid file name",
        ),
        (
            b"not a PDF",
            "small.txt",
            ShellLimits::default(),
            false,
            "Invalid PDF header",
        ),
        (
            b"%PDF-1.7\n%%EOF\n",
            "small.txt",
            ShellLimits::default(),
            false,
            "PDF Error",
        ),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/saved", b"KEEP")] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let before = fs.export_entries().unwrap();
        let budget = ExecutionBudget::new(limits, None);
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "pdfdetach",
            &["-savefile", selection, "-o", "/saved", "/in.pdf"].map(String::from),
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{diagnostic}: {result:?}");
        assert!(result.stdout.is_empty());
        assert!(
            result.stderr.contains(diagnostic),
            "{diagnostic}: {result:?}"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn native_shell_propagates_pdfdetach_memory_limits_for_files_and_stdin() {
    for source in ["/in.pdf", "- < /in.pdf"] {
        for (selection, maximum) in [
            ("-list", 4096),
            ("-savefile small.txt -o /saved", 4096),
            ("-savefile large.bin -o /saved", 65536),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            for (path, bytes) in [(b"/in.pdf".as_slice(), INPUT), (b"/saved", b"KEEP")] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let before = fs.export_entries().unwrap();
            shell.set_limits(ShellLimits {
                max_memory_bytes: maximum,
                ..Default::default()
            });
            let error = shell
                .exec(&format!("pdfdetach {selection} {source}"))
                .unwrap_err();
            assert_eq!(error, ShellLimits::limit_error("maxMemoryBytes", maximum));
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}
