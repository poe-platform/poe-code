use safe_bash_rust::{BackendMode, CancellationToken, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

// Recorded GNU glibc 2.39 output, retained from the locale command's
// category-cases.json and profile-cases.json. No host locale calls in tests.
const C_MONETARY: &str = include_str!("fixtures/locale-monetary-c.txt");
const US_MONETARY: &str = include_str!("fixtures/locale-monetary-en-us.txt");

#[test]
fn locale_monetary_categories_and_every_keyword_match_recorded_bytes() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (profile, recorded) in [("C", C_MONETARY), ("en_US.UTF-8", US_MONETARY)] {
        let plain: String = recorded
            .lines()
            .map(|line| format!("{}\n", line.split_once('=').unwrap().1.trim_matches('"')))
            .collect();
        for (flags, expected) in [
            ("", plain.clone()),
            ("-k", recorded.to_owned()),
            ("-c", format!("LC_MONETARY\n{plain}")),
            ("-ck", format!("LC_MONETARY\n{recorded}")),
        ] {
            let script = format!("LC_ALL={profile} locale {flags} LC_MONETARY");
            let result = shell.exec(&script).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{script}"
            );
            assert_eq!(result.stdout, expected, "{script}");
            assert!(!result.used_typescript_bridge);
        }
        for line in recorded.lines() {
            let (keyword, value) = line.split_once('=').unwrap();
            for (flags, expected) in [
                ("", format!("{}\n", value.trim_matches('"'))),
                ("-k", format!("{line}\n")),
                ("-ck", format!("LC_MONETARY\n{line}\n")),
            ] {
                let script = format!("LC_ALL={profile} locale {flags} {keyword}");
                let result = shell.exec(&script).unwrap();
                assert_eq!(
                    (result.exit_code, result.stderr.as_str()),
                    (0, ""),
                    "{script}"
                );
                assert_eq!(result.stdout, expected, "{script}");
                assert!(!result.used_typescript_bridge);
            }
        }
    }
}

#[test]
fn locale_monetary_profiles_follow_category_precedence() {
    let (mut shell, _) = Shell::with_memory_fs();
    for (env, expected) in [
        (
            "LC_ALL=C LANG=en_US.UTF-8 LC_MONETARY=en_US.UTF-8",
            C_MONETARY.to_owned(),
        ),
        (
            "LC_ALL= LC_MONETARY=POSIX LANG=en_US.UTF-8",
            C_MONETARY.to_owned(),
        ),
        ("LC_ALL= LC_MONETARY= LANG=C", C_MONETARY.to_owned()),
        (
            "LC_ALL= LC_MONETARY=en_US.utf8 LANG=C",
            US_MONETARY.to_owned(),
        ),
        (
            "LC_ALL= LC_MONETARY= LANG=en_US.UTF-8",
            US_MONETARY.to_owned(),
        ),
        (
            "LC_ALL= LC_MONETARY=C.UTF-8 LC_CTYPE=C LANG=en_US.UTF-8",
            C_MONETARY.replace("ANSI_X3.4-1968", "UTF-8"),
        ),
        (
            "LC_ALL=C.utf8",
            C_MONETARY.replace("ANSI_X3.4-1968", "UTF-8"),
        ),
    ] {
        let script = format!("{env} locale -k LC_MONETARY");
        let result = shell.exec(&script).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{script}"
        );
        assert_eq!(result.stdout, expected, "{script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_monetary_does_not_invent_unknown_profile_data() {
    let (mut shell, _) = Shell::with_memory_fs();
    for operand in ["LC_MONETARY", "currency_symbol", "monetary-codeset"] {
        let result = shell
            .exec(&format!("LC_ALL=fr_FR.UTF-8 locale -k {operand}"))
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            "locale: unsupported LC_MONETARY locale 'fr_FR.UTF-8'\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_neighboring_c_profile_keywords_are_unchanged() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell
        .exec("LC_ALL=C locale -k charmap decimal_point thousands_sep grouping")
        .unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "charmap=\"ANSI_X3.4-1968\"\ndecimal_point=\".\"\nthousands_sep=\"\"\ngrouping=-1\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn locale_monetary_preserves_output_limits_and_cancellation() {
    let (mut shell, _) = Shell::with_memory_fs();
    shell.set_limits(ShellLimits {
        max_output_bytes: 64,
        ..Default::default()
    });
    let error = shell.exec("LC_ALL=C locale -k LC_MONETARY").unwrap_err();
    assert!(error.contains("maxOutputBytes"), "{error}");
    let token = CancellationToken::new();
    token.cancel();
    let error = shell
        .exec_cancellable("LC_ALL=C locale -k LC_MONETARY", Default::default(), token)
        .unwrap_err();
    assert!(error.contains("cancelled"), "{error}");
}
