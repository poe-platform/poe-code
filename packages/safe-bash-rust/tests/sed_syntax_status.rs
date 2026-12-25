use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn malformed_programs_return_recorded_gnu_syntax_status() {
    // GNU sed 4.9: these malformed programs produce no stdout and exit 1.
    for (locale, program) in [
        ("C", "0p"),
        ("C", "0,2p"),
        ("C", r"s/a/\1/p"),
        ("C", "s/"),
        ("C", "N;s/\n/:/g"),
        ("C.UTF-8", "y/éÅ/ABCD/"),
        ("C", "}"),
        ("C", "b missing"),
    ] {
        let result = shell()
            .exec(&format!(
                "LC_ALL={locale} sed -n '{program}' <<'INPUT'\na\nb\nc\nd\ne\nINPUT\n"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1, "{locale} {program:?}: {result:?}");
        assert_eq!(result.stdout, "", "{locale} {program:?}");
        assert!(result.stderr.starts_with("sed: "), "{result:?}");
        assert!(!result.used_typescript_bridge, "{program:?}");
    }
}

#[test]
fn malformed_in_place_programs_preserve_files_and_backups() {
    for option in ["-i", "-i.bak"] {
        for program in ["s/", r"s/a/\1/", "0p", "y/ab/c/"] {
            let mut shell = shell();
            let setup = shell
                .exec("printf 'a\\n' >a; chmod 640 a; printf 'previous\\n' >a.bak; chmod 600 a.bak")
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let before = shell.exec("stat -c '%i %a %s' a a.bak; ls -1A").unwrap();
            assert_eq!(before.exit_code, 0, "{before:?}");
            let result = shell
                .exec(&format!("LC_ALL=C sed {option} '{program}' a"))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{option} {program}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.starts_with("sed: "), "{result:?}");
            assert!(!result.used_typescript_bridge);
            let after = shell.exec("stat -c '%i %a %s' a a.bak; ls -1A").unwrap();
            assert_eq!(after.exit_code, 0, "{after:?}");
            assert_eq!(after.stdout, before.stdout, "{option} {program}");
            let bytes = shell.exec("cat a a.bak").unwrap();
            assert_eq!(bytes.exit_code, 0, "{bytes:?}");
            assert_eq!(bytes.stdout, "a\nprevious\n", "{option} {program}");
        }
    }
}

#[test]
fn valid_dialects_locales_and_byte_output_keep_recorded_results() {
    // Recorded GNU sed 4.9 controls; no reference executable runs in the suite.
    for (locale, args, input, expected) in [
        ("C", r"'s/\(a\)/\1\1/'", "a\n", "aa\n"),
        ("C", r"-E 's/(a)/\1\1/'", "a\n", "aa\n"),
        ("C", r"'N;s/\n/:/g'", "a\nb\n", "a:b\n"),
        ("C", "-n '0,/b/p'", "a\nb\nc\n", "a\nb\n"),
        ("C.UTF-8", "'y/éÅ/AB/'", "éÅ\n", "AB\n"),
        ("C", "'s/a/A/'", "a\0b\n", "A\0b\n"),
    ] {
        let result = shell()
            .exec(&format!(
                "LC_ALL={locale} sed {args} <<'INPUT'\n{input}INPUT\n"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{locale} {args}: {result:?}");
        assert_eq!(result.stdout, expected, "{locale} {args}");
        assert_eq!(result.stderr, "", "{locale} {args}");
        assert!(!result.used_typescript_bridge);
    }
}
