use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvgrep_match_file_strips_python_trailing_whitespace() {
    for (values, input, expected) in [
        // Recorded csvkit 2.2.0 / agate 1.14.2 on CPython 3.12.3.
        (
            "alpha\u{a0}\n alpha\u{3000}\nbeta\u{1c}\n",
            "x\nalpha\n alpha\nbeta\n",
            "x\nalpha\n alpha\nbeta\n",
        ),
        // All Python information separators, including mixed trailing whitespace.
        (
            "a\u{1c}\nb\u{1d}\nc\u{1e}\nd\u{1f}\ne\u{1c} \t\u{a0}\u{1f}\u{3000}",
            "x\na\nb\nc\nd\ne\n",
            "x\na\nb\nc\nd\ne\n",
        ),
        // Preserve leading/internal whitespace and exact membership; U+001B is not whitespace.
        (
            " alpha\u{1c}\na\u{1c}b\u{1d}\nbeta\u{1b}\u{1e}\n",
            "x\nalpha\n alpha\n  alpha\n alpha!\na\u{1c}b\nab\nbeta\nbeta\u{1b}\n",
            "x\n alpha\na\u{1c}b\nbeta\u{1b}\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let seeded = shell
            .exec_with_options(
                "cat > values",
                ExecOptions {
                    stdin: Some(values.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(seeded.exit_code, 0, "{seeded:?}");
        let result = shell
            .exec_with_options(
                "csvgrep -c 1 -f values",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.stdout, expected, "{values:?}: {result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(result.exit_code, 0);
        assert!(!result.used_typescript_bridge);
        assert_eq!(shell.exec("cat values").unwrap().stdout, values);
    }
}
