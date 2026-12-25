use std::sync::Arc;

use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};

#[test]
fn forced_custom_color_matches_recorded_ansi_bytes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded util-linux hexdump 2.39.3 output; no host binary is invoked.
    let result = shell
        .exec(r#"printf ABCDEFGH | hexdump --color=always -e '1/1 "%02x_L[green:0x41,red]\n"'"#)
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (
            0,
            "\x1b[32m41\x1b[0m\n\x1b[31m42\x1b[0m\n\x1b[31m43\x1b[0m\n\x1b[31m44\x1b[0m\n\x1b[31m45\x1b[0m\n\x1b[31m46\x1b[0m\n\x1b[31m47\x1b[0m\n\x1b[31m48\x1b[0m\n",
            ""
        )
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn custom_color_rules_and_modes_match_the_existing_command_contract() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Recorded color contract shared with safe-bash-command-hexdump/color.test.ts.
    for (format, input, expected) in [
        (
            r#"2/1 " %02x_L[red] " "\n""#,
            b"AB".as_slice(),
            "\x1b[31m 41\x1b[0m \x1b[31m 42\x1b[0m\n",
        ),
        (
            r#"2/1 "%02x_L[green:0x41,red:0102] " "\n""#,
            b"AB",
            "\x1b[32m41\x1b[0m \x1b[31m42\x1b[0m\n",
        ),
        (
            r#"1/2 "%s_L[green:AB,red]\n""#,
            b"ABAC",
            "\x1b[32mAB\x1b[0m\n\x1b[31mAC\x1b[0m\n",
        ),
        (
            r#"2/2 "%04x_L[green:0xAA55@2-3,!red:0xAA55@2-3] " "\n""#,
            &[0, 0, 85, 170, 0, 0, 0, 0],
            "0000 \x1b[32maa55\x1b[0m\n0000 0000\n",
        ),
        (
            r#"2/2 "%04x_L[green:0xAA55@2-3,!red:0xAA55@2-3] " "\n""#,
            &[0, 0, 1, 0],
            "0000 \x1b[31m0001\x1b[0m\n",
        ),
        (
            r#"4/1 "%02x_L[red@1-2] " "\n""#,
            &[1, 2, 3, 4],
            "01 \x1b[31m02\x1b[0m \x1b[31m03\x1b[0m 04\n",
        ),
        (
            r#""%02_ax_L[cyan]:" 1/1 "%02x\n" "%02_Ax_L[cyan]\n""#,
            b"A",
            "\x1b[36m00\x1b[0m:41\n\x1b[36m01\x1b[0m\n",
        ),
        (
            r#"1/2 "%04x_L[green:0101]\n""#,
            b"A",
            "\x1b[32m0041\x1b[0m\n",
        ),
        (
            r#"1/1 "%02x_L[red@0-9007199254740990]\n""#,
            b"A",
            "\x1b[31m41\x1b[0m\n",
        ),
        (r#"1/1 "%02x_L[unknown,red]\n""#, b"A", "41\n"),
        (r#"1/1 "%02x_L[green:0x42]\n""#, b"A", "41\n"),
    ] {
        let result = shell
            .exec_with_stream(
                &format!("hexdump -Lalways -e '{format}'"),
                [Ok(input.to_vec())].into_iter(),
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{format}"
        );
        assert!(!result.used_typescript_bridge);
    }
    for (mode, expected) in [
        ("", "41\n"),
        ("-L", "41\n"),
        ("--color", "41\n"),
        ("--color=auto", "41\n"),
        ("--color=never", "41\n"),
        ("--color=always --color=never", "41\n"),
        ("-vLalways", "\x1b[31m41\x1b[0m\n"),
    ] {
        let result = shell
            .exec(&format!(
                r#"printf A | hexdump -e '1/1 "%02x_L[red]\n"' {mode}"#
            ))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{mode}"
        );
    }
    let result = shell
        .exec(r#"printf A | hexdump --color=never -e '1/1 "%02x_L[red:invalid@range]\n"'"#)
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "41\n", "")
    );
}

#[test]
fn invalid_color_options_and_rules_fail_before_output() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for options in [
        "--color=",
        "--color=sometimes",
        r#"-Lalways -e '1/1 "%x_L[red@2-1]"'"#,
        r#"-Lalways -e '1/1 "%x_L[red:AB]"'"#,
        r#"-Lalways -e '1/1 "%x_L[red:0xGG]"'"#,
        r#"-Lalways -e '1/1 "%x_L[red:0x10000000000000000]"'"#,
        r#"-e '1/1 "%x_L[red"'"#,
        r#"-e '1/1 "%x_Lred]"'"#,
    ] {
        let result = shell
            .exec(&format!("printf A | hexdump {options}"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{options}");
        assert!(result.stdout.is_empty(), "{options}: {:?}", result.stdout);
        assert!(!result.stderr.is_empty(), "{options}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn forced_custom_color_preserves_stream_limits() {
    for (input_limit, output_limit, error) in [
        (2, 24, None),
        (1, 24, Some("maxInputBytes")),
        (2, 23, Some("maxOutputBytes")),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.set_limits(ShellLimits {
            max_input_bytes: input_limit,
            max_output_bytes: output_limit,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            r#"hexdump --color=always -e '1/1 "%02x_L[green:0x41,red]\n"'"#,
            [Ok(vec![b'A']), Ok(vec![b'B'])].into_iter(),
        );
        if let Some(error) = error {
            let actual = result.expect_err(error);
            assert!(actual.contains(error), "{actual}");
        } else {
            let result = result.unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "\x1b[32m41\x1b[0m\n\x1b[31m42\x1b[0m\n", "")
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
