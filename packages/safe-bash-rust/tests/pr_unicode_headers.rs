use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn utf8_headers_match_gnu_display_width() {
    // Recorded GNU coreutils 9.7 output; literal date avoids clock dependence.
    for locale in ["C.UTF-8", "C.utf8"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [
                    ("LC_ALL".into(), locale.into()),
                    ("TZ".into(), "UTC".into()),
                ]
                .into(),
                ..Default::default()
            },
        );
        for (title, expected) in [
            (
                "title",
                "\n\nSTAMP       title       Page 1\n\n\none\ntwo\n\n\n\n\n\n",
            ),
            (
                "界é",
                "\n\nSTAMP        界é        Page 1\n\n\none\ntwo\n\n\n\n\n\n",
            ),
            (
                "é",
                "\n\nSTAMP         é         Page 1\n\n\none\ntwo\n\n\n\n\n\n",
            ),
            (
                "😀界",
                "\n\nSTAMP       😀界        Page 1\n\n\none\ntwo\n\n\n\n\n\n",
            ),
        ] {
            let command = format!("printf 'one\\ntwo\\n' | pr -D STAMP -h '{title}' -l 12 -w 30");
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{locale}: {command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn c_headers_keep_gnu_byte_width() {
    // Recorded GNU coreutils 9.7 output; literal date avoids clock dependence.
    for locale in ["C", "POSIX"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [
                    ("LC_ALL".into(), locale.into()),
                    ("TZ".into(), "UTC".into()),
                ]
                .into(),
                ..Default::default()
            },
        );
        for (title, expected) in [
            (
                "界é",
                "\n\nSTAMP       界é       Page 1\n\n\none\ntwo\n\n\n\n\n\n",
            ),
            (
                "é",
                "\n\nSTAMP        é        Page 1\n\n\none\ntwo\n\n\n\n\n\n",
            ),
            (
                "😀界",
                "\n\nSTAMP      😀界      Page 1\n\n\none\ntwo\n\n\n\n\n\n",
            ),
        ] {
            let command = format!("printf 'one\\ntwo\\n' | pr -D STAMP -h '{title}' -l 12 -w 30");
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{locale}: {command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn unicode_headers_retain_output_limits_and_cancellation() {
    use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            ..Default::default()
        },
    );
    let command = "pr -D STAMP -h '界é' -l 12 -w 30";
    let input = ExecOptions {
        stdin: Some("one\ntwo\n".into()),
        ..Default::default()
    };
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec_with_options(command, input.clone())
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(command, input, cancel)
            .unwrap_err()
            .contains("cancelled")
    );
}
