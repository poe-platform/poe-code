use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

// Recorded GNU sed 4.9, LC_ALL=C; no reference executable is used by these tests.
#[test]
fn sed_repeat_star_follows_the_selected_dialect() {
    for (option, program, input, status, expected) in [
        ("", r"s/a**/X/g", "aa b\n", 1, ""),
        ("", r"s/a\+*/X/g", "aa b\n", 1, ""),
        ("", r"s/a\{1,2\}*/X/g", "aa b\n", 1, ""),
        ("", r"s/a\?*/X/g", "aa b\n", 1, ""),
        ("", r"/a**/p", "aa b\n", 1, ""),
        ("-E", r"s/a**/X/g", "aa b\n", 0, "X XbX\n"),
        ("", r"s/a\+\?/X/g", "aa b\n", 0, "X XbX\n"),
        ("", r"s/a*\+/X/g", "aa b\n", 0, "X XbX\n"),
        ("", r"s/\(a*\)*/X/g", "aa b\n", 0, "X XbX\n"),
        ("", r"s/a\**/X/g", "aa** b\n", 0, "XX b\n"),
        ("", r"s/[a*]*/X/g", "aa** b\n", 0, "X XbX\n"),
        ("", r"s/**/X/g", "** b\n", 0, "X XbX\n"),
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
                &format!("sed {option} '{program}' <<'INPUT'\n{input}INPUT\n"),
                ExecOptions {
                    cwd: Some("/".into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (status, expected),
            "{option} {program}: {result:?}"
        );
        if status == 0 {
            assert_eq!(result.stderr, "", "{program}");
        } else {
            assert!(
                result.stderr.contains("repetition"),
                "{program}: {}",
                result.stderr
            );
        }
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn invalid_sed_repetition_does_not_publish_in_place_output_or_backup() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'aa b\\n' >input; printf 'previous\\n' >input.bak")
            .unwrap()
            .exit_code,
        0
    );
    let entries = shell.exec("ls -1A").unwrap().stdout;
    for pattern in [r"a**", r"a\+*", r"a\{1,2\}*"] {
        let result = shell
            .exec(&format!("sed -i.bak 's/{pattern}/X/g' input"))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{pattern}: {result:?}");
        assert_eq!(result.stdout, "");
        assert!(!result.used_typescript_bridge);
        let files = shell.exec("cat input input.bak").unwrap();
        assert_eq!(files.stdout, "aa b\nprevious\n");
        assert_eq!(shell.exec("ls -1A").unwrap().stdout, entries);
    }
}
