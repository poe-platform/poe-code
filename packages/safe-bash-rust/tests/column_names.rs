use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn empty_table_name_entries_are_skipped() {
    // Recorded util-linux 2.39.3 output; no host reference executable is needed.
    for names in ["A,C", "A,,C", ",A,C", "A,C,", ",,A,,,C,,"] {
        let command = format!("column -t -N '{names}'");
        let result = shell()
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some("a b\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, "A  C\na  b\n", "{command}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn empty_table_name_entries_work_with_long_options_and_json() {
    for option in ["--table-columns=,A,,C,", "-N,A,,C,"] {
        let result = shell()
            .exec_with_options(
                &format!("column -J {option}"),
                ExecOptions {
                    stdin: Some("a b\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&result.stdout).unwrap(),
            serde_json::json!({"table": [{"a": "a", "c": "b"}]})
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn table_name_filtering_preserves_invalid_names() {
    for (options, diagnostic) in [
        ("-t -N 'A,,\0,C'", "contain no NUL"),
        ("-J -N ',,,'", "JSON output requires --table-columns"),
        ("-J -N ',A,,'", "name of the column 2 is required"),
        ("-J -C right", "JSON output requires --table-columns"),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("column {options}"),
                ExecOptions {
                    stdin: Some("a b\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains(diagnostic), "{result:?}");
    }
}

#[test]
fn filtered_table_names_preserve_stream_limits() {
    let mut shell = shell();
    let command = "column -t -N ',A,,C,'";
    let result = shell
        .exec_with_stream(
            command,
            [Ok(b"a ".to_vec()), Ok(b"b\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A  C\na  b\n");
    shell.set_limits(ShellLimits {
        max_input_bytes: 3,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(command, [Ok(b"a b\n".to_vec())].into_iter())
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");
    shell.set_limits(ShellLimits {
        max_output_bytes: 3,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(command, [Ok(b"a b\n".to_vec())].into_iter())
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
