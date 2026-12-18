use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;
#[test]
fn col_accepts_native_escape_control_line_motions() {
    for (flags, input, expected) in [
        ("-bx", "a\nb\x1b\x07c\n", "ac\nb\n"),
        ("-bfx", "a\x1b\x08b\n", " b\x1b9\ra\n"),
        ("-bfx", "a\x1b\tb\n", "a\x1b9\r b\n\x1b9"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input",
            input.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec(&format!("col {flags} < /input")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn col_eof_preserves_only_remaining_motion() {
    // Recorded util-linux col 2.39.3 EOF behavior, in default and fine spacing.
    for flags in ["", "-f"] {
        for (input, expected) in [
            ("", ""),
            ("\r", ""),
            ("\x07", ""),
            ("\x1bX", ""),
            ("\x1b", ""),
            ("\r\x07\x1bX", ""),
            ("plain", "plain\n"),
            ("plain\n", "plain\n"),
            ("\n", "\n"),
            ("\n\n", "\n\n"),
            ("\n\r\x07\x1bX", "\n"),
            ("\x1b9", "\n"),
        ] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell.set_limits(safe_bash_rust::ShellLimits {
                max_output_bytes: expected.len(),
                ..Default::default()
            });
            let result = shell
                .exec_with_options(
                    &format!("col {flags}"),
                    safe_bash_rust::ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{flags} {input:?}: {result:?}");
            assert_eq!(result.stdout, expected, "{flags} {input:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
