use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::collections::BTreeMap;
use std::sync::Arc;

#[test]
fn stat_quoting_matches_recorded_gnu_profiles() {
    // GNU coreutils 9.4, stat --printf=%N, LC_ALL and QUOTING_STYLE as recorded.
    // The reference command runs only when recording, never during tests.
    #[derive(serde::Deserialize)]
    struct Case {
        locale: String,
        name: String,
        outputs: BTreeMap<String, String>,
    }
    let cases: Vec<Case> =
        serde_json::from_str(include_str!("fixtures/stat-quoting.json")).unwrap();
    for case in cases {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            format!("/{}", case.name).as_bytes(),
            b"abc",
            &Default::default(),
        ))
        .unwrap();
        for (style, expected) in case.outputs {
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    cwd: Some("/".into()),
                    env: [
                        ("LC_ALL".into(), case.locale.clone()),
                        ("QUOTING_STYLE".into(), style.clone()),
                        ("FILE".into(), case.name.clone()),
                    ]
                    .into(),
                    mode: BackendMode::NativeOnly,
                },
            );
            let result = shell.exec("stat --printf=%N \"$FILE\"").unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.stdout, expected,
                "{} {style} {:?}",
                case.locale, case.name
            );
        }
    }
}

#[test]
fn stat_quotes_symlink_names_and_targets() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("ln -s 'a b' 'my link'").unwrap().exit_code, 0);
    for (style, expected) in [
        ("c", "\"my link\" -> \"a b\""),
        ("c-maybe", "my link -> a b"),
        ("escape", "my link -> a b"),
        ("locale", "'my link' -> 'a b'"),
        ("clocale", "\"my link\" -> \"a b\""),
        ("literal", "my link -> a b"),
        ("shell", "'my link' -> 'a b'"),
        ("shell-always", "'my link' -> 'a b'"),
        ("shell-escape", "'my link' -> 'a b'"),
        ("shell-escape-always", "'my link' -> 'a b'"),
    ] {
        let result = shell
            .exec(&format!(
                "LC_ALL=C QUOTING_STYLE={style} stat -c %N 'my link'"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, format!("{expected}\n"), "{style}");
    }
}

#[test]
fn stat_quoting_uses_the_first_nonempty_ctype_locale() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch é").unwrap().exit_code, 0);
    for (env, expected) in [
        ("LC_ALL=C LC_CTYPE=C.UTF-8 LANG=C.UTF-8", "'\\303\\251'"),
        ("LC_ALL= LC_CTYPE=POSIX LANG=C.UTF-8", "'\\303\\251'"),
        ("LC_ALL= LC_CTYPE= LANG=", "'\\303\\251'"),
        ("LC_ALL=C.utf8 LC_CTYPE=C LANG=C", "‘é’"),
        ("LC_ALL= LC_CTYPE=C.UTF-8 LANG=C", "‘é’"),
        ("LC_ALL= LC_CTYPE= LANG=C.UTF-8", "‘é’"),
    ] {
        let result = shell
            .exec(&format!("{env} QUOTING_STYLE=locale stat --printf=%N é"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, expected, "{env}");
    }
}

#[test]
fn stat_preserves_literal_and_shell_control_characters() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch 'a\nb'").unwrap().exit_code, 0);
    for (env, expected) in [
        ("", "$'a\\nb'"),
        ("QUOTING_STYLE=literal", "a\nb"),
        ("QUOTING_STYLE=shell-always", "'a\nb'"),
        ("QUOTING_STYLE=shell-escape-always", "$'a\\nb'"),
    ] {
        let result = shell
            .exec(&format!("{env} stat --printf='%N|%n' 'a\nb'"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        assert_eq!(result.stdout, format!("{expected}|a\nb"), "{env}");
    }
}
