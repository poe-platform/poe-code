use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn native_ls_quoting_matches_recorded_reference_bytes() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    let setup = shell.exec("mkdir tree; printf x > 'tree/back\\slash'; printf y > tree/é; chmod 644 tree/*; chmod 755 tree").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    // Recorded GNU coreutils 9.10 bytes. The reference does not run in tests.
    for (flags, expected) in [
        ("-N", "back\\slash\né\n"),
        ("--literal", "back\\slash\né\n"),
        ("--quoting-style=literal", "back\\slash\né\n"),
        ("", "back\\slash\né\n"),
        ("-b", "back\\\\slash\né\n"),
        ("--escape", "back\\\\slash\né\n"),
        ("--quoting-style=escape", "back\\\\slash\né\n"),
        ("-Q", "\"back\\\\slash\"\n\"é\"\n"),
        ("--quoting-style=c", "\"back\\\\slash\"\n\"é\"\n"),
        ("--quoting-style=c-maybe", "back\\slash\né\n"),
        ("--quoting-style=shell", "'back\\slash'\né\n"),
        ("--quoting-style=shell-always", "'back\\slash'\n'é'\n"),
        ("--quoting-style=shell-escape", "'back\\slash'\né\n"),
        (
            "--quoting-style=shell-escape-always",
            "'back\\slash'\n'é'\n",
        ),
        ("--quoting-style=locale", "‘back\\\\slash’\n‘é’\n"),
        ("--quoting-style=clocale", "‘back\\\\slash’\n‘é’\n"),
    ] {
        let result = shell.exec(&format!("ls {flags} tree")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{flags}"
        );
        assert_eq!(result.stdout, expected, "{flags}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
    // Adjacent C-locale captures from GNU 9.4; shell quoting preserves bytes,
    // while C/escape/shell-escape modes escape non-ASCII bytes.
    for (style, expected) in [
        ("literal", "back\\slash\né\n"),
        ("escape", "back\\\\slash\n\\303\\251\n"),
        ("c", "\"back\\\\slash\"\n\"\\303\\251\"\n"),
        ("c-maybe", "back\\slash\n\"\\303\\251\"\n"),
        ("shell", "'back\\slash'\né\n"),
        ("shell-always", "'back\\slash'\n'é'\n"),
        ("shell-escape", "'back\\slash'\n''$'\\303\\251'\n"),
        ("shell-escape-always", "'back\\slash'\n''$'\\303\\251'\n"),
        ("locale", "'back\\\\slash'\n'\\303\\251'\n"),
        ("clocale", "\"back\\\\slash\"\n\"\\303\\251\"\n"),
    ] {
        let result = shell
            .exec(&format!("LC_ALL=C ls --quoting-style={style} tree"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (0, ""),
            "{style}"
        );
        assert_eq!(result.stdout, expected, "{style}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}

#[test]
fn native_ls_quote_selection_and_environment() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("mkdir names; cd names; touch 'a b'")
            .unwrap()
            .exit_code,
        0
    );
    for (command, expected) in [
        ("ls -Qb", "a\\ b\n"),
        ("ls --quote-name --escape", "a\\ b\n"),
        ("ls -N --quoting-style esc", "a\\ b\n"),
        ("ls -bN", "a b\n"),
        ("ls --quoting-style=c --literal", "a b\n"),
        ("QUOTING_STYLE=c ls", "\"a b\"\n"),
        ("QUOTING_STYLE=esc ls", "a\\ b\n"),
        ("QUOTING_STYLE=c ls -N", "a b\n"),
        ("QUOTING_STYLE=c ls --zero", "a b\0"),
        ("ls -Q --zero -b", "a\\ b\0"),
        ("ls -b --zero -Q", "\"a b\"\0"),
        ("ls --quoting-style=locale", "'a b'\n"),
        ("ls --quoting-style=clocale", "\"a b\"\n"),
        ("ls -q --quoting-style=shell", "'a b'\n"),
        ("ls -b --show-control-chars", "a\\ b\n"),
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
    for value in ["bad", "", "sh"] {
        let result = shell.exec(&format!("QUOTING_STYLE='{value}' ls")).unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "a b\n");
        assert_eq!(
            result.stderr,
            format!(
                "ls: ignoring invalid value of environment variable QUOTING_STYLE: '{value}'\n"
            )
        );
    }
    for flags in [
        "--quoting-style",
        "--quoting-style=bad",
        "--quoting-style=",
        "--quoting-style=s",
    ] {
        let result = shell.exec(&format!("ls {flags}")).unwrap();
        assert_eq!(result.exit_code, 2, "{flags}");
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("quoting-style"));
    }
    assert_eq!(shell.exec("touch -- --escape").unwrap().exit_code, 0);
    let result = shell.exec("ls -- --escape").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "--escape\n", "")
    );
}

