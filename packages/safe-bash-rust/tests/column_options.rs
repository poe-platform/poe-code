use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn column_separator_prefixes_and_invalid_controls() {
    // Recorded util-linux 2.39.3 separator output; no host binary is invoked.
    for (args, input, code, expected) in [
        ("-t --sep=,", "a b\n", 0, "a b\n"),
        ("-t --sep ,", "a b\n", 0, "a b\n"),
        ("-t --s=,", "a b\n", 0, "a b\n"),
        ("-t --separato=,", "a b\n", 0, "a b\n"),
        ("-t --separator=,", "a b\n", 0, "a b\n"),
        ("-t --input-s=,", "a b\n", 0, "a b\n"),
        ("-t --sep=", "a b\n", 0, "a b\n"),
        (
            "--table --sep=: --output-s='|' --table-column=name=A --table-column=name=B",
            "a:b\n",
            0,
            "A|B\na|b\n",
        ),
        ("-t --output=,", "", 1, ""),
        ("-t --table-h=1", "", 1, ""),
        ("-t --table-col=A", "", 1, ""),
        ("-t --sepx=,", "", 1, ""),
        ("-t --separatorx=,", "", 1, ""),
        ("-t --sep", "", 1, ""),
        ("--tabl=yes", "", 1, ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let command = format!("column {args}");
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, code, "{command}: {result:?}");
        assert_eq!(result.stdout, expected, "{command}");
        assert_eq!(result.stderr.is_empty(), code == 0, "{command}: {result:?}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn column_separator_prefix_keeps_stream_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let command = "column -t --sep=,";
    let result = shell
        .exec_with_stream(
            command,
            [Ok(b"a,".to_vec()), Ok(b"b\n".to_vec())].into_iter(),
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "a  b\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);

    shell.set_limits(ShellLimits {
        max_input_bytes: 3,
        ..Default::default()
    });
    let mut reads = 0;
    let error = shell
        .exec_with_stream(
            command,
            std::iter::from_fn(move || {
                reads += 1;
                assert!(reads <= 2, "read past the input limit");
                Some(Ok(b"a\n".to_vec()))
            }),
        )
        .unwrap_err();
    assert!(error.contains("maxInputBytes"), "{error}");

    shell.set_limits(ShellLimits {
        max_output_bytes: 3,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream(command, [Ok(b"a,b\n".to_vec())].into_iter())
        .unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
}
