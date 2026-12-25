use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell(env: &[(&str, &str)]) -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            env: env
                .iter()
                .map(|(k, v)| ((*k).into(), (*v).into()))
                .collect(),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn fmt_utf8_locales_match_recorded_gnu_9_10_and_9_7_ascii_output() {
    // Both reference versions recorded this output for the three reported
    // locales. Keep the regression independent of host locale catalogs/binaries.
    for locale in [
        "C.UTF-8@modifier",
        "fr_FR.UTF-8",
        "de_DE.utf8",
        "C",
        "POSIX",
        "C.UTF-8",
        "C.utf8",
        "en_US.UTF-8",
        "en_US.utf8",
        "fr_FR.uTf-8@euro",
        "invented.UTF-8",
    ] {
        for options in ["-w12", "-s -w12", "-u -w12"] {
            let result = shell(&[("LC_ALL", locale)])
                .exec(&format!(
                    "printf 'one two three four five\\n' | fmt {options}"
                ))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "one two\nthree\nfour five\n", ""),
                "{locale} {options}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn fmt_locale_precedence_selects_diagnostic_quotes() {
    for (env, quoted) in [
        (vec![("LC_ALL", "C.UTF-8@modifier")], "‘é’"),
        (vec![("LC_ALL", "fr_FR.UTF-8"), ("LC_CTYPE", "C")], "‘é’"),
        (
            vec![("LC_ALL", ""), ("LC_CTYPE", "de_DE.utf8"), ("LANG", "C")],
            "‘é’",
        ),
        (vec![("LANG", "ja_JP.UTF-8")], "‘é’"),
        (
            vec![("LC_ALL", "C"), ("LC_CTYPE", "fr_FR.UTF-8")],
            "'\\303\\251'",
        ),
        (
            vec![("LC_CTYPE", "POSIX"), ("LANG", "fr_FR.UTF-8")],
            "'\\303\\251'",
        ),
        (
            vec![("LC_ALL", ""), ("LC_CTYPE", ""), ("LANG", "")],
            "'\\303\\251'",
        ),
        (vec![], "'\\303\\251'"),
    ] {
        let result = shell(&env).exec("fmt -wé").unwrap();
        assert_eq!(result.exit_code, 1, "{env:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            format!("fmt: invalid width: {quoted}\n"),
            "{env:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn fmt_utf8_locale_keeps_byte_wrapping_and_information_options() {
    for locale in ["C", "C.UTF-8@modifier", "fr_FR.UTF-8", "de_DE.utf8"] {
        let mut shell = shell(&[("LC_ALL", locale)]);
        // The UTF-8 word uses four bytes; fmt does not wrap by display width.
        let result = shell.exec("printf 'éé aa bb\\n' | fmt -w5").unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "éé\naa bb\n", "")
        );
        assert!(!result.used_typescript_bridge);
        for option in ["--help", "--version"] {
            let result = shell.exec(&format!("fmt {option} /missing")).unwrap();
            assert_eq!(result.exit_code, 0, "{locale} {option}");
            assert_eq!(result.stderr, "");
            if option == "--help" {
                assert!(result.stdout.starts_with("Usage: fmt "));
            } else {
                assert_eq!(result.stdout, "fmt (virtual-bash)\n");
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn fmt_rejects_encodings_outside_the_supported_profile() {
    for locale in [
        "fr_FR.ISO-8859-1",
        "fr_FR.UTF-16",
        "fr_FR.UTF-8x",
        "host-default",
    ] {
        let result = shell(&[("LC_ALL", locale), ("LANG", "C.UTF-8")])
            .exec("printf 'one two three four five\\n' | fmt -w12")
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (1, "", "fmt: Unavailable fmt byte/locale profile\n"),
            "{locale}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
