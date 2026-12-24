use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn unknown_reader_matches_recorded_upstream_without_publishing_output() {
    // Pandoc 3.15: -f audit-no-such-reader -t plain, stdin "text".
    // Recorded result: exit 21, empty stdout, "Unknown input format 'audit'\n".
    // The suffix is parsed as extension flags, not part of the reader name.
    for (input, operand) in [
        ("text", ""),
        ("", ""),
        ("", "/input.md"),
        ("", "/missing.md"),
    ] {
        let fs = MemoryVfs::new();
        for (path, content) in [(b"/input.md".as_slice(), b"text"), (b"/saved.txt", b"KEEP")] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                content,
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for output in ["", "-o /saved.txt", "-o /new.txt"] {
            let result = shell
                .exec_with_options(
                    &format!("pandoc -f audit-no-such-reader -t plain {operand} {output}"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 21, "{result:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "Unknown input format 'audit'\n");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/saved.txt",
                    &Default::default()
                ))
                .unwrap(),
                b"KEEP"
            );
            assert!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/new.txt", &Default::default()))
                    .is_err()
            );
        }
    }
}

#[test]
fn unknown_reader_retains_cancellation_and_output_budget() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = "pandoc -f audit-no-such-reader -t plain";
    shell.set_limits(ShellLimits {
        max_output_bytes: 10,
        ..Default::default()
    });
    assert!(shell.exec(command).unwrap_err().contains("maxOutputBytes"));
    shell.set_limits(Default::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(command, Default::default(), cancel)
            .unwrap_err()
            .contains("cancelled")
    );
}
