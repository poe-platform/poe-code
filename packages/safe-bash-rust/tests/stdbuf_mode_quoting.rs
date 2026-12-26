use safe_bash_rust::Shell;

#[test]
fn stdbuf_mode_quoting_follows_character_locale() {
    // Recorded GNU coreutils 9.7 C-locale mode diagnostics. UTF-8 retains
    // Safe Bash's Unicode display and ASCII quotation marks.
    for (mode, escaped) in [
        ("\u{a0}L", "\\302\\240L"),
        ("\u{2003}1", "\\342\\200\\2031"),
    ] {
        for (env, display) in [
            ("LC_ALL=C LC_CTYPE=C.UTF-8", escaped),
            ("LC_ALL=POSIX", escaped),
            ("LC_ALL='' LC_CTYPE=C LANG=C.UTF-8", escaped),
            ("", escaped),
            ("LC_ALL=C.UTF-8 LC_CTYPE=C", mode),
            ("LC_ALL='' LC_CTYPE=C.utf8 LANG=C", mode),
            ("LANG=C.UTF-8", mode),
        ] {
            for option in [
                format!("-o '{mode}'"),
                format!("'-o{mode}'"),
                format!("'--output={mode}'"),
                format!("-i '{mode}'"),
                format!("'--error={mode}'"),
            ] {
                let (mut shell, _) = Shell::with_memory_fs();
                let result = shell
                    .exec(&format!(
                        "{env} stdbuf {option} sh -c 'touch /child-ran; printf child'"
                    ))
                    .unwrap();
                assert_eq!(result.exit_code, 125, "{env} {option}");
                assert_eq!(result.stdout, "", "{env} {option}");
                assert_eq!(
                    result.stderr,
                    format!("stdbuf: invalid mode '{display}'\n"),
                    "{env} {option}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(shell.exec("test -e /child-ran").unwrap().exit_code, 1);
            }
        }
    }
}

#[test]
fn stdbuf_invalid_short_options_keep_complete_codepoints_in_both_locales() {
    for locale in ["C", "C.UTF-8"] {
        for option in ["é", "😀", "𐐀"] {
            let (mut shell, _) = Shell::with_memory_fs();
            let result = shell
                .exec(&format!(
                    "LC_ALL={locale} stdbuf '-{option}suffix' printf child"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 125);
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                format!(
                    "stdbuf: invalid option -- '{option}'\nTry 'stdbuf --help' for more information.\n"
                )
            );
            assert!(!result.used_typescript_bridge);
        }
    }
}
