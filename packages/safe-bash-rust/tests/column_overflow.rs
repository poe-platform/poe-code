use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn noextreme_retains_zero_width_cells() {
    // Recorded util-linux 2.39.3 output, with neighboring width controls.
    for (width, expected) in [
        (
            12,
            "alpha\n  1    red\nb\n  22   blue\nlong\n  333  green\n",
        ),
        (
            13,
            "alpha\n   1    red\nb  22   blue\nlong\n   333  green\n",
        ),
        (
            14,
            "alpha\n    1    red\nb   22   blue\nlong\n    333  green\n",
        ),
        (20, "alpha  1    red\nb      22   blue\nlong   333  green\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let command = format!(
            "printf 'alpha 1 red\\nb 22 blue\\nlong 333 green\\n' | column -t -c {width} -E 1"
        );
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn reordered_table_overflow_preserves_separators() {
    // Recorded util-linux column output, including fit and whitespace controls.
    for (input, separator, width, expected) in [
        ("|1|1234\n", "|", 6, "C |A|B\n1234\n  | |1\n"),
        ("x|1|1234\n", "|", 6, "C |A|B\n1234\n  |x|1\n"),
        ("|1|1234\n", "::", 8, "C ::A::B\n1234\n  :: ::1\n"),
        ("x|1|1234\n", "::", 8, "C ::A::B\n1234\n  ::x::1\n"),
        ("|1|12\n", "|", 6, "C |A|B\n12| |1\n"),
        ("|1|1234\n", "|", 8, "C   |A|B\n1234| |1\n"),
        ("|1|1234\n", " ", 6, "C  A B\n1234\n     1\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for file_input in [false, true] {
            let args = format!("column -t -s '|' -o '{separator}' -N A,B,C -O C,A,B -c {width}");
            let command = if file_input {
                format!("printf %s '{input}' > input; {args} input")
            } else {
                format!("printf %s '{input}' | {args}")
            };
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stderr, "", "{command}");
            assert_eq!(result.stdout, expected, "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}
