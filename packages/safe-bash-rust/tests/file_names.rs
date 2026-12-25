use safe_bash_rust::{
    BackendMode, CancellationToken, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions,
};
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
    let result = shell.exec("printf 'hello\\n' >a; cp a 'line\nname'; cp a 'bidi\u{202e}'; ln -s 'line\nname' link; printf 'bidi\u{202e}\\na\\n' >names").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    (shell, fs)
}

#[test]
fn file_names_match_recorded_file_545_escaping_and_raw_output() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    // Recorded file/libmagic 5.45, LC_ALL=C, with hello\n in both files.
    // CI uses these results without invoking a host reference executable.
    for (args, expected) in [
        (
            "'line\nname' a",
            "line\\012name: ASCII text\na:            ASCII text\n",
        ),
        (
            "-r 'line\nname' a",
            "line\nname: ASCII text\na:         ASCII text\n",
        ),
        (
            "--raw 'line\nname' a",
            "line\nname: ASCII text\na:         ASCII text\n",
        ),
        (
            "'bidi\u{202e}' a",
            "bidi\\342\\200\\256: ASCII text\na:                ASCII text\n",
        ),
        (
            "-0 'line\nname' a",
            "line\\012name\0: ASCII text\na\0:            ASCII text\n",
        ),
        (
            "-00 'line\nname' a",
            "line\\012name\0ASCII text\0a\0ASCII text\0",
        ),
        (
            "-r00 'line\nname' a",
            "line\nname\0ASCII text\0a\0ASCII text\0",
        ),
        ("-b link", "symbolic link to line\\012name\n"),
        ("-br link", "symbolic link to line\nname\n"),
        (
            "'absent\nname'",
            "absent\\012name: cannot open `absent\\012name' (No such file or directory)\n",
        ),
        (
            "-r 'absent\nname'",
            "absent\nname: cannot open `absent\nname' (No such file or directory)\n",
        ),
        (
            "-f names -r a",
            "bidi\\342\\200\\256: ASCII text\na:                ASCII text\na: ASCII text\n",
        ),
    ] {
        let result = shell.exec(&format!("LC_ALL=C file {args}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{args}"
        );
        assert_eq!(result.stdout, expected, "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
        assert_eq!(fs.export_entries().unwrap(), before, "{args}");
    }
}

#[test]
fn file_names_use_portable_unicode_and_escape_terminal_controls() {
    let (mut shell, fs) = fixture();
    for (name, escaped) in [
        ("é", "é"),
        ("中", "中"),
        ("e\u{301}", "e\u{301}"),
        ("p\u{e080}", "p\u{e080}"),
        ("back\\slash", "back\\slash"),
        ("tab\tname", "tab\\011name"),
        ("esc\x1b[31m", "esc\\033[31m"),
        ("del\x7f", "del\\177"),
        ("c1\u{85}", "c1\\302\\205"),
        ("line\u{2028}", "line\\342\\200\\250"),
        ("bidi\u{202e}", "bidi\\342\\200\\256"),
        ("isolate\u{2066}", "isolate\\342\\201\\246"),
        ("mark\u{200f}", "mark\\342\\200\\217"),
    ] {
        assert_eq!(shell.exec(&format!("cp a '{name}'")).unwrap().exit_code, 0);
        let before = fs.export_entries().unwrap();
        for locale in ["C", "C.UTF-8"] {
            for (options, label) in [("", escaped), ("-r", name), ("--raw", name)] {
                let result = shell
                    .exec(&format!("LC_ALL={locale} file {options} '{name}'"))
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                assert_eq!(
                    safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                    format!("{label}: ASCII text\n").as_bytes(),
                    "{locale} {options} {name:?}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(fs.export_entries().unwrap(), before);
            }
        }
    }
}

#[test]
fn file_raw_preserves_non_utf8_name_bytes() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for (options, expected) in [
        (
            "",
            b"byte\\377: cannot open `byte\\377' (No such file or directory)\n".as_slice(),
        ),
        (
            "-r",
            b"byte\xff: cannot open `byte\xff' (No such file or directory)\n".as_slice(),
        ),
    ] {
        let result = shell.exec(&format!("file {options} $'byte\\377'")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn file_name_expansion_and_padding_obey_execution_limits() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    for (limits, error) in [
        (
            ShellLimits {
                max_output_bytes: 32,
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
        (
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        shell.set_limits(limits);
        match shell.exec("file 'line\nname' a") {
            Err(message) => assert!(message.contains(error), "{message}"),
            Ok(result) => {
                assert_eq!(error, "maxOutputBytes");
                assert_eq!(result.exit_code, 1);
                assert!(result.stderr.contains("output limit"));
                assert!(result.stdout.len() <= 32);
            }
        }
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn file_name_rendering_preserves_cancellation() {
    let (mut shell, fs) = fixture();
    let before = fs.export_entries().unwrap();
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable("file 'line\nname' a", ExecOptions::default(), token)
            .unwrap_err()
            .contains("cancelled")
    );
    assert_eq!(fs.export_entries().unwrap(), before);
}

#[test]
fn file_unicode_alignment_uses_rendered_names_in_each_list() {
    let (mut shell, _) = fixture();
    // Recorded file 5.45 C.UTF-8 widths, also used by our portable C profile.
    for (name, padding) in [
        ("é", " "),
        ("中", "  "),
        ("e\u{301}", "  "),
        ("p\u{e080}", "  "),
    ] {
        assert_eq!(shell.exec(&format!("cp a '{name}'")).unwrap().exit_code, 0);
        for locale in ["C", "C.UTF-8"] {
            for options in ["", "-r"] {
                let result = shell
                    .exec(&format!("LC_ALL={locale} file {options} '{name}' a"))
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                assert_eq!(
                    safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
                    format!("{name}: ASCII text\na:{padding}ASCII text\n").as_bytes()
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
    for (options, expected) in [
        (
            "-N 'line\nname' a",
            "line\\012name: ASCII text\na: ASCII text\n",
        ),
        (
            "-r -N 'line\nname' a",
            "line\nname: ASCII text\na: ASCII text\n",
        ),
        (
            "-F '=>' 'line\nname' a",
            "line\\012name=> ASCII text\na=>            ASCII text\n",
        ),
        (
            "--raw -f names a",
            "bidi\u{202e}: ASCII text\na:     ASCII text\na: ASCII text\n",
        ),
    ] {
        let result = shell.exec(&format!("file {options}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, expected, "{options}");
    }
}

#[test]
fn file_lists_preserve_reserved_unicode_and_escape_streamed_names() {
    let (mut shell, fs) = fixture();
    let setup = shell
        .exec("cp a 'p\u{e080}'; printf 'p\u{e080}\\na\\n' >unicode-names")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    for (args, expected) in [
        (
            "-f unicode-names",
            "p\u{e080}: ASCII text\na:  ASCII text\n",
        ),
        (
            "-n -f unicode-names",
            "p\u{e080}: ASCII text\na: ASCII text\n",
        ),
        (
            "-n -f names",
            "bidi\\342\\200\\256: ASCII text\na: ASCII text\n",
        ),
        ("-rn -f names", "bidi\u{202e}: ASCII text\na: ASCII text\n"),
    ] {
        let result = shell.exec(&format!("file {args}")).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected.as_bytes(),
            "{args}"
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
