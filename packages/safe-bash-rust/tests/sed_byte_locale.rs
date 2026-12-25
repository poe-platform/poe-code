use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn dot_uses_locale_character_width() {
    // Recorded GNU sed 4.9 results; no reference executable runs in this suite.
    for (locale, input, expected) in [
        ("C", "é🙂\n", "XXXXXX\n"),
        ("C", "aéb\n", "XXXX\n"),
        ("POSIX", "é🙂\n", "XXXXXX\n"),
        ("C.UTF-8", "é🙂\n", "XX\n"),
        ("C.UTF-8", "aéb\n", "XXX\n"),
    ] {
        for dialect in ["", "-E"] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec_with_options(
                    &format!("sed {dialect} 's/./X/g'"),
                    ExecOptions {
                        stdin: Some(input.into()),
                        env: [("LC_ALL".into(), locale.into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale} {dialect}: {}", result.stderr);
            assert_eq!(
                result.stdout.as_bytes(),
                expected.as_bytes(),
                "{locale} {dialect}"
            );
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn byte_matches_preserve_captures_literals_and_unmatched_bytes() {
    use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};

    for (program, input, expected) in [
        (
            "s/./X/",
            "é🙂\n".as_bytes(),
            b"X\xa9\xf0\x9f\x99\x82\n".as_slice(),
        ),
        ("s/./X/2g", "é🙂\n".as_bytes(), b"\xc3XXXXX\n".as_slice()),
        (
            r"s/\(.\)/[\1]/g",
            "é\n".as_bytes(),
            b"[\xc3][\xa9]\n".as_slice(),
        ),
        ("s/./&/g;s/./X/g", "é\n".as_bytes(), b"XX\n".as_slice()),
        ("s/é/X/g", "é🙂\n".as_bytes(), "X🙂\n".as_bytes()),
        (r"s/.*/\U&/", "éa\n".as_bytes(), "éA\n".as_bytes()),
        ("s/./&/g", "é🙂\n".as_bytes(), "é🙂\n".as_bytes()),
        ("s/é*/X/g", "éé\n".as_bytes(), b"XX\n".as_slice()),
        ("s/[é]/X/g", "é\n".as_bytes(), b"XX\n".as_slice()),
        ("s/./é/g", b"ab\n".as_slice(), "éé\n".as_bytes()),
        ("/^..$/s/./X/g", "é\n".as_bytes(), b"XX\n".as_slice()),
        ("{s/./X/g;}", "é\n".as_bytes(), b"XX\n".as_slice()),
        ("s/./X/g", b"a\xff\0b\n".as_slice(), b"XXXX\n".as_slice()),
        ("s/./X/g", b"\xc3\xa9".as_slice(), b"XX".as_slice()),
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
                &format!("sed '{program}'"),
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(input)),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{program}: {}", result.stderr);
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{program}"
        );
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn locale_precedence_and_empty_values_select_byte_matching() {
    for (all, ctype, lang, expected) in [
        ("C", "C.UTF-8", "C.UTF-8", "XX\n"),
        ("C.UTF-8", "C", "C", "X\n"),
        ("", "POSIX", "C.UTF-8", "XX\n"),
        ("", "C.UTF-8", "C", "X\n"),
        ("", "", "C", "XX\n"),
        ("", "", "C.UTF-8", "X\n"),
        ("", "", "", "XX\n"),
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
                "sed 's/./X/g'",
                ExecOptions {
                    stdin: Some("é\n".into()),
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

#[test]
fn in_place_byte_matching_preserves_original_backup() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("printf 'é🙂\\n' >input; LC_ALL=C sed -i.bak 's/./X/g' input; cat input input.bak")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "XXXXXX\né🙂\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}