#[test]
fn native_ls_quotes_unicode_controls_and_shell_metacharacters() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (style, name, expected) in [
        ("escape", "a\tb\nc\x07\\é", "a\\tb\\nc\\a\\\\é"),
        ("c", "a\"b\nc\\é", "\"a\\\"b\\nc\\\\é\""),
        ("shell", "a'b", "\"a'b\""),
        // Additional GNU 9.4 captures exercise quote-boundary decisions.
        ("shell", "a'!b", "'a'\\''!b'"),
        ("shell", "a'\nb", "'a'\\''\nb'"),
        ("shell", "a'#b", "'a'\\''#b'"),
        ("shell", "#a'b", "\"#a'b\""),
        ("shell", "a{b", "a{b"),
        ("shell", "{", "'{'"),
        ("shell", "a]b", "a]b"),
        ("shell", "a'$b", "'a'\\''$b'"),
        ("shell", "a\nb", "'a\nb'"),
        ("shell-escape", "a\nb", "'a'$'\\n''b'"),
        ("shell-escape", "a'b\n", "'''a'\\''b'$'\\n'"),
        ("shell-escape", "a\n'b", "'a'$'\\n'\\''b'"),
        ("c-maybe", "a\\b", "a\\b"),
        ("c-maybe", "a\nb", "\"a\\nb\""),
    ] {
        let operand = format!("'{}'", name.replace('\'', "'\\''"));
        assert_eq!(
            shell
                .exec(&format!("touch -- {operand}"))
                .unwrap()
                .exit_code,
            0
        );
        let result = shell
            .exec(&format!(
                "LC_ALL=C.UTF-8 ls --quoting-style={style} -- {operand}"
            ))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, format!("{expected}\n"), "{style} {name:?}");
        assert!(!result.used_typescript_bridge);
    }
    assert_eq!(
        shell
            .exec("mkdir unicode; touch unicode/é 'unicode/\u{e080}'")
            .unwrap()
            .exit_code,
        0
    );
    for (command, expected) in [
        ("LC_ALL=C ls -b unicode/é", "unicode/\\303\\251\n"),
        (
            "LC_ALL=C.UTF-8 ls -Q 'unicode/\u{e080}'",
            "\"unicode/\u{e080}\"\n",
        ),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected.as_bytes()
        );
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn native_ls_quoting_preserves_topology_and_limits() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("mkdir 'a b'; printf data > 'a b/back\\slash'; chmod 640 'a b/back\\slash'; ln 'a b/back\\slash' hard; ln -s 'a b/back\\slash' link").unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let before = fs.export_entries().unwrap();
    let inspect = "stat -c '%i %h %a' 'a b/back\\slash' hard link; readlink link";
    let topology = shell.exec(inspect).unwrap().stdout;
    let result = shell.exec("ls -Rb 'a b'").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert_eq!(result.stdout, "a\\ b:\nback\\\\slash\n");
    let result = shell.exec("ls -lQ link").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(
        result
            .stdout
            .ends_with(" \"link\" -> \"a b/back\\\\slash\"\n")
    );
    assert_eq!(shell.exec(inspect).unwrap().stdout, topology);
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
                max_filesystem_operations: 0,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        shell.set_limits(limits);
        assert!(shell.exec("ls -Rb 'a b'").unwrap_err().contains(error));
        assert_eq!(fs.export_entries().unwrap(), before);
    }
}
