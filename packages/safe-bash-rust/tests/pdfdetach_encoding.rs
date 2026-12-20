use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, Shell, ShellLimits, commands::archive::try_run_archive_command,
};

// Ordinary pypdf attachments, independently validated with QPDF and Poppler.
// SHA-256: 2392be4be3778544d1a9d502dd4d893f6558a353d8129b00bc02613b125a23fb
const INPUT: &[u8] = include_bytes!("fixtures/pdfdetach-encoding.pdf");

#[test]
fn listing_matches_recorded_poppler_bytes_and_releases_memory() {
    // Recorded original output, decoded through the shell's canonical byte path.
    for (encoding, expected) in [
        (
            "UTF-8",
            b"2 embedded files\n1: caf\xc3\xa9.txt\n2: notes.txt\n".as_slice(),
        ),
        (
            "Latin1",
            b"2 embedded files\n1: caf\xe9.txt\n2: notes.txt\n",
        ),
        ("ASCII7", b"2 embedded files\n1: cafe.txt\n2: notes.txt\n"),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/in.pdf",
            INPUT,
            &Default::default(),
        ))
        .unwrap();
        let before = fs.export_entries().unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 512 * 1024 * 1024,
                max_output_bytes: expected.len(),
                ..Default::default()
            },
            None,
        );
        let result = try_run_archive_command(
            "pdfdetach",
            &["-list", "-enc", encoding, "/in.pdf"].map(String::from),
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{encoding}: {result:?}");
        assert!(result.stderr.is_empty(), "{encoding}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{encoding}"
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert!(budget.check_exceeded().is_ok());
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn shell_redirect_preserves_bytes_and_encoding_does_not_change_extraction() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/in.pdf",
        INPUT,
        &Default::default(),
    ))
    .unwrap();
    for (command, files) in [
        (
            "pdfdetach -list -enc Latin1 /in.pdf > /report",
            vec![(
                "/report",
                b"2 embedded files\n1: caf\xe9.txt\n2: notes.txt\n".as_slice(),
            )],
        ),
        (
            "pdfdetach -saveall -enc ASCII7 /in.pdf",
            vec![
                ("/café.txt", b"ordinary cafe attachment\n".as_slice()),
                ("/notes.txt", b"ordinary ASCII attachment\n"),
            ],
        ),
        (
            "pdfdetach -savefile café.txt -enc Latin1 -o /selected /in.pdf",
            vec![("/selected", b"ordinary cafe attachment\n".as_slice())],
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert!(result.stdout.is_empty());
        assert!(result.stderr.is_empty());
        for (path, expected) in files {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, path.as_bytes(), &Default::default()))
                    .unwrap(),
                expected
            );
        }
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
        INPUT
    );
    assert!(run_fuse_future(read_fuse_file(&fuse, b"/cafe.txt", &Default::default())).is_err());
    let result = shell.exec("pdfdetach -list /in.pdf").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(
        result.stdout,
        "2 embedded files\n1: café.txt\n2: notes.txt\n"
    );
}

#[test]
fn encoded_listing_preserves_cancellation_and_limits_without_side_effects() {
    for (memory, output, cancelled, diagnostic) in [
        (1, 1024, false, "maxMemoryBytes"),
        (512 * 1024 * 1024, 1, false, "output byte limit"),
        (512 * 1024 * 1024, 1024, true, "Execution aborted"),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/in.pdf",
            INPUT,
            &Default::default(),
        ))
        .unwrap();
        let before = fs.export_entries().unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "pdfdetach",
            &["-list", "-enc", "Latin1", "/in.pdf"].map(String::from),
            "",
            "/",
            &Default::default(),
            &fuse,
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.is_empty());
        assert!(result.stderr.contains(diagnostic), "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
