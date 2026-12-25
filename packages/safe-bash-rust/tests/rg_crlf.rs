use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn crlf_output_preserves_endings_and_terminates_final_records() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..ShellOptions::default()
        },
    );
    // Recorded ripgrep 14.1.1/16 output; no host command is run by this test.
    for (args, input, expected) in [
        ("--crlf -n hit", "hit", "1:hit\r\n"),
        ("--crlf -n hit", "hit\r", "1:hit\r\r\n"),
        ("--crlf -n hit", "hit\n", "1:hit\n"),
        ("--crlf -n hit", "hit\r\n", "1:hit\r\n"),
        ("--crlf -no hit", "hit", "1:hit\r\n"),
        ("--crlf -no hit", "hit\r", "1:hit\r\n"),
        ("--crlf -no hit", "hit\n", "1:hit\r\n"),
        ("--crlf -no hit", "hit\r\n", "1:hit\r\n"),
        ("-n hit", "hit", "1:hit\n"),
        ("-n hit", "hit\r", "1:hit\r\n"),
        ("--crlf --null-data -n hit", "hit", "1:hit\0"),
        (
            "--crlf -nA1 hit",
            "hit\ncontext\r",
            "1:hit\n2-context\r\r\n",
        ),
        (r"--crlf -Un 'hit\nend'", "hit\nend", "1:hit\n2:end\r\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("rg {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..ExecOptions::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "rg {args}: {result:?}");
        assert_eq!(result.stderr, "", "rg {args}");
        assert_eq!(
            result.stdout.as_bytes(),
            expected.as_bytes(),
            "rg {args}, input {input:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
