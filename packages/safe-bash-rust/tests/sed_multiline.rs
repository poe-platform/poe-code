use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn multiline_substitutions_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9 outputs. No reference binary runs in this suite.
    for locale in ["C", "C.UTF-8"] {
        for dialect in ["", "-E"] {
            for flag in ["M", "m"] {
                for (options, program, input, expected) in [
                    ("", "N;s/^b/X/", "a\nb\n", "a\nX\n"),
                    ("", "N;s/a$/X/", "a\nb\n", "X\nb\n"),
                    ("", "N;s/./X/g", "a\nb\n", "X\nX\n"),
                    ("", "N;s/^/X/g", "a\nb\n", "Xa\nXb\n"),
                    ("", "N;s/$/X/g", "a\nb\n", "aX\nbX\n"),
                    ("", r"N;s/\`b/X/", "a\nb\n", "a\nb\n"),
                    ("", r"N;s/a\'/X/", "a\nb\n", "a\nb\n"),
                    ("", "s/./X/g", "a\0b\n", "XXX\n"),
                    ("", "N;s/[^a]/X/g", "a\nb\n", "a\nX\n"),
                    ("", "N;s/^B/X/i", "a\nb\n", "a\nX\n"),
                    ("", "N;s/^b/X/", "a\nb", "a\nX"),
                    ("", "N;s/a\\nb/X/", "a\nb\n", "X\n"),
                    ("-z", "N;s/^b/X/", "a\0b\0", "a\0X\0"),
                    ("-z", "N;s/a$/X/", "a\0b\0", "X\0b\0"),
                    ("-z", "N;s/./X/g", "a\0b\0", "X\0X\0"),
                    ("-z", "s/[^a]/X/g", "a\nb\0", "a\nX\0"),
                    ("-z", "N;s/[^a]/X/g", "a\0b\0", "a\0X\0"),
                    ("-z", "s/^b/X/", "a\nb\0", "a\nb\0"),
                    ("-z", "s/./X/g", "a\nb\0", "X\nX\0"),
                ] {
                    let mut shell = Shell::new(
                        Arc::new(MemoryVfs::new().fuse()),
                        ShellOptions {
                            mode: BackendMode::NativeOnly,
                            ..Default::default()
                        },
                    );
                    let program = program.replace('\'', "'\\''");
                    let command = format!("sed {dialect} {options} '{program}{flag}'");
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
}

#[test]
fn multiline_empty_patterns_retain_flags_and_reject_new_modifiers() {
    for (program, expected, succeeds) in [
        ("N;s/^b/b/M;s//X/", "a\nX\n", true),
        ("N;s/^b/b/m;//p", "a\nb\na\nb\n", true),
        ("N;s/a/a/;s//X/M", "", false),
        ("N;s/a/a/;s//X/m", "", false),
        ("N;s/^b/X/", "a\nb\n", true),
        ("N;s/a$/X/", "a\nb\n", true),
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
                    stdin: Some("a\nb\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            result.exit_code == 0,
            succeeds,
            "{program}: {}",
            result.stderr
        );
        assert_eq!(result.stdout, expected, "{program}");
        assert_eq!(result.stderr.is_empty(), succeeds, "{program}");
        assert!(!result.used_typescript_bridge);
    }
}
