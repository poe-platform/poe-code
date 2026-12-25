use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn c_locale_names_and_sort_ties_follow_recorded_byte_order() {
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
        .exec("export LC_ALL=C TZ=UTC; mkdir tree; cd tree; printf x > '\u{e000}'; printf x > '\u{10000}'; chmod 644 *; ln '\u{e000}' /hard; ln -s '/tree/\u{10000}' /link; touch -d @1704164646 *")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();

    // Recorded GNU coreutils 9.10 C-locale output. UTF-16 reverses these names.
    let quoted = "\"\\356\\200\\200\"\n\"\\360\\220\\200\\200\"\n";
    let reversed = "\"\\360\\220\\200\\200\"\n\"\\356\\200\\200\"\n";
    for (flags, expected) in [
        ("-Q", quoted),
        ("-Qr", reversed),
        ("-Q --sort=name", quoted),
        ("-QS", quoted),
        ("-Qt", quoted),
        ("-QX", quoted),
        ("-QSr", reversed),
        ("-1", "\\356\\200\\200\n\\360\\220\\200\\200\n"),
    ] {
        for operands in [".", "'\u{10000}' '\u{e000}'"] {
            let result = shell.exec(&format!("ls {flags} {operands}")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(result.stdout, expected, "{flags} {operands}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
    for (limits, expected) in [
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
        assert!(shell.exec("ls -Q .").unwrap_err().contains(expected));
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn extension_keys_use_bytes_before_the_filename_tiebreak() {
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
        .exec("export LC_ALL=C; mkdir tree; cd tree; touch 'a.\u{10000}' 'z.\u{e000}'")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    for operands in [".", "'a.\u{10000}' 'z.\u{e000}'"] {
        let result = shell.exec(&format!("ls -QX {operands}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            result.stdout,
            "\"z.\\356\\200\\200\"\n\"a.\\360\\220\\200\\200\"\n"
        );
        assert!(!result.used_typescript_bridge);
    }
}
