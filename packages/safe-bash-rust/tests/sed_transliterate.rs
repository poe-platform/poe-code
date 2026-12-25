use safe_bash_rust::{
    BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions,
    vfs::{bytes_to_stream_string, stream_string_to_bytes},
};
use std::sync::Arc;

#[test]
fn translation_sets_match_recorded_gnu_49_bytes_and_statuses() {
    // Recorded GNU sed 4.9; no reference executable runs in this suite.
    for (locale, program, input, status, expected) in [
        ("C", "y/éÅ/EA/", "éÅ\n".as_bytes(), 1, b"".as_slice()),
        ("C", "y/éÅ/EA/", "éÅA🙂\n".as_bytes(), 1, b""),
        (
            "C",
            "y/éÅ/ABCD/",
            "éÅA🙂\n".as_bytes(),
            0,
            "CBCDA🙂\n".as_bytes(),
        ),
        ("POSIX", "{ y/éÅ/ABCD/; }", "éÅ\n".as_bytes(), 0, b"CBCD\n"),
        (
            "C.UTF-8",
            "y/éÅ/EA/",
            "éÅA🙂\n".as_bytes(),
            0,
            "EAA🙂\n".as_bytes(),
        ),
        ("C.UTF-8", "y/éÅ/ABCD/", "éÅA🙂\n".as_bytes(), 1, b""),
        ("C", "y/é/ab/", b"\xc3\xa9\xff\xc3\0\n", 0, b"ab\xffa\0\n"),
        ("C", "y/AB/é/", b"AB\n", 0, "é\n".as_bytes()),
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
                    env: [("LC_ALL".into(), locale.into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, status, "{locale} {program}: {result:?}");
        assert_eq!(
            stream_string_to_bytes(&result.stdout),
            expected,
            "{locale} {program}"
        );
        if status == 0 {
            assert_eq!(result.stderr, "", "{locale} {program}");
        } else {
            assert!(result.stderr.contains("different lengths"), "{result:?}");
        }
        assert!(!result.used_typescript_bridge, "{locale} {program}");
    }
}

#[test]
fn translation_uses_nonempty_locale_precedence() {
    for (all, ctype, lang, status, expected) in [
        ("C", "C.UTF-8", "C.UTF-8", 1, ""),
        ("C.UTF-8", "C", "C", 0, "EA\n"),
        ("", "POSIX", "C.UTF-8", 1, ""),
        ("", "C.UTF-8", "C", 0, "EA\n"),
        ("", "", "C", 1, ""),
        ("", "", "C.UTF-8", 0, "EA\n"),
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
                "sed 'y/éÅ/EA/'",
                ExecOptions {
                    stdin: Some("éÅ\n".into()),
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
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (status, expected),
            "{all:?} {ctype:?} {lang:?}: {result:?}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
