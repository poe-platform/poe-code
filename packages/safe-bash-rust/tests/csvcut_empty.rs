use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csvcut_preserves_a_blank_header_record() {
    // Recorded csvkit 2.2.0 output for a zero-column header and one data row.
    for (command, input, expected) in [
        ("csvcut -c 1", "\na,b\n", "\n\n"),
        ("csvcut -c 1", "\r\na,b\r\n", "\n\n"),
        ("csvcut -c 1", "\u{feff}\na,b\n", "\n\n"),
        ("csvcut -c 1 -K 1", "skip\n\na,b\n", "\n\n"),
        ("csvcut -c 1", "\n\na,b\n", "\n\n\n"),
        ("csvcut -c 1", "\"\"\na,b\n", "\"\"\na\n"),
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
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input:?}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{input:?}");
        assert_eq!(result.stdout, expected, "{command}: {input:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvcut_preserves_truly_empty_input() {
    for (command, expected) in [
        ("csvcut -c 1", "\n"),
        ("csvcut -c missing", "\n"),
        ("csvcut -c 1 -n", ""),
        ("csvcut -c 1 -l", "line_number\n"),
        ("csvcut -c 1 --add-bom", "\u{feff}\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvcut_quotes_a_single_empty_field() {
    // Recorded csvkit 2.2.0 output; reference tools are not needed at test time.
    for input in ["x,y\na\nb,c,d\n", "x,y\na,\nb,c\n", "x,y\na,\"\"\nb,c\n"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                "csvcut -c 2",
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{input:?}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{input:?}");
        assert_eq!(result.stdout, "y\n\"\"\nc\n", "{input:?}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn csvcut_preserves_empty_field_options() {
    for (options, expected) in [
        ("-c 1,2", "x,y\na,\nb,c\n"),
        ("-c 2 -l", "line_number,y\n1,\n2,c\n"),
        ("-c 2 -x", "y\nc\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("csvcut {options} <<'CSV'\nx,y\na,\nb,c\nCSV\n"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{options}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{options}");
        assert_eq!(result.stdout, expected, "{options}");
        assert!(!result.used_typescript_bridge);
    }
}
