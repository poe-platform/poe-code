use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, Shell, ShellLimits, commands::archive::try_run_archive_command,
};

const INTACT: &[u8] = include_bytes!("fixtures/flate-recovery/attachment-good.pdf");
const RECOVERED: &[u8] = include_bytes!("fixtures/flate-recovery/attachment-no-checksum.pdf");
// Independently inflated with Python zlib; SHA-256:
// 1373193837c469fc308d080ad5f65594154a235e3609aaf6cb931222fe180ccc
const PAYLOAD: &[u8] = include_bytes!("fixtures/flate-recovery/attachment.bin");
const WARNING: &str =
    "Syntax Warning: Recovered complete Flate stream with missing zlib checksum\n";

#[test]
fn public_attachment_reads_recover_exact_bytes_with_one_diagnostic() {
    for (input, warning) in [(INTACT, ""), (RECOVERED, WARNING)] {
        for selection in ["-savefile large.bin", "-save 1", "-saveall"] {
            for fits in [false, true] {
                let (mut shell, fs) = Shell::with_memory_fs();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    input,
                    &Default::default(),
                ))
                .unwrap();
                for path in [b"/large.bin".as_slice(), b"/small.txt"] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path,
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let before = shell.exec("find / -type f").unwrap().stdout;
                shell.set_limits(ShellLimits {
                    max_output_bytes: PAYLOAD.len()
                        + warning.len()
                        + if selection == "-saveall" {
                            b"SMALL ATTACHMENT\n".len()
                        } else {
                            0
                        }
                        - usize::from(!fits),
                    ..Default::default()
                });
                let result = shell
                    .exec(&format!("pdfdetach {selection} -o / /in.pdf"))
                    .unwrap();
                assert_eq!(result.exit_code == 0, fits, "{selection}: {result:?}");
                assert!(!result.used_typescript_bridge);
                if fits {
                    assert_eq!(result.stderr, warning);
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/large.bin",
                        &Default::default()
                    ))
                    .unwrap(),
                    if fits { PAYLOAD } else { b"KEEP" },
                );
                if selection == "-saveall" {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/small.txt",
                            &Default::default()
                        ))
                        .unwrap(),
                        if fits {
                            b"SMALL ATTACHMENT\n".as_slice()
                        } else {
                            b"KEEP"
                        },
                    );
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input,
                );
                shell.set_limits(Default::default());
                assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
            }
        }
    }
}

#[test]
fn corrupt_attachment_streams_and_strict_rewrites_preserve_outputs() {
    let marker = b"/Filter /FlateDecode\n";
    let filter = INTACT
        .windows(marker.len())
        .position(|v| v == marker)
        .unwrap();
    let start = filter
        + INTACT[filter..]
            .windows(7)
            .position(|v| v == b"stream\n")
            .unwrap()
        + 7;
    let end = start
        + INTACT[start..]
            .windows(10)
            .position(|v| v == b"\nendstream")
            .unwrap();
    let mut wrong_checksum = INTACT.to_vec();
    wrong_checksum[end - 1] ^= 1;
    let mut malformed = INTACT.to_vec();
    malformed[start + 2] = 7; // Reserved DEFLATE block type.
    let mut incomplete = INTACT.to_vec();
    incomplete[start + 2] = 0; // Nonfinal stored block, without a following block.
    for (input, command) in [
        (
            wrong_checksum.as_slice(),
            "pdfdetach -savefile large.bin -o /saved /in.pdf",
        ),
        (
            malformed.as_slice(),
            "pdfdetach -savefile large.bin -o /saved /in.pdf",
        ),
        (
            incomplete.as_slice(),
            "pdfdetach -savefile large.bin -o /saved /in.pdf",
        ),
        (RECOVERED, "qpdf /in.pdf --stream-data=uncompress /saved"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/saved", b"KEEP")] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let before = shell.exec("find / -type f").unwrap().stdout;
        let result = shell.exec(command).unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(!result.stderr.is_empty());
        assert!(!result.stderr.contains(WARNING));
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/saved", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            input
        );
        assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
    }
}

#[test]
fn recovery_obeys_caller_limits_before_output_and_releases_allocations() {
    for (limits, cancelled, succeeds) in [
        (
            ShellLimits {
                max_memory_bytes: 4 * 1024 * 1024,
                ..Default::default()
            },
            false,
            true,
        ),
        (
            ShellLimits {
                max_memory_bytes: 65536,
                ..Default::default()
            },
            false,
            false,
        ),
        (
            ShellLimits {
                max_input_bytes: RECOVERED.len() - 1,
                ..Default::default()
            },
            false,
            false,
        ),
        (
            ShellLimits {
                max_pdf_parser_tokens: 1,
                ..Default::default()
            },
            false,
            false,
        ),
        (
            ShellLimits {
                max_output_bytes: PAYLOAD.len() + WARNING.len() - 1,
                ..Default::default()
            },
            false,
            false,
        ),
        (
            ShellLimits {
                max_output_bytes: PAYLOAD.len() + WARNING.len(),
                ..Default::default()
            },
            false,
            true,
        ),
        (ShellLimits::default(), true, false),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        for (path, bytes) in [(b"/in.pdf".as_slice(), RECOVERED), (b"/saved", b"KEEP")] {
            run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
        }
        let budget = ExecutionBudget::new(limits, None);
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "pdfdetach",
            &["-savefile", "large.bin", "-o", "/saved", "/in.pdf"].map(String::from),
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
            "{:?}: {result:?}",
            budget.limits
        );
        if succeeds {
            assert_eq!(result.stderr, WARNING);
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/saved", &Default::default())).unwrap(),
            if succeeds { PAYLOAD } else { b"KEEP" },
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
            RECOVERED
        );
    }
}

#[test]
fn listing_and_small_selection_skip_damaged_unselected_attachments() {
    let marker = b"/Filter /FlateDecode\n";
    let filter = INTACT.windows(marker.len()).position(|v| v == marker).unwrap();
    let start = filter + INTACT[filter..].windows(7).position(|v| v == b"stream\n").unwrap() + 7;
    let mut damaged = INTACT.to_vec();
    damaged[start + 2] = 7; // Reserved DEFLATE block type.
    for input in [INTACT, RECOVERED, damaged.as_slice()] {
        for selection in ["-list", "-savefile small.txt", "-save 2", "-saveall"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/small.txt", b"KEEP"), (b"/large.bin", b"KEEP")] {
                run_fuse_future(write_fuse_file(&fs.fuse(), path, bytes, &Default::default())).unwrap();
            }
            let result = shell.exec(&format!("pdfdetach {selection} -o / /in.pdf")).unwrap();
            let fails = input == damaged && selection == "-saveall";
            assert_eq!(result.exit_code == 0, !fails, "{selection}: {result:?}");
            if fails {
                assert_eq!(result.stderr, "PDF Error: Invalid embedded file stream\n");
            } else if selection == "-saveall" && input == RECOVERED {
                assert_eq!(result.stderr, WARNING);
            } else {
                assert_eq!(result.stderr, "");
            }
            if selection == "-list" {
                assert_eq!(result.stdout, "2 embedded files\n1: large.bin\n2: small.txt\n");
            }
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/small.txt", &Default::default())).unwrap(),
                if fails || selection == "-list" { b"KEEP".as_slice() } else { b"SMALL ATTACHMENT\n" });
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/large.bin", &Default::default())).unwrap(),
                if !fails && selection == "-saveall" { PAYLOAD } else { b"KEEP" });
        }
    }
}
