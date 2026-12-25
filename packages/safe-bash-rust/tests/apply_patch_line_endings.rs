use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, MemoryVfsLimits, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn apply_patch_preserves_separators_and_terminates_nonempty_updates() {
    // Recorded line-ending behavior, with target BOM bytes retained.
    for (input, hunk, expected) in [
        ("old", "-old\n+new", "new\n"),
        ("a\rold\rtail\r", "-old\n+new", "a\rnew\rtail\r"),
        ("a\rold\r\ntail\nlast", "-old\n+new", "a\rnew\rtail\nlast\r"),
        ("a\r\nb", "-a\n+X", "X\r\nb\r\n"),
        ("old", "-old", ""),
        ("old\r\r", "-old\n+new", "new\r\r"),
        ("old\rtail", "-old\n+new\n tail", "new\rtail\r"),
        ("a\r\nb\nlast", "-b\n+B", "a\r\nB\r\nlast\r\n"),
        ("a\nlast", " last\n+next", "a\nlast\nnext\n"),
        ("", "+new", "new\n"),
        (
            "\u{feff}head\nkeep\nold\n",
            " keep\n-old\n+new",
            "\u{feff}head\nkeep\nnew\n",
        ),
        ("\u{feff}", "+new", "\u{feff}\nnew\n"),
        (
            "\u{feff}head\r\nold\r\n",
            " \u{feff}head\n-old\n+new",
            "\u{feff}head\r\nnew\r\n",
        ),
        ("\u{feff}old\n", "-\u{feff}old\n+new", "new\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let seed = shell
            .exec_with_options(
                "cat > /input",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(seed.exit_code, 0, "{}", seed.stderr);
        let result = shell
            .exec_with_options(
                "apply_patch",
                ExecOptions {
                    stdin: Some(format!(
                        "*** Begin Patch\n*** Update File: /input\n@@\n{hunk}\n*** End Patch\n"
                    )),
                    ..Default::default()
                },
            )
            .unwrap();
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.exit_code, 0, "{input:?}: {}", result.stderr);
        assert_eq!(
            result.stdout,
            "Success. Updated the following files:\nM /input\n"
        );
        assert_eq!(result.stderr, "");
        let actual = shell.exec("cat /input").unwrap();
        assert_eq!(actual.exit_code, 0);
        assert_eq!(actual.stdout, expected, "{input:?}, {hunk}");
    }
}

#[test]
fn apply_patch_final_ending_counts_towards_size_limits_before_publication() {
    for input in ["old", "old\r", "old\r\n"] {
        for file_limit in [false, true] {
            let storage = MemoryVfs::with_limits(MemoryVfsLimits {
                max_file_bytes: if file_limit { input.len() } else { usize::MAX },
                max_total_bytes: if file_limit { usize::MAX } else { input.len() },
                ..Default::default()
            })
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(storage.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let seed = shell
                .exec_with_options(
                    "cat > /input",
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(seed.exit_code, 0, "{}", seed.stderr);
            let replacement = "x".repeat(input.len());
            let result = shell.exec_with_options("apply_patch", ExecOptions {
                stdin: Some(format!("*** Begin Patch\n*** Update File: /input\n@@\n-old\n+{replacement}\n*** End Patch\n")),
                ..Default::default()
            }).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(result.exit_code, 1, "{input:?}, file limit: {file_limit}");
            assert_eq!(result.stdout, "");
            assert!(
                result.stderr.contains(if file_limit {
                    "file too large"
                } else {
                    "no space left on device"
                }),
                "{}",
                result.stderr
            );
            let actual = shell.exec("cat /input").unwrap();
            assert_eq!(actual.exit_code, 0);
            assert_eq!(actual.stdout, input);
        }
    }
}
