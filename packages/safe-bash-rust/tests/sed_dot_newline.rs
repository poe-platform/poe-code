use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU sed 4.9 outputs; these tests never run a reference executable.
#[test]
fn sed_dot_matches_newlines_in_appended_pattern_space() {
    for locale in ["C", "C.UTF-8"] {
        for dialect in ["", "-E"] {
            for (program, expected) in [
                ("N;s/./X/g", "XXX\n"),
                ("N;s/a.b/X/", "X\n"),
                ("N;/a.b/s/b/X/", "a\nX\n"),
                ("N;s/^b/X/", "a\nb\n"),
                ("N;s/a$/X/", "a\nb\n"),
                (r"N;s/\./X/g", "a\nb\n"),
                ("N;s/[.]/X/g", "a\nb\n"),
            ] {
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
                            stdin: Some("a\nb\n".into()),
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
fn sed_dot_matches_newlines_inside_null_delimited_records() {
    for locale in ["C", "C.UTF-8"] {
        for dialect in ["", "-E"] {
            let mut shell = Shell::new(
                Arc::new(MemoryVfs::new().fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let command = format!("sed {dialect} -z 's/./X/g'");
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some("a\nb\0c\n\0".into()),
                        env: [("LC_ALL".into(), locale.into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{locale} {command}: {}", result.stderr);
            assert_eq!(result.stdout.as_bytes(), b"XXX\0XX\0", "{locale} {command}");
            assert_eq!(result.stderr, "", "{locale} {command}");
            assert!(!result.used_typescript_bridge, "{command}");
        }
    }
}
