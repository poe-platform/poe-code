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
    let setup = shell
        .exec(
            "export LC_ALL=C.UTF-8 TZ=UTC; mkdir tree; printf x > 'tree/back\\slash'; \
         printf y > tree/é; chmod 644 tree/*; chmod 755 tree; \
         ln tree/é /hard; ln -s tree/é /link",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn quoted_utf8_matches_recorded_output_and_preserves_files_and_links() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    let topology = shell
        .exec("stat -c '%i %h %a' tree/é /hard /link; readlink /link")
        .unwrap();
    assert_eq!((topology.exit_code, topology.stderr.as_str()), (0, ""));
    // Recorded GNU coreutils 9.10 C.UTF-8 fixture: backslash is escaped,
    // printable UTF-8 is retained. No reference programs run in this test.
    for (args, expected) in [
        ("-Q tree", "\"back\\\\slash\"\n\"é\"\n"),
        ("--quote-name tree", "\"back\\\\slash\"\n\"é\"\n"),
        ("-Q tree/é", "\"tree/é\"\n"),
        ("--zero -Q tree", "\"back\\\\slash\"\0\"é\"\0"),
        ("-Q --zero tree", "back\\slash\0é\0"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    let long = shell.exec("ls -lQ /link").unwrap();
    assert_eq!((long.exit_code, long.stderr.as_str()), (0, ""));
    assert!(
        long.stdout.ends_with(" \"/link\" -> \"tree/é\"\n"),
        "{long:?}"
    );
    assert!(!long.used_typescript_bridge);
    let after = shell
        .exec("stat -c '%i %h %a' tree/é /hard /link; readlink /link")
        .unwrap();
    assert_eq!((after.exit_code, after.stderr.as_str()), (0, ""));
    assert_eq!(after.stdout, topology.stdout);
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn quoted_names_respect_character_locale_and_escape_controls() {
    let (mut shell, fs) = fixture();
    let setup = shell.exec("mkdir controls; touch 'controls/é中😀' 'controls/a\"b' controls/$'a\\ab\\bc\\td\\ne\\vf\\fg\\rh\\177\\u0085\\u2028'").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Adjacent controls captured with GNU coreutils 9.4 in C and C.UTF-8.
    for (env, expected) in [
        ("LC_ALL=C.UTF-8", "\"é中😀\"\n"),
        ("LC_ALL= LC_CTYPE=C.utf8 LANG=C", "\"é中😀\"\n"),
        ("LC_ALL= LC_CTYPE= LANG=en_US.UTF-8", "\"é中😀\"\n"),
        (
            "LC_ALL=C LC_CTYPE=C.UTF-8",
            "\"\\303\\251\\344\\270\\255\\360\\237\\230\\200\"\n",
        ),
        (
            "LC_ALL=POSIX LANG=C.UTF-8",
            "\"\\303\\251\\344\\270\\255\\360\\237\\230\\200\"\n",
        ),
    ] {
        let result = shell
            .exec(&format!("cd /controls; {env} ls -Q é中😀"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""), "{env}");
        assert_eq!(result.stdout, expected, "{env}");
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("LC_ALL=C.UTF-8 ls -Q a*").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "\"a\\ab\\bc\\td\\ne\\vf\\fg\\rh\\177\\302\\205\\342\\200\\250\"\n\"a\\\"b\"\n"
    );
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn quoted_utf8_width_sort_measures_displayed_characters() {
    let (mut shell, _) = fixture();
    let setup = shell
        .exec("mkdir widths; cd widths; touch é aaa 中 bb $'e\\u0301'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    // Recorded GNU coreutils 9.4 C.UTF-8: combining marks take no column,
    // CJK takes two, and the surrounding quotes contribute two columns.
    let result = shell.exec("ls -Q --sort=width").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(
        result.stdout,
        "\"e\u{301}\"\n\"é\"\n\"bb\"\n\"中\"\n\"aaa\"\n"
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn quoted_utf8_preserves_output_and_traversal_limits() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for (limits, error) in [
        (
            ShellLimits {
                max_output_bytes: 4,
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
        shell.set_limits(limits);
        assert!(shell.exec("ls -RQ tree").unwrap_err().contains(error));
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
