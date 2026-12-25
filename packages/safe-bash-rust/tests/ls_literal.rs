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
    let setup = shell.exec("mkdir tree; printf x > 'tree/back\\slash'; printf y > tree/é; chmod 644 tree/*; ln tree/é /hard; ln -s 'tree/back\\slash' /link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn captured_names_match_recorded_literal_bytes() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 fixture: back\slash and é, no reference
    // process required. Both locales preserve the filename bytes when captured.
    for locale in ["C", "C.UTF-8"] {
        for (args, expected) in [
            ("tree", "back\\slash\né\n"),
            ("-1 tree", "back\\slash\né\n"),
            ("--zero tree", "back\\slash\0é\0"),
            ("'tree/back\\slash' tree/é", "tree/back\\slash\ntree/é\n"),
        ] {
            let result = shell.exec(&format!("LC_ALL={locale} ls {args}")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(result.stdout, expected, "{locale} {args}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}

#[test]
fn literal_names_preserve_output_and_traversal_limits() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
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
        shell.set_limits(limits);
        assert!(shell.exec("ls -R tree").unwrap_err().contains(error));
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn explicit_quoting_and_zero_records_keep_their_option_order() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    // GNU coreutils 9.4 adjacent controls captured in C.UTF-8.
    for (args, expected) in [
        ("-Q", "\"back\\\\slash\"\n\"é\"\n"),
        ("--quote-name", "\"back\\\\slash\"\n\"é\"\n"),
        ("-Q --zero", "back\\slash\0é\0"),
        ("--zero -Q", "\"back\\\\slash\"\0\"é\"\0"),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C.UTF-8 ls {args} tree"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn literal_names_cover_headers_link_targets_and_reserved_unicode() {
    let (mut shell, fs) = fixture();
    let setup = shell
        .exec("mkdir 'é\\dir'; touch 'é\\dir/child'; touch 'tree/\u{e080}'; touch 'tree/a\nb'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (args, expected) in [
        ("-R 'é\\dir'", "é\\dir:\nchild\n"),
        ("--zero 'tree/a\nb'", "tree/a\nb\0"),
        ("'tree/\u{e080}'", "tree/\u{e080}\n"),
    ] {
        let result = shell.exec(&format!("ls {args}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected.as_bytes()
        );
        assert!(!result.used_typescript_bridge);
    }
    let result = shell.exec("ls -l /link").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(result.stdout.ends_with(" /link -> tree/back\\slash\n"));
    assert!(!result.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
}
