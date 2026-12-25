use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn list_mode_ignores_table_separators() {
    // Recorded util-linux 2.39.3 output; no host command is used by the test.
    for options in [
        "",
        "-s ,",
        "-o '|'",
        "-s, -o'|'",
        "--separator ,",
        "--input-separator=,",
        "--output-separator='|'",
        "-s ' ' -o ''",
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (layout, expected) in [
            ("", "alpha 1 red\tb 22 blue\tlong 333 green\n"),
            ("-c 32", "alpha 1 red\tlong 333 green\nb 22 blue\n"),
            ("-xc32", "alpha 1 red\tb 22 blue\nlong 333 green\n"),
        ] {
            let command = format!(
                "printf 'alpha 1 red\\nb 22 blue\\nlong 333 green\\n' | column {options} {layout}"
            );
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stderr, "", "{command}");
            assert_eq!(result.stdout, expected, "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}

#[test]
fn separator_options_preserve_stream_output_limits() {
    for options in ["", "-s ,", "-o '|'", "-t -s , -o '|'"] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: 4,
            ..Default::default()
        });
        let command = format!("column {options}");
        let result = shell
            .exec_with_stream(
                &command,
                [Ok(b"a,".to_vec()), Ok(b"1\n".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(
            result.stdout,
            if options.starts_with("-t") {
                "a|1\n"
            } else {
                "a,1\n"
            }
        );
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");

        let error = shell
            .exec_with_stream(
                &command,
                [Ok(b"a,".to_vec()), Ok(b"12\n".to_vec())].into_iter(),
            )
            .unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{command}: {error}");
    }
}

#[test]
fn table_mode_uses_separators_and_invalid_options_still_fail() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf 'a,1\\nb,2\\n' | column -s , -o '|' -t")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "a|1\nb|2\n");
    assert!(!result.used_typescript_bridge);

    for (options, error) in [
        ("-s", "requires an argument"),
        ("-o", "requires an argument"),
        ("--separator", "requires an argument"),
        ("--output-separator", "requires an argument"),
        ("-s , -N A,B", "table options require -t/--table"),
        ("-s , -tx", "cannot be combined with table mode"),
    ] {
        let result = shell.exec(&format!("column {options}")).unwrap();
        assert_eq!(result.exit_code, 1, "{options}: {result:?}");
        assert_eq!(result.stdout, "", "{options}");
        assert!(result.stderr.contains(error), "{options}: {result:?}");
        assert!(!result.used_typescript_bridge, "{options}");
    }
}
