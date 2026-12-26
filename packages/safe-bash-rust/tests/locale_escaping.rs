use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn locale_escapes_literal_environment_assignments() {
    // Recorded glibc 2.39 report convention, with the virtual LANGUAGE omission.
    // Values are literal data; never execute the report as shell code.
    for (value, unquoted, quoted) in [
        (
            "audit $x;|&()<>~\"'\\`\t\n",
            concat!(r#"audit\ \$x\;\|\&\(\)\<\>\~\"\'\\\`"#, "\\\t\\\n"),
            concat!(r#"audit \$x;|&()<>~\"'\\\`"#, "\t\n"),
        ),
        ("C.UTF-8", "C.UTF-8", "C.UTF-8"),
    ] {
        for variable in ["LANG", "LC_ALL", "LC_CTYPE"] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    env: [
                        ("LANG".into(), "C.UTF-8".into()),
                        (variable.into(), value.into()),
                    ]
                    .into(),
                    ..Default::default()
                },
            );
            let lang = if variable == "LANG" {
                unquoted
            } else {
                "C.UTF-8"
            };
            let inherited = if variable == "LC_CTYPE" {
                "C.UTF-8"
            } else {
                quoted
            };
            let ctype = if variable == "LC_CTYPE" {
                unquoted.to_string()
            } else {
                format!("\"{quoted}\"")
            };
            let all = if variable == "LC_ALL" { unquoted } else { "" };
            let expected = format!(
                concat!(
                    "LANG={}\nLC_CTYPE={}\n",
                    "LC_NUMERIC=\"{2}\"\nLC_TIME=\"{2}\"\n",
                    "LC_COLLATE=\"{2}\"\nLC_MONETARY=\"{2}\"\n",
                    "LC_MESSAGES=\"{2}\"\nLC_PAPER=\"{2}\"\n",
                    "LC_NAME=\"{2}\"\nLC_ADDRESS=\"{2}\"\n",
                    "LC_TELEPHONE=\"{2}\"\nLC_MEASUREMENT=\"{2}\"\n",
                    "LC_IDENTIFICATION=\"{2}\"\nLC_ALL={3}\n",
                ),
                lang, ctype, inherited, all,
            );
            let result = shell.exec("locale").unwrap();
            assert_eq!(result.exit_code, 0);
            if value == "C.UTF-8" {
                assert_eq!(result.stderr, "");
            }
            assert_eq!(result.stdout, expected, "{variable}={value:?}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn locale_escaped_report_obeys_limits_and_cancellation() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("LANG".into(), "$".repeat(16))].into(),
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 512,
        ..Default::default()
    });
    let error = shell.exec("locale").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert!(shell.exec("locale").unwrap_err().contains("maxCommands"));
    shell.set_limits(ShellLimits::default());
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("locale", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
}
