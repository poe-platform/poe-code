use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn find_rejects_invalid_regex_before_actions_and_short_circuiting() {
    // Recorded GNU findutils 4.9.0 results; only the executable prefix is normalized.
    for expression in [
        "-delete -regex '['",
        "-true -o -regex '['",
        "-false -a -regex '['",
        "-regex '['",
        "-delete -iregex '['",
        "-print , -regex '['",
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("mkdir tree; printf b >tree/B.TXT").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec(&format!("find tree/B.TXT {expression}"))
            .unwrap();
        let retained = run_fuse_future(read_fuse_file(
            fs.as_ref(),
            b"/tree/B.TXT",
            &Default::default(),
        ));
        assert_eq!(
            retained.as_deref(),
            Ok(b"b".as_slice()),
            "{expression}: {result:?}"
        );
        assert_eq!(result.exit_code, 1, "{expression}: {result:?}");
        assert_eq!(result.stdout, "", "{expression}");
        assert_eq!(
            result.stderr,
            "find: failed to compile regular expression '[': Invalid regular expression\n",
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn find_valid_regex_preserves_matching_actions_and_short_circuiting() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("mkdir tree; printf b >tree/B.TXT")
            .unwrap()
            .exit_code,
        0
    );
    for (expression, expected) in [
        ("-regex 'tree/[A-Z]\\.TXT'", "tree/B.TXT\n"),
        ("-iregex 'tree/b\\.txt' -print", "tree/B.TXT\n"),
        ("-regex 'B\\.TXT'", ""),
        ("-true -o -delete", ""),
        ("-false -a -delete", ""),
        ("-regex 'missing' -a -delete", ""),
        ("-regex 'tree/.*' -a -print", "tree/B.TXT\n"),
        ("-regex 'tree/.*' -delete", ""),
    ] {
        let result = shell
            .exec(&format!("find tree/B.TXT {expression}"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{expression}"
        );
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(shell.exec("test ! -e tree/B.TXT").unwrap().exit_code, 0);
}

#[test]
fn find_validates_default_gnu_regex_syntax_before_short_circuiting() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // In GNU find's default dialect, groups are escaped and braces are literal.
    for (pattern, expected) in [
        ("[abc", 1),
        ("[]", 1),
        ("[^]", 1),
        ("[[.a]]", 1),
        ("[[=a]]", 1),
        ("[[.unknown.]]", 1),
        ("[[=aa=]]", 1),
        ("[[..]]", 1),
        ("[z-a]", 0),
        (r"\", 1),
        (r"\(", 1),
        (r"\)", 1),
        ("(", 0),
        (")", 0),
        ("{", 0),
        ("+", 0),
        ("*", 0),
        (r"\(a\|b\)", 0),
        (r"\[", 0),
        (r"[\]", 0),
        ("[]a-]", 0),
        ("[^]]", 0),
        ("[a-z]", 0),
        ("[[.a.]]", 0),
        ("[[=a=]]", 0),
        ("[[...]]", 0),
        ("[[:unknown:]]", 0),
    ] {
        let result = shell
            .exec(&format!("find / -maxdepth 0 -true -o -regex '{pattern}'"))
            .unwrap();
        assert_eq!(result.exit_code, expected, "{pattern}: {result:?}");
        assert_eq!(
            result.stdout,
            if expected == 0 { "/\n" } else { "" },
            "{pattern}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
