use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn nl_regex_locale_matches_recorded_gnu_results() {
    // Recorded with GNU coreutils 9.7 and 9.10, TZ=UTC0. Reference
    // executables are not used at test time; exercise the public native route.
    let input = "a\naa\nabab\nword\né\nЖ\n中\n\n";
    let alpha_ascii = "     1\ta\n     2\taa\n     3\tabab\n     4\tword\n       é\n       Ж\n       中\n       \n";
    let alpha_unicode = "     1\ta\n     2\taa\n     3\tabab\n     4\tword\n     5\té\n     6\tЖ\n     7\t中\n       \n";
    let dot_bytes =
        "     1\ta\n       aa\n       abab\n       word\n       é\n       Ж\n       中\n       \n";
    let dot_unicode = "     1\ta\n       aa\n       abab\n       word\n     2\té\n     3\tЖ\n     4\t中\n       \n";
    for (env, unicode) in [
        ("LC_ALL=C", false),
        ("LC_ALL=POSIX", false),
        ("LC_ALL=C.UTF-8", true),
        ("LC_ALL=C.utf8", true),
        ("LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8", false),
        ("LC_ALL=C.UTF-8 LC_CTYPE=C LANG=C", true),
        ("LC_ALL= LC_CTYPE=C LANG=C.UTF-8", false),
        ("LC_ALL= LC_CTYPE=C.UTF-8 LANG=C", true),
        ("LC_ALL= LC_CTYPE= LANG=C", false),
        ("LC_ALL= LC_CTYPE= LANG=C.UTF-8", true),
        ("LC_ALL= LC_CTYPE= LANG=", false),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for (pattern, expected) in [
            (
                "[[:alpha:]]",
                if unicode { alpha_unicode } else { alpha_ascii },
            ),
            ("^.$", if unicode { dot_unicode } else { dot_bytes }),
        ] {
            let script = format!("{env} TZ=UTC0 nl -b 'p{pattern}'");
            let result = shell
                .exec_with_options(
                    &script,
                    ExecOptions {
                        stdin: Some(input.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{script}"
            );
            assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{script}");
            assert!(!result.used_typescript_bridge, "{script}");
        }
    }
}

#[test]
fn nl_unicode_classes_preserve_negation_and_mixed_brackets() {
    // Additional controls recorded with GNU coreutils 9.4, LC_ALL=C.UTF-8.
    for (pattern, expected) in [
        (
            "[[:lower:]]",
            "     1\té\n       Ж\n       中\n       7\n       !\n       🙂\n",
        ),
        (
            "[[:upper:]]",
            "       é\n     1\tЖ\n       中\n       7\n       !\n       🙂\n",
        ),
        (
            "[[:alnum:]]",
            "     1\té\n     2\tЖ\n     3\t中\n     4\t7\n       !\n       🙂\n",
        ),
        (
            "[^[:alpha:]]",
            "       é\n       Ж\n       中\n     1\t7\n     2\t!\n     3\t🙂\n",
        ),
        (
            "[[:alpha:]!]",
            "     1\té\n     2\tЖ\n     3\t中\n       7\n     4\t!\n       🙂\n",
        ),
        (
            "[[:digit:]]",
            "       é\n       Ж\n       中\n     1\t7\n       !\n       🙂\n",
        ),
    ] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("LC_ALL=C.UTF-8 nl -b 'p{pattern}'"),
                ExecOptions {
                    stdin: Some("é\nЖ\n中\n7\n!\n🙂\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{pattern}"
        );
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{pattern}");
        assert!(!result.used_typescript_bridge, "{pattern}");
    }
}

#[test]
fn nl_all_sections_use_the_locale_and_preserve_regex_refusals() {
    for locale in ["C", "C.UTF-8"] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!(
                    "LC_ALL={locale} nl -h 'p[[:alpha:]]' -b 'p[[:alpha:]]' -f 'p[[:alpha:]]'"
                ),
                ExecOptions {
                    stdin: Some("\\:\\:\\:\né\n\\:\\:\né\n\\:\né\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            result.stdout,
            if locale == "C" {
                "\n       é\n\n       é\n\n       é\n"
            } else {
                "\n     1\té\n\n     1\té\n\n     1\té\n"
            }
        );
        assert!(!result.used_typescript_bridge);
        for (pattern, error) in [
            ("[", "nl: unterminated bracket expression\n"),
            ("[[:bogus:]]", "nl: unsupported character class 'bogus'\n"),
        ] {
            let result = shell
                .exec(&format!("LC_ALL={locale} nl -b 'p{pattern}'"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "", error),
                "{locale} {pattern}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn csplit_shared_bre_parser_keeps_byte_and_unicode_matching() {
    for (locale, expected) in [("C", "3\n2\né\nA\n"), ("C.UTF-8", "0\n5\né\nA\n")] {
        let (mut shell, _) = Shell::with_memory_fs();
        let result = shell
            .exec_with_options(
                &format!("LC_ALL={locale} csplit - '/[[:alpha:]]/'; cat xx00 xx01"),
                ExecOptions {
                    stdin: Some("é\nA\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected, "{locale}");
        assert!(!result.used_typescript_bridge);
    }
}
