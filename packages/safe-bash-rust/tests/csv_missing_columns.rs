use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvcut_rejects_unknown_inclusion_columns_after_writing_bom() {
    // Recorded csvkit 2.2.0 expectations; no reference subprocess is needed.
    for (command, stdout) in [
        ("csvcut --add-bom -c missing", "\u{feff}"),
        ("csvcut -c missing", ""),
        ("csvcut -c id,missing", ""),
        ("csvcut -c missing -C missing", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some("id,name,note\n1,A,x\n2,B,y\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, stdout, "{command}");
        assert_eq!(
            result.stderr,
            "ColumnIdentifierError: Column 'missing' is invalid. It is neither an integer nor a column name. Column names are: 'id', 'name', 'note'\n",
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvgrep_rejects_unknown_inclusion_columns_before_compiling_regex() {
    for command in ["csvgrep -c missing -r '('", "csvgrep -c x,missing -m a"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some("x,y\na,a\na,b\nb,a\nb,b\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{command}: {result:?}");
        assert_eq!(result.stdout, "", "{command}");
        assert_eq!(
            result.stderr,
            "ColumnIdentifierError: Column 'missing' is invalid. It is neither an integer nor a column name. Column names are: 'x', 'y'\n",
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvcut_ignores_unknown_exclusions_and_preserves_valid_selectors() {
    for (command, stdout) in [
        ("csvcut -C missing", "id,name,note\n1,A,x\n2,B,y\n"),
        ("csvcut -C missing,name", "id,note\n1,x\n2,y\n"),
        ("csvcut -c name -C missing", "name\nA\nB\n"),
        ("csvcut -c 2-3", "name,note\nA,x\nB,y\n"),
        ("csvcut --zero -c 1", "name\nA\nB\n"),
        ("csvgrep -c name -m A", "id,name,note\n1,A,x\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                command,
                ExecOptions {
                    stdin: Some("id,name,note\n1,A,x\n2,B,y\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, stdout, "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}
