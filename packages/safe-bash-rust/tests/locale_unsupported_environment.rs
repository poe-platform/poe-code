use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn locale_reports_unsupported_environment_without_failing_or_replacing_values() {
    // Recorded glibc 2.39 diagnostics, using the virtual command name.
    // Keep the recorded escaped values and the virtual LANGUAGE omission.
    const DIAGNOSTICS: &str = concat!(
        "locale: Cannot set LC_CTYPE to default locale: No such file or directory\n",
        "locale: Cannot set LC_MESSAGES to default locale: No such file or directory\n",
        "locale: Cannot set LC_ALL to default locale: No such file or directory\n",
    );
    for (lang, unquoted, quoted, stderr) in [
        (
            "audit $x;|&()<>~\"'\\`\t\n",
            concat!(r#"audit\ \$x\;\|\&\(\)\<\>\~\"\'\\\`"#, "\\\t\\\n"),
            concat!(r#"audit \$x;|&()<>~\"'\\\`"#, "\t\n"),
            DIAGNOSTICS,
        ),
        ("C", "C", "C", ""),
        ("C.UTF-8", "C.UTF-8", "C.UTF-8", ""),
        // This profile is supported virtually; it requires no host installation.
        ("en_US.UTF-8", "en_US.UTF-8", "en_US.UTF-8", ""),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                env: [("LANG".into(), lang.into())].into(),
                ..Default::default()
            },
        );
        let result = shell.exec("locale").unwrap();
        assert_eq!(result.exit_code, 0, "LANG={lang:?}");
        assert_eq!(result.stderr, stderr, "LANG={lang:?}");
        assert_eq!(
            result.stdout,
            format!(
                concat!(
                    "LANG={0}\nLC_CTYPE=\"{1}\"\nLC_NUMERIC=\"{1}\"\n",
                    "LC_TIME=\"{1}\"\nLC_COLLATE=\"{1}\"\nLC_MONETARY=\"{1}\"\n",
                    "LC_MESSAGES=\"{1}\"\nLC_PAPER=\"{1}\"\nLC_NAME=\"{1}\"\n",
                    "LC_ADDRESS=\"{1}\"\nLC_TELEPHONE=\"{1}\"\n",
                    "LC_MEASUREMENT=\"{1}\"\nLC_IDENTIFICATION=\"{1}\"\nLC_ALL=\n",
                ),
                unquoted, quoted
            ),
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_environment_diagnostics_follow_effective_category_precedence() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (environment, stderr) in [
        ("LANG=invalid LC_ALL=C", ""),
        (
            "LANG=invalid LC_CTYPE=C LC_MESSAGES=POSIX",
            "locale: Cannot set LC_ALL to default locale: No such file or directory\n",
        ),
        (
            "LANG=C LC_CTYPE=invalid",
            concat!(
                "locale: Cannot set LC_CTYPE to default locale: No such file or directory\n",
                "locale: Cannot set LC_ALL to default locale: No such file or directory\n",
            ),
        ),
        (
            "LANG=C LC_MESSAGES=invalid",
            concat!(
                "locale: Cannot set LC_MESSAGES to default locale: No such file or directory\n",
                "locale: Cannot set LC_ALL to default locale: No such file or directory\n",
            ),
        ),
        ("LANG=C LC_CTYPE='' LC_ALL=''", ""),
    ] {
        let result = shell.exec(&format!("{environment} locale")).unwrap();
        assert_eq!(result.exit_code, 0, "{environment}");
        assert_eq!(result.stderr, stderr, "{environment}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_unsupported_environment_preserves_virtual_lists_and_execution_limits() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            env: [("LANG".into(), "invalid".into())].into(),
            ..Default::default()
        },
    );
    for (command, stdout) in [
        (
            "locale -a",
            "C\nC.utf8\nC.UTF-8\nPOSIX\nen_US.utf8\nen_US.UTF-8\nUTF-8\n",
        ),
        ("locale -m", "ANSI_X3.4-1968\nASCII\nISO-8859-1\nUTF-8\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, stdout);
        assert!(!result.used_typescript_bridge);
    }
    shell.set_limits(ShellLimits {
        max_commands: 0,
        ..Default::default()
    });
    assert!(shell.exec("locale").unwrap_err().contains("maxCommands"));
    shell.set_limits(ShellLimits {
        max_output_bytes: 32,
        ..Default::default()
    });
    assert!(shell.exec("locale").unwrap_err().contains("maxOutputBytes"));
    let token = CancellationToken::default();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("locale", Default::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
}
