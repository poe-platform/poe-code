use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn fold_operand_ordering_matches_recorded_gnu_results() {
    // The a -w 3 reproduction has identical recorded output in GNU 9.7 and
    // 9.10 with LC_ALL=C and TZ=UTC0. Reference binaries are not needed here.
    for posix in [None, Some(""), Some("1")] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                env: posix
                    .map(|value| ("POSIXLY_CORRECT".into(), value.into()))
                    .into_iter()
                    .collect(),
            },
        );
        let setup = shell
            .exec("printf 'abcdef\\n' > a; printf 'ghijkl\\n' > ./-w; printf 'mnopqr\\n' > 3; printf 'stuvwx\\n' > ./--")
            .unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        for (args, posix_stdout, default_stdout) in [
            ("a -w 3", "abcdef\nghijkl\nmnopqr\n", "abc\ndef\n"),
            ("- -w 3", "abcdef\nghijkl\nmnopqr\n", "abc\ndef\n"),
            ("-w 3 a", "abc\ndef\n", "abc\ndef\n"),
            ("--width 3 a", "abc\ndef\n", "abc\ndef\n"),
            (
                "-- a -w 3",
                "abcdef\nghijkl\nmnopqr\n",
                "abcdef\nghijkl\nmnopqr\n",
            ),
            (
                "-- - -w 3",
                "abcdef\nghijkl\nmnopqr\n",
                "abcdef\nghijkl\nmnopqr\n",
            ),
            (
                "a -- -w 3",
                "abcdef\nstuvwx\nghijkl\nmnopqr\n",
                "abcdef\nghijkl\nmnopqr\n",
            ),
            ("-w3 a -w 3", "abc\ndef\nghi\njkl\nmno\npqr\n", "abc\ndef\n"),
        ] {
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL=C TZ=UTC0 fold {args}"),
                    ExecOptions {
                        stdin: Some("abcdef\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            let context = format!("POSIXLY_CORRECT={posix:?}, fold {args}: {result:?}");
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{context}"
            );
            assert_eq!(
                result.stdout,
                if posix.is_some() {
                    posix_stdout
                } else {
                    default_stdout
                },
                "{context}"
            );
            assert!(!result.used_typescript_bridge, "{context}");
        }
    }
}

#[test]
fn fold_command_local_posix_preserves_option_like_files() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("printf 'abcdef\\n' > a; printf 'ghijkl\\n' > ./--help; printf 'mnopqr\\n' > ./--version; printf 'stuvwx\\n' > ./--invalid")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for value in ["", "1"] {
        let result = shell
            .exec(&format!(
                "LC_ALL=C TZ=UTC0 POSIXLY_CORRECT='{value}' fold a --help --version --invalid"
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "abcdef\nghijkl\nmnopqr\nstuvwx\n", "")
        );
        assert!(!result.used_typescript_bridge);
        for info in ["--help", "--version"] {
            let result = shell
                .exec(&format!("POSIXLY_CORRECT='{value}' fold {info} a"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.stdout.is_empty());
            assert!(!result.used_typescript_bridge);
        }
    }
}
