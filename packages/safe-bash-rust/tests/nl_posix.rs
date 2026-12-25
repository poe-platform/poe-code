use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn nl_option_ordering_matches_recorded_gnu_results() {
    // The file and stdin operand reproductions were recorded against GNU
    // coreutils 9.7 and 9.10 with LC_ALL=C and TZ=UTC0. No reference binary
    // is needed at test time.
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
            .exec("printf 'A\\n\\n' > a; printf 'flagfile\\n' > ./-ba")
            .unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        for (args, posix_stdout, default_stdout) in [
            (
                "a -ba",
                "     1\tA\n       \n     2\tflagfile\n",
                "     1\tA\n     2\t\n",
            ),
            ("- -ba", "     1\tI\n     2\tflagfile\n", "     1\tI\n"),
            ("-ba a", "     1\tA\n     2\t\n", "     1\tA\n     2\t\n"),
            (
                "-- a -ba",
                "     1\tA\n       \n     2\tflagfile\n",
                "     1\tA\n       \n     2\tflagfile\n",
            ),
            (
                "-- - -ba",
                "     1\tI\n     2\tflagfile\n",
                "     1\tI\n     2\tflagfile\n",
            ),
            ("-s - -ba a", "     1-A\n     2-\n", "     1-A\n     2-\n"),
        ] {
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL=C TZ=UTC0 nl {args}"),
                    ExecOptions {
                        stdin: Some("I\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            let context = format!("POSIXLY_CORRECT={posix:?}, nl {args}: {result:?}");
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{context}"
            );
            assert_eq!(
                result.stdout.as_bytes(),
                if posix.is_some() {
                    posix_stdout
                } else {
                    default_stdout
                }
                .as_bytes(),
                "{context}"
            );
            assert!(!result.used_typescript_bridge, "{context}");
        }
    }
}

#[test]
fn nl_command_local_posix_environment_preserves_option_refusals() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for value in ["", "1"] {
        for (args, expected_stderr) in [
            ("--invalid -", "nl: unrecognized option '--invalid'\n"),
            ("-b invalid -", "nl: invalid numbering style: 'invalid'\n"),
        ] {
            let result = shell
                .exec(&format!("POSIXLY_CORRECT='{value}' nl {args}"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{args}: {result:?}");
            assert_eq!(result.stdout, "", "{args}");
            assert_eq!(result.stderr, expected_stderr, "{args}");
            assert!(!result.used_typescript_bridge, "{args}");
        }
        for info in ["--help", "--version"] {
            let result = shell
                .exec(&format!(
                    "printf 'I\\n' | POSIXLY_CORRECT='{value}' nl - {info}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{result:?}");
            assert_eq!(result.stdout.as_bytes(), b"     1\tI\n");
            assert!(result.stderr.contains(info), "{result:?}");
            assert!(result.stderr.contains("ENOENT"), "{result:?}");
            assert!(!result.used_typescript_bridge);

            let result = shell
                .exec(&format!("POSIXLY_CORRECT='{value}' nl {info} -"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.stdout.is_empty());
            assert!(!result.used_typescript_bridge);
        }
    }
}
