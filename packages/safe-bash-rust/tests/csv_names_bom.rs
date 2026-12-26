use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
use std::sync::Arc;

#[test]
fn csv_names_emit_bom_before_zero_based_names() {
    // Recorded csvkit 2.2.0 / agate 1.14.2 on Linux CPython 3.12.3.
    for (command, input, names) in [
        (
            "csvcut -n --zero -c missing",
            "id,name,note\n1,A,x\n2,B,y\n",
            "  0: id\n  1: name\n  2: note\n",
        ),
        (
            "csvgrep -n --zero -l",
            "x,y\na,a\na,b\nb,a\nb,b\n",
            "  0: x\n  1: y\n",
        ),
    ] {
        for bom in [false, true] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let command = format!("{command} {}", if bom { "--add-bom" } else { "" });
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stderr, "", "{command}");
            assert_eq!(
                result.stdout,
                format!("{}{names}", if bom { "\u{feff}" } else { "" }),
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn csv_names_emit_bom_before_header_refusal() {
    for command in ["csvcut", "csvgrep"] {
        for bom in [false, true] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let command = format!("{command} -n -H {}", if bom { "--add-bom" } else { "" });
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some("one,two\n".into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 1, "{command}: {result:?}");
            assert_eq!(
                result.stdout,
                if bom { "\u{feff}" } else { "" },
                "{command}"
            );
            assert_eq!(
                result.stderr,
                "RequiredHeaderError: You cannot use --no-header-row with the -n or --names options.\n",
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn csv_bom_is_emitted_once_for_virtual_file_input() {
    for (command, input, expected) in [
        (
            "csvcut -n",
            "\u{feff}x,y\na,b\n",
            "\u{feff}  1: x\n  2: y\n",
        ),
        (
            "csvgrep -n",
            "\u{feff}x,y\na,b\n",
            "\u{feff}  1: x\n  2: y\n",
        ),
        ("csvcut -c x", "\u{feff}x,y\na,b\n", "\u{feff}x\na\n"),
        (
            "csvgrep -c x -m a",
            "\u{feff}x,y\na,b\n",
            "\u{feff}x,y\na,b\n",
        ),
        ("csvcut -n", "", "\u{feff}"),
        ("csvgrep -n", "", "\u{feff}"),
        ("csvcut -c x", "", "\u{feff}\n"),
        ("csvgrep -c x -m a", "", "\u{feff}"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec(&format!("printf '%s' '{input}' > data.csv"))
                .unwrap()
                .exit_code,
            0
        );
        let result = shell
            .exec(&format!("{command} --add-bom data.csv"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat data.csv").unwrap().stdout, input);
    }
}

#[test]
fn csv_names_bom_preserves_execution_limits() {
    for command in ["csvcut -n --add-bom", "csvgrep -n --add-bom"] {
        for failure in [
            "maxInputBytes",
            "maxOutputBytes",
            "memory",
            "maxLoopIterations",
            "cancelled",
        ] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let mut limits = ShellLimits::default();
            match failure {
                "maxInputBytes" => limits.max_input_bytes = 2,
                // The names fit exactly without the three-byte UTF-8 BOM.
                "maxOutputBytes" => limits.max_output_bytes = "  1: x\n  2: y\n".len(),
                "memory" => limits.max_memory_bytes = 1,
                "maxLoopIterations" => limits.max_loop_iterations = 0,
                _ => {}
            }
            shell.set_limits(limits);
            let token = CancellationToken::new();
            if failure == "cancelled" {
                token.cancel();
            }
            let result = shell.exec_cancellable(
                command,
                ExecOptions {
                    stdin: Some("x,y\na,b\n".into()),
                    ..Default::default()
                },
                token,
            );
            let error = match result {
                Err(error) => error,
                Ok(result) => {
                    assert_ne!(result.exit_code, 0, "{command} {failure}: {result:?}");
                    result.stderr
                }
            };
            assert!(
                error.to_lowercase().contains(&failure.to_lowercase()),
                "{command} {failure}: {error}"
            );
        }
    }
}
