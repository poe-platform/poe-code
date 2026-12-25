use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn unicode_letter_classes_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9, C.UTF-8 and C. No reference executable runs here.
    for dialect in ["", "-E"] {
        for (program, input, unicode, ascii) in [
            ("s/[[:alpha:]]/X/g", "éÅ中🙂\n", "XXX🙂\n", "éÅ中🙂\n"),
            ("s/[[:alpha:]]/X/g", "éÅA🙂\n", "XXX🙂\n", "éÅX🙂\n"),
            ("s/[[:upper:]]/X/g", "éÅA🙂\n", "éXX🙂\n", "éÅX🙂\n"),
            ("s/[[:lower:]]/X/g", "éÅa🙂\n", "XÅX🙂\n", "éÅX🙂\n"),
            ("s/[[:alnum:]]/X/g", "éÅ中7🙂\n", "XXXX🙂\n", "éÅ中X🙂\n"),
            ("s/[^[:alpha:]]/X/g", "éÅA🙂\n", "éÅAX\n", "XXXXAXXXX\n"),
            ("s/[[:upper:]!]/X/g", "éÅA!🙂\n", "éXXX🙂\n", "éÅXX🙂\n"),
            ("s/[[:upper:]z]/X/gi", "éÅAz🙂\n", "XXXX🙂\n", "éÅXX🙂\n"),
            ("/[[:upper:]]/s/./X/", "Å\né\n", "X\né\n", "Å\né\n"),
            ("{s/[[:alpha:]]/X/g;}", "éÅ中🙂\n", "XXX🙂\n", "éÅ中🙂\n"),
        ] {
            for (locale, expected) in [("C.UTF-8", unicode), ("C", ascii)] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let command = format!("sed {dialect} '{program}'");
                let result = shell
                    .exec_with_options(
                        &command,
                        ExecOptions {
                            stdin: Some(input.into()),
                            env: [("LC_ALL".into(), locale.into())].into(),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{locale} {command}: {}", result.stderr);
                assert_eq!(
                    result.stdout.as_bytes(),
                    expected.as_bytes(),
                    "{locale} {command}"
                );
                assert_eq!(result.stderr, "", "{locale} {command}");
                assert!(!result.used_typescript_bridge, "{command}");
            }
        }
    }
}

#[test]
fn character_locale_precedence_controls_letter_classes() {
    for (all, ctype, lang, expected) in [
        ("C", "C.UTF-8", "C.UTF-8", "éÅ中🙂\n"),
        ("C.UTF-8", "C", "C", "XXX🙂\n"),
        ("", "POSIX", "C.UTF-8", "éÅ中🙂\n"),
        ("", "C.UTF-8", "C", "XXX🙂\n"),
        ("", "", "C.UTF-8", "XXX🙂\n"),
        ("", "", "", "éÅ中🙂\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                "sed 's/[[:alpha:]]/X/g'",
                ExecOptions {
                    stdin: Some("éÅ中🙂\n".into()),
                    env: [
                        ("LC_ALL".into(), all.into()),
                        ("LC_CTYPE".into(), ctype.into()),
                        ("LANG".into(), lang.into()),
                    ]
                    .into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, expected, "{all}/{ctype}/{lang}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}
