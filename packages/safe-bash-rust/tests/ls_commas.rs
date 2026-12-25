use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn comma_layout_matches_recorded_wrapping_and_option_order() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/tree".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir -p /tree /empty /denied; chmod 000 /denied; printf x > aa; printf bb > b; touch cc dd; chmod 640 aa; ln aa /hard; ln -s /tree/aa /link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.4 output, LC_ALL=C, nonterminal stdout.
    // Reference commands are never executed by these tests.
    for (flags, expected) in [
        ("-m", "aa, b, cc, dd\n"),
        ("--format=commas --width=10", "aa, b, cc,\ndd\n"),
        ("--format commas --width 9", "aa, b,\ncc, dd\n"),
        ("--for=comm -w 10", "aa, b, cc,\ndd\n"),
        ("-mw10", "aa, b, cc,\ndd\n"),
        ("-m -w0", "aa, b, cc, dd\n"),
        ("-m -w1", "aa,\nb,\ncc,\ndd\n"),
        ("-m -w+10", "aa, b, cc,\ndd\n"),
        ("-m -w10 -r", "dd, cc, b,\naa\n"),
        ("-m -Q -w10", "\"aa\", \"b\",\n\"cc\",\n\"dd\"\n"),
        ("-lm", "aa, b, cc, dd\n"),
        ("-m1", "aa\nb\ncc\ndd\n"),
        ("-1m", "aa, b, cc, dd\n"),
        ("-m --format=single-column", "aa\nb\ncc\ndd\n"),
        ("-m --zero", "aa\0b\0cc\0dd\0"),
        ("--zero -m", "aa, b, cc, dd\0"),
        ("--zero -m -w9", "aa, b,\0cc, dd\0"),
        ("-w10", "aa\nb\ncc\ndd\n"),
    ] {
        for operands in [".", "dd cc b aa"] {
            let command = format!("LC_ALL=C ls {flags} {operands}");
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
    for (command, expected) in [
        ("COLUMNS=9 ls -m", "aa, b,\ncc, dd\n"),
        ("COLUMNS=9 ls -m -w0", "aa, b, cc, dd\n"),
        ("COLUMNS=invalid ls -m", "aa, b, cc, dd\n"),
        ("ls -m /empty", ""),
        ("ls -m aa", "aa\n"),
        ("ls -m -R .", ".:\naa, b, cc, dd\n"),
        ("ls -m aa /empty", "aa\n\n/empty:\n"),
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
    for flags in ["-ml", "-ml1", "-m --format=long", "-m --format=verbose"] {
        let result = shell
            .exec(&format!("ls {flags} --time-style=+X aa"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "-rw-r----- 2 0 0 1 X aa\n");
        assert!(!result.used_typescript_bridge);
    }
    for flags in [
        "-m -w",
        "-m --width",
        "-m --width=",
        "-m -w-1",
        "-m -w1x",
        "-m --width=18446744073709551616",
        "--format",
        "--format=invalid",
    ] {
        let result = shell.exec(&format!("ls {flags}")).unwrap();
        assert_eq!(result.exit_code, 2, "{flags}");
        assert!(result.stdout.is_empty(), "{flags}");
        assert!(!result.stderr.is_empty(), "{flags}");
        assert!(!result.used_typescript_bridge);
    }
    let denied = shell.exec("ls -m /denied").unwrap();
    assert_eq!(denied.exit_code, 1);
    assert!(denied.stdout.is_empty());
    assert!(denied.stderr.contains("EACCES"));
    assert!(!denied.used_typescript_bridge);
    assert_eq!(fs.export_entries().unwrap(), before);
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
                max_filesystem_operations: 2,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        assert!(shell.exec("ls -m -R .").unwrap_err().contains(error));
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn comma_layout_measures_native_escaping_and_indicators() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir /tab /newline /unicode /tree /tree/sub; touch /tab/$'a\tb' /tab/aaa /newline/$'a\nb' /newline/aaa /unicode/é /unicode/aaa /tree/prog /tree/sub/leaf; chmod 755 /tree/prog; ln -s prog /tree/link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Native ls escapes controls in both locales and preserves printable Unicode.
    // Control widths match GNU 9.4 LC_ALL=C --escape; this does not claim
    // GNU literal-control or locale-width parity.
    for locale in ["C", "C.UTF-8"] {
        for (flags, expected) in [
            ("-m -w10 /tab", "a\\tb, aaa\n"),
            ("-m -w8 /tab", "a\\tb,\naaa\n"),
            ("-m -w10 /newline", "a\\nb, aaa\n"),
            ("-m -w10 /unicode", "aaa, é\n"),
            (
                "-mQ -w11 /unicode",
                if locale == "C" {
                    "\"aaa\",\n\"\\303\\251\"\n"
                } else {
                    "\"aaa\", \"é\"\n"
                },
            ),
            ("-mF -w12 /tree", "link@,\nprog*, sub/\n"),
            (
                "-mR -w12 /tree",
                "/tree:\nlink, prog,\nsub\n\n/tree/sub:\nleaf\n",
            ),
        ] {
            let result = shell.exec(&format!("LC_ALL={locale} ls {flags}")).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{flags}"
            );
            assert_eq!(result.stdout, expected, "{locale} {flags}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(fs.export_entries().unwrap(), before);
        }
    }
}
