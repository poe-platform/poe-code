use safe_bash_rust::{BackendMode, Shell, ShellLimits, ShellOptions};

#[path = "support/fresh_fuse.rs"]
mod fresh_fuse;

fn shell() -> Shell {
    let (base, _) = Shell::with_memory_fs();
    let mut shell = Shell::new(
        base.fs().clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'hello\\n' >a; printf 'a\\n' >names")
            .unwrap()
            .exit_code,
        0
    );
    shell
}

#[test]
fn bytes_parameter_matches_recorded_file_545_results() {
    // Recorded file/libmagic 5.45 results for a = b"hello\n".
    for (args, expected) in [
        ("-b -Pbytes=4 a", "ASCII text, with no line terminators\n"),
        (
            "-b --parameter bytes=4 a",
            "ASCII text, with no line terminators\n",
        ),
        (
            "-b --parameter=bytes=4 a",
            "ASCII text, with no line terminators\n",
        ),
        ("-bPbytes=4 a", "ASCII text, with no line terminators\n"),
        ("-b -Pbytes=0 a", "empty\n"),
        ("-b -P bytes=6 a", "ASCII text\n"),
        ("-bi -Pbytes=4 a", "text/plain; charset=us-ascii\n"),
        ("-b -Pbytes=4 -Pbytes=0 a", "empty\n"),
    ] {
        let output = shell().exec(&format!("file {args}")).unwrap();
        assert_eq!(output.exit_code, 0, "{args}: {output:?}");
        assert_eq!(output.stdout, expected, "{args}");
        assert_eq!(output.stderr, "", "{args}");
        assert!(!output.used_typescript_bridge);
    }
}

#[test]
fn bytes_parameter_bounds_file_and_redirected_stdin_reads() {
    for operand in ["a", "- <a"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        });
        let output = shell.exec(&format!("file -b -Pbytes=4 {operand}")).unwrap();
        assert_eq!(output.exit_code, 0, "{operand}: {output:?}");
        assert_eq!(output.stdout, "ASCII text, with no line terminators\n");
        assert_eq!(output.stderr, "");
    }
}

#[test]
fn bytes_parameter_stops_stream_reads_at_the_sample() {
    let input = [Ok(b"he".to_vec()), Ok(b"ll".to_vec())]
        .into_iter()
        .chain(std::iter::from_fn(|| {
            panic!("read beyond the requested sample")
        }));
    let output = shell()
        .exec_with_stream("file -b -Pbytes=4 -", input)
        .unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    assert_eq!(output.stdout, "ASCII text, with no line terminators\n");
}

#[test]
fn zero_bytes_does_not_pull_stdin() {
    let input = std::iter::from_fn(|| panic!("bytes=0 must not pull content"));
    let output = shell()
        .exec_with_stream("file -b -Pbytes=0 -", input)
        .unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    assert_eq!(output.stdout, "empty\n");
}

#[test]
fn zero_bytes_classifies_regular_files_without_an_input_budget() {
    for operand in ["a", "- <a"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes: 0,
            ..Default::default()
        });
        let output = shell.exec(&format!("file -b -Pbytes=0 {operand}")).unwrap();
        assert_eq!(output.exit_code, 0, "{output:?}");
        assert_eq!(output.stdout, "empty\n");
        assert_eq!(output.stderr, "");
    }
}

#[test]
fn zero_bytes_does_not_call_the_filesystem_content_reader() {
    use safe_bash_rust::vfs::fuse::FuseFileSystem;
    use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
    use std::sync::Arc;

    let inner = safe_bash_rust::MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &inner,
        b"/a",
        b"hello\n",
        &Default::default(),
    ))
    .unwrap();
    let entry = inner
        .lookup(inner.root(), b"a", &Default::default())
        .unwrap();
    let fs = Arc::new(fresh_fuse::FreshFs::new(inner, entry.ino));
    *fs.mutate_on_read.lock().unwrap() = Some(b"read occurred".to_vec());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let output = shell.exec("file -b -Pbytes=0 a").unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    assert_eq!(output.stdout, "empty\n");
    assert!(
        fs.mutate_on_read.lock().unwrap().is_some(),
        "file content was read"
    );
    fs.inner.forget(entry.ino, 1).unwrap();
}

#[test]
fn bytes_parameter_preserves_filename_list_option_snapshots() {
    let output = shell()
        .exec("file -b -Pbytes=4 -f names -Pbytes=0 -f names -Pbytes=6 a")
        .unwrap();
    assert_eq!(output.exit_code, 0, "{output:?}");
    assert_eq!(
        output.stdout,
        "ASCII text, with no line terminators\nempty\nASCII text\n"
    );
    assert_eq!(output.stderr, "");
}

#[test]
fn bytes_parameter_preserves_stream_input_and_output_budgets() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 3,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 3,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = shell();
        shell.set_limits(limits);
        let error = shell
            .exec_with_stream("file -b -Pbytes=4 -", [Ok(b"hello\n".to_vec())].into_iter())
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn bytes_parameter_never_raises_the_caller_input_limit() {
    for operand in ["a", "- <a"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes: 4,
            ..Default::default()
        });
        let result = shell.exec(&format!("file -b -Pbytes=100 {operand}"));
        match result {
            Err(error) => assert!(
                error.contains("maxInputBytes") || error.contains("file too large"),
                "{error}"
            ),
            Ok(output) => {
                assert_ne!(output.exit_code, 0, "{output:?}");
                assert!(output.stderr.contains("file too large"), "{output:?}");
            }
        }
    }
}

#[test]
fn bytes_parameter_rejects_missing_invalid_and_unknown_values() {
    for args in [
        "-P",
        "--parameter",
        "-Pbytes=",
        "-Pbytes=-1 a",
        "-Pbytes=no a",
        "-Pbytes=18446744073709551616 a",
        "-Punknown=4 a",
    ] {
        let output = shell().exec(&format!("file {args}")).unwrap();
        assert_eq!(output.exit_code, 2, "{args}: {output:?}");
        assert_eq!(output.stdout, "");
        assert!(!output.stderr.is_empty());
    }
}
