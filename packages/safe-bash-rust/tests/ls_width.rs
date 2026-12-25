use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn width_sort_matches_recorded_ascii_order_and_preserves_files_and_limits() {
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
            "export LC_ALL=C TZ=UTC; mkdir /tree; cd /tree; \
             printf x > z; printf aaa > aa; printf bb > b; chmod 640 z; \
             ln z /hardlink; ln -s /tree/z /symlink",
        )
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();

    // GNU coreutils 9.10 recorded ordering: shortest printed name, then byte name.
    // Exercise both directory enumeration and explicitly supplied file operands.
    for (flags, expected) in [
        ("--sort=width", "b\nz\naa\n"),
        ("--sort width", "b\nz\naa\n"),
        ("--sort=width -r", "aa\nz\nb\n"),
        ("-S --sort=width", "b\nz\naa\n"),
        ("--sort=width -S", "aa\nb\nz\n"),
        ("--sort=width --sort=name", "aa\nb\nz\n"),
        ("--sort=width -u", "b\nz\naa\n"),
        ("--sort=width -Q", "\"b\"\n\"z\"\n\"aa\"\n"),
        ("", "aa\nb\nz\n"),
    ] {
        for operands in ["/tree", "z aa b"] {
            let command = format!("ls {flags} {operands}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{command}"
            );
            assert_eq!(result.stdout, expected, "{command}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }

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
        assert!(
            shell
                .exec("ls --sort=width /tree")
                .unwrap_err()
                .contains(error)
        );
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn width_sort_measures_native_escaped_names_in_both_locales() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir /tab /newline /unicode /quote; touch /tab/$'a\tb' /tab/aaa /newline/$'a\nb' /newline/aaa /unicode/é /unicode/aaa /quote/'a\"' /quote/zz").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // GNU's captured literal tab case is "a\tb\naaa\n". Native ls deliberately
    // escapes controls and non-ASCII UTF-8 bytes in every locale; measure that
    // printed ASCII representation, without claiming locale-dependent wcwidth parity.
    for locale in ["C", "C.UTF-8"] {
        for (args, expected) in [
            ("/tab", "aaa\na\\tb\n"),
            ("/newline", "aaa\na\\nb\n"),
            ("/unicode", "aaa\n\\303\\251\n"),
            ("/quote", "a\"\nzz\n"),
            ("-Q /quote", "\"zz\"\n\"a\\\"\"\n"),
        ] {
            let result = shell
                .exec(&format!("LC_ALL={locale} ls --sort=width {args}"))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert_eq!(result.stdout, expected, "{locale} {args}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}
