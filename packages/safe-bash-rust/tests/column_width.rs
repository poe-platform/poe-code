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
fn zero_and_unlimited_width_preserve_list_and_table_rows() {
    // Recorded util-linux 2.39.3 output; no reference executable is needed.
    let input = "alpha 1 red\nb 22 blue\nlong 333 green\n";
    for width in ["-c 0", "-c0", "-c unlimited", "--output-width=unlimited"] {
        for (mode, expected) in [
            ("", input),
            ("-x", input),
            (
                "-t -W 1",
                "alpha  1    red\nb      22   blue\nlong   333  green\n",
            ),
            (
                "-t -T 1",
                "alpha  1    red\nb      22   blue\nlong   333  green\n",
            ),
        ] {
            let command = format!("column {mode} {width}");
            let result = shell()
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
            assert_eq!(result.stdout, expected, "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}

#[test]
fn finite_and_invalid_width_controls() {
    for (args, input, expected) in [
        ("-c 1", "a\nb\nc\n", "a\nb\nc\n"),
        ("-c 16", "a\nb\nc\n", "a\tc\nb\n"),
        ("-t -T 1 -c 6", "abcdef x\n", "abc  x\n"),
    ] {
        let result = shell()
            .exec_with_options(
                &format!("column {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, expected);
    }
    for width in [
        "",
        "-1",
        "+1",
        "1.5",
        "Unlimited",
        "unlimitedx",
        "18446744073709551616",
    ] {
        let result = shell().exec(&format!("column -c '{width}'")).unwrap();
        assert_eq!(result.exit_code, 1, "{width}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "column: EINVAL: invalid output width\n");
    }
}

#[test]
fn unlimited_width_keeps_stream_input_and_output_limits() {
    for width in ["0", "unlimited"] {
        for mode in ["", "-t -W 1"] {
            let command = format!("column {mode} -c {width}");
            let mut shell = shell();
            let result = shell
                .exec_with_stream(
                    &command,
                    [Ok(b"a ".to_vec()), Ok(b"b\n".to_vec())].into_iter(),
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(
                result.stdout,
                if mode.is_empty() { "a b\n" } else { "a  b\n" }
            );

            shell.set_limits(ShellLimits {
                max_input_bytes: 3,
                ..Default::default()
            });
            let mut reads = 0;
            let error = shell
                .exec_with_stream(
                    &command,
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
                .exec_with_stream(&command, [Ok(b"a b\n".to_vec())].into_iter())
                .unwrap_err();
            assert!(error.contains("maxOutputBytes"), "{error}");
        }
    }
}

#[test]
fn column_accepts_absolute_and_fractional_width_definitions() {
    // Recorded util-linux 2.39.3 output; no reference binaries run in this test.
    for (options, expected) in [
        (
            "-C name=NAME,width=12 -C name=N,right -C name=COLOR",
            "NAME     N  COLOR\nalpha    1  red\nb       22  blue\nlong   333  green\n",
        ),
        (
            "-c 20 -C name=NAME,width=0.5,wrap -C name=N",
            "NAME   N    \nalpha  1    red\nb      22   blue\nlong   333  green\n",
        ),
    ] {
        let mut shell = shell();
        let command =
            format!("printf 'alpha 1 red\\nb 22 blue\\nlong 333 green\\n' | column -t {options}");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn fractional_width_preserves_wrapping_and_maxout() {
    // Recorded libsmartcols layouts, also covered by the portable column suite.
    for (options, input, expected) in [
        (
            "-c 12 -C name=A,width=0.5,wrap",
            "abcdefghijk x\nb y\n",
            "A          B\nabcdefghi  x\njk         \nb          y\n",
        ),
        (
            "-c 20 -m -C name=A,width=0.5,right",
            "a x\nbb y\n",
            "            A  B    \n            a  x    \n           bb  y    \n",
        ),
        ("-C name=A,right", "a x\nbb y\n", " A  B\n a  x\nbb  y\n"),
    ] {
        let mut shell = shell();
        let command = format!("printf %s '{input}' | column -t {options} -C name=B");
        let result = shell.exec(&command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn width_definitions_validate_numbers_before_opening_files() {
    let mut shell = shell();
    shell.set_limits(ShellLimits {
        max_output_bytes: 128,
        ..Default::default()
    });
    for width in [
        "",
        ".",
        "1.2.3",
        "-1",
        "NaN",
        "Infinity",
        "5x",
        "1e3",
        "129",
        "18446744073709551616",
    ] {
        let result = shell
            .exec(&format!("column -t -C name=A,width={width} /missing"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{width}: {result:?}");
        assert_eq!(result.stdout, "", "{width}");
        assert!(
            result.stderr.contains("column width"),
            "{width}: {result:?}"
        );
        assert!(!result.stderr.contains("ENOENT"), "{width}: {result:?}");
        assert!(!result.used_typescript_bridge, "{width}");
    }
    let result = shell
        .exec("column -tm -c 18446744073709551615 -C name=A,width=0.5 /missing")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("column width"), "{result:?}");
    assert!(!result.stderr.contains("ENOENT"), "{result:?}");
}

#[test]
fn width_definitions_preserve_stream_limits() {
    for width in ["0", "0.5", ".5", "1", "12", "12.", "128"] {
        let mut shell = shell();
        shell.set_limits(ShellLimits {
            max_input_bytes: 4,
            max_output_bytes: 128,
            ..Default::default()
        });
        let command = format!("column -t -d -C name=A,width={width},wrap -C name=B");
        let result = shell
            .exec_with_stream(
                &command,
                [Ok(b"a ".to_vec()), Ok(b"1\n".to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, "a  1\n", "{command}");
        assert_eq!(result.stderr, "", "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
        let error = shell
            .exec_with_stream(
                &command,
                [Ok(b"a ".to_vec()), Ok(b"12\n".to_vec())].into_iter(),
            )
            .unwrap_err();
        assert!(error.contains("maxInputBytes"), "{command}: {error}");
    }
}
