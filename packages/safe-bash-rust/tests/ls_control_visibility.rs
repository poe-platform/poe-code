use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn fixture() -> (Shell, MemoryVfs) {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir tree controls; printf x > 'tree/back\\slash'; printf y > tree/é; touch controls/$'a\\tb\\nc' controls/é controls/$'x\\177\\u0085\\u2028'; chmod 644 tree/*; ln tree/é /hard; ln -s $'a\\tb\\nc' controls/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn visibility_matches_recorded_gnu_output_on_the_native_route() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    let topology = shell
        .exec("stat -c '%i %h %a' tree/é /hard controls/link; readlink controls/link")
        .unwrap();
    // GNU coreutils 9.10 issue fixture, with adjacent controls recorded on 9.4:
    // substitution follows quoting; C replaces each non-ASCII byte, UTF-8
    // replaces each unprintable character.
    // No native reference process runs in this test.
    for (locale, args, expected) in [
        ("C.UTF-8", "-q tree", "back\\slash\né\n"),
        ("C", "-q tree", "back\\slash\n??\n"),
        (
            "C.UTF-8",
            "--hide-control-chars controls",
            "a?b?c\nlink\nx???\né\n",
        ),
        (
            "C",
            "--hide-control-chars controls",
            "a?b?c\nlink\nx??????\n??\n",
        ),
        (
            "C",
            "--show-control-chars controls",
            "a\tb\nc\nlink\nx\u{7f}\u{85}\u{2028}\né\n",
        ),
        (
            "C.UTF-8",
            "--show-control-chars -q controls",
            "a?b?c\nlink\nx???\né\n",
        ),
        (
            "C.UTF-8",
            "-q --show-control-chars controls",
            "a\tb\nc\nlink\nx\u{7f}\u{85}\u{2028}\né\n",
        ),
        ("C", "-bq tree", "back\\\\slash\n\\303\\251\n"),
        ("C", "-qb tree", "back\\\\slash\n\\303\\251\n"),
        ("C", "-qQ tree", "\"back\\\\slash\"\n\"\\303\\251\"\n"),
        ("C.UTF-8", "-Qq tree", "\"back\\\\slash\"\n\"é\"\n"),
        ("C", "-q --zero tree", "back\\slash\0é\0"),
        ("C", "--zero -q tree", "back\\slash\0??\0"),
        ("C.UTF-8", "--hide-control-c tree", "back\\slash\né\n"),
    ] {
        let result = shell.exec(&format!("LC_ALL={locale} ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{locale} {args}"
        );
        assert_eq!(result.stdout, expected, "{locale} {args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    let after = shell
        .exec("stat -c '%i %h %a' tree/é /hard controls/link; readlink controls/link")
        .unwrap();
    assert_eq!(after.stdout, topology.stdout);
}

#[test]
fn visibility_covers_links_headers_locale_precedence_and_default_safety() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for (command, expected) in [
        (
            "LC_ALL=C.UTF-8 ls controls/$'a\\tb\\nc'",
            "controls/a\\tb\\nc\n",
        ),
        (
            "LC_ALL=C.UTF-8 ls -q controls/$'a\\tb\\nc'",
            "controls/a?b?c\n",
        ),
        (
            "LC_ALL=C.UTF-8 ls -bq controls/$'a\\tb\\nc'",
            "controls/a\\tb\\nc\n",
        ),
        (
            "LC_ALL=C.UTF-8 ls -b --show-control-chars controls/$'a\\tb\\nc'",
            "controls/a\\tb\\nc\n",
        ),
        ("LC_ALL= LC_CTYPE=C.utf8 LANG=C ls -q tree/é", "tree/é\n"),
        ("LC_ALL=C LC_CTYPE=C.UTF-8 ls -q tree/é", "tree/??\n"),
        ("LC_ALL= LC_CTYPE= LANG=C.UTF-8 ls -q tree/é", "tree/é\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge);
    }
    for (args, ending) in [
        ("-lq", " controls/link -> a?b?c\n"),
        ("-l --show-control-chars", " controls/link -> a\tb\nc\n"),
    ] {
        let result = shell.exec(&format!("ls {args} controls/link")).unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(result.stdout.ends_with(ending), "{result:?}");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(fs.export_entries().unwrap(), before);
    assert_eq!(shell.exec("mkdir $'dir\\tname'").unwrap().exit_code, 0);
    let result = shell.exec("ls -Rq $'dir\\tname'").unwrap();
    assert_eq!(result.stdout, "dir?name:\n");
    assert!(!result.used_typescript_bridge);
    for option in ["--hide-control-chars=yes", "--show-control-chars=no"] {
        let result = shell.exec(&format!("ls {option} tree")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert_eq!(result.stdout, "");
    }
}

#[test]
fn explicit_visibility_preserves_resource_limits() {
    for option in ["-q", "--show-control-chars", "-bq"] {
        for (limits, error) in [
            (
                ShellLimits {
                    max_output_bytes: 1,
                    ..Default::default()
                },
                "maxOutputBytes",
            ),
            (
                ShellLimits {
                    max_filesystem_operations: 0,
                    ..Default::default()
                },
                "maxFileSystemOperations",
            ),
        ] {
            let (mut shell, fs) = fixture();
            let before = fs.export_entries().unwrap();
            shell.set_limits(limits);
            assert!(
                shell
                    .exec(&format!("ls -R {option} tree"))
                    .unwrap_err()
                    .contains(error)
            );
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}

#[test]
fn visibility_preserves_valid_unicode() {
    let (mut shell, _) = fixture();
    assert_eq!(
        shell
            .exec("mkdir raw; touch raw/$'\\ue080' raw/$'\\u2028'")
            .unwrap()
            .exit_code,
        0
    );
    for (command, expected) in [
        (
            "LC_ALL=C.UTF-8 ls -q raw/$'\\ue080'",
            "raw/\u{e080}\n".as_bytes(),
        ),
        ("LC_ALL=C ls -q raw/$'\\ue080'", b"raw/???\n"),
        ("LC_ALL=C.UTF-8 ls -q raw/$'\\u2028'", b"raw/?\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{command}"
        );
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected,
            "{command}"
        );
        assert!(!result.used_typescript_bridge);
    }
}
