use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sed_buffer_anchors_match_recorded_gnu_49() {
    // Recorded GNU sed 4.9 outputs, including the literal apostrophe from \x27.
    // All commands execute natively against an in-memory filesystem.
    for (program, input, expected) in [
        (r"N;s/\`a/X/;s/b\'/Y/", "a\nb\n", "X\nY\n"),
        (r"N;s/\`a/X/;s/b\x27/Y/", "a\nb\n", "X\nb\n"),
        (r"s/\`a/X/", "a\nb\n", "X\nb\n"),
        (r"s/b\'/Y/", "a\nb\n", "a\nY\n"),
        (r"N;s/\`b/X/;s/a\'/Y/", "a\nb\n", "a\nb\n"),
        (r"N;s/\`a/X/m;s/b\'/Y/m", "a\nb\n", "X\nY\n"),
        (r"N;s/\`b/X/m;s/a\'/Y/m", "a\nb\n", "a\nb\n"),
        (r"N;s/^b/X/m;s/a$/Y/m", "a\nb\n", "Y\nX\n"),
        (r"N;s/a\'/X/", "a\n\n", "a\n\n"),
        (r"N;s/\'/!/g", "a\n\n", "a\n!\n"),
        (r"N;s/^a/X/;s/b$/Y/", "a\nb\n", "X\nY\n"),
        (r"N;s/\`/X/g;s/\'/Y/g", "a\nb\n", "Xa\nbY\n"),
        (r"N;/\`a/s/b\'/Y/", "a\nb\n", "a\nY\n"),
        (r"N;/b\'/s/\`a/X/", "a\nb\n", "X\nb\n"),
        (r"s/\`/X/;s/\'/Y/", "\n", "XY\n"),
        (r"s/\`a/X/;s/b\'/Y/", "ab", "XY"),
        (r"N;s/\`a/X/;s/b\'/Y/", "a\0\nb\n", "X\0\nY\n"),
        (r"s/[\`']/X/g", "`'a\n", "XXa\n"),
        (r"s/`/X/;s/'/Y/", "`'a\n", "XYa\n"),
        (r"s/\\`/X/;s/\\'/Y/", "\\`\\'a\n", "XYa\n"),
    ] {
        for flags in ["", "-E"] {
            for locale in ["C", "C.UTF-8"] {
                let mut shell = Shell::new(
                    Arc::new(MemoryVfs::new().fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec_with_options(
                        &format!("sed {flags} '{}'", program.replace('\'', "'\\''")),
                        ExecOptions {
                            stdin: Some(input.into()),
                            env: [("LC_ALL".into(), locale.into())].into(),
                            ..Default::default()
                        },
                    )
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{locale} {flags} {program}: {result:?}"
                );
                assert_eq!(result.stderr, "", "{locale} {flags} {program}");
                assert!(!result.used_typescript_bridge, "{program}");
                assert_eq!(result.stdout, expected, "{locale} {flags} {program}");
            }
        }
    }
}
