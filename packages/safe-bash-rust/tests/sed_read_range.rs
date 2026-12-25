use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sed_read_ranges_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9 bytes/statuses; no reference executable or host files.
    for (args, input, extra, expected, status) in [
        (
            "'1,2r extra'",
            "a\nb\nc\n",
            "R1\nR2",
            "a\nR1\nR2b\nR1\nR2c\n",
            0,
        ),
        (
            "'1,2r extra'",
            "a\nb\n",
            "R1\nR2\n",
            "a\nR1\nR2\nb\nR1\nR2\n",
            0,
        ),
        ("'1r extra'", "a\nb\nc\n", "R1\nR2", "a\nR1\nR2b\nc\n", 0),
        (
            "--posix '1r extra'",
            "a\nb\n",
            "R1\nR2\n",
            "a\nR1\nR2\nb\n",
            0,
        ),
        ("--posix '1,2r extra'", "a\nb\n", "R1\nR2\n", "", 1),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell
            .exec_with_options(
                "cat >extra; printf OLD >output; chmod 644 extra output",
                ExecOptions {
                    stdin: Some(extra.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell
            .exec("stat -c '%i %a %s %F' extra output; ls -1A")
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");

        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{args}: {result:?}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{args}");
        assert_eq!(result.stderr.is_empty(), status == 0, "{args}: {result:?}");
        assert!(!result.used_typescript_bridge, "{args}");

        let files = shell.exec("cat extra output").unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, format!("{extra}OLD"), "{args}");
        let after = shell
            .exec("stat -c '%i %a %s %F' extra output; ls -1A")
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout, "{args}");
    }
}
