use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded on x86_64 Linux, GNU glibc 2.39, LC_ALL=C. The virtual C/POSIX
// profile is fixed; these bytes do not describe the build host's locale tables.
const C_CTYPE: &str = include_str!("fixtures/locale-ctype-c-glibc-2.39.txt");

#[test]
fn c_ctype_category_and_every_keyword_match_recorded_glibc_bytes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let plain = C_CTYPE
        .lines()
        .map(|line| line.split_once('=').unwrap().1.replace('"', "") + "\n")
        .collect::<String>();
    for (flags, expected) in [
        ("-k", C_CTYPE.to_string()),
        ("-ck", format!("LC_CTYPE\n{C_CTYPE}")),
        ("", plain.clone()),
        ("-c", format!("LC_CTYPE\n{plain}")),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C locale {flags} LC_CTYPE"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
    }
    for line in C_CTYPE.lines() {
        let (keyword, value) = line.split_once('=').unwrap();
        let plain = value.replace('"', "");
        for (flags, expected) in [
            ("-k", format!("{line}\n")),
            ("-ck", format!("LC_CTYPE\n{line}\n")),
            ("", format!("{plain}\n")),
            ("-c", format!("LC_CTYPE\n{plain}\n")),
        ] {
            let script = format!("LC_ALL=C locale {flags} {keyword}");
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{script}");
            assert_eq!(result.stdout, expected, "{script}");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn c_ctype_profile_respects_locale_precedence_and_neighboring_keywords() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for env in [
        "LC_ALL=POSIX",
        "LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8",
        "LC_ALL='' LC_CTYPE=C LANG=C.UTF-8",
        "LC_ALL='' LC_CTYPE='' LANG=C",
    ] {
        let result = shell.exec(&format!("{env} locale -k LC_CTYPE")).unwrap();
        assert_eq!(result.exit_code, 0, "{env}");
        assert_eq!(result.stderr, "", "{env}");
        assert_eq!(result.stdout, C_CTYPE, "{env}");
        assert!(!result.used_typescript_bridge);
    }
    for (script, expected) in [
        (
            "LC_ALL=C locale -ck charmap decimal_point grouping",
            "LC_CTYPE\ncharmap=\"ANSI_X3.4-1968\"\nLC_NUMERIC\ndecimal_point=\".\"\nLC_NUMERIC\ngrouping=-1\n",
        ),
        (
            "LC_ALL=C.UTF-8 LC_CTYPE=C locale -k charmap mb_cur_max",
            "charmap=\"UTF-8\"\nmb_cur_max=6\n",
        ),
        (
            "LC_ALL='' LC_CTYPE=C.UTF-8 LANG=C locale charmap",
            "UTF-8\n",
        ),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}");
        assert_eq!(result.stderr, "", "{script}");
        assert_eq!(result.stdout, expected, "{script}");
        assert!(!result.used_typescript_bridge);
    }
    for locale in ["C.UTF-8", "en_US.UTF-8", "en_US.ISO-8859-1"] {
        let result = shell
            .exec(&format!("LC_ALL={locale} locale ctype-width"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{locale}");
        assert_eq!(result.stdout, "", "{locale}");
        assert_eq!(result.stderr, "locale: unknown name \"ctype-width\"\n");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn c_ctype_queries_retain_output_limits_and_cancellation() {
    use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};

    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_output_bytes: 16,
        ..Default::default()
    });
    assert!(
        shell
            .exec("LC_ALL=C locale -k LC_CTYPE")
            .unwrap_err()
            .contains("maxOutputBytes")
    );
    shell.set_limits(ShellLimits::default());
    let cancel = CancellationToken::new();
    cancel.cancel();
    assert!(
        shell
            .exec_cancellable(
                "LC_ALL=C locale -k LC_CTYPE",
                ExecOptions::default(),
                cancel,
            )
            .unwrap_err()
            .contains("cancelled")
    );
}
