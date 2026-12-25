use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn sed_posix_syntax_matches_recorded_gnu_49() {
    // Recorded GNU sed 4.9 outputs/statuses; no reference binary at test time.
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (flags, script, input, expected) in [
        ("--posix", r"s/a\+/X/g", "a\nb\n", "a\nb\n"),
        ("--posix", r"s/a\+/X/", "aaa a+\n", "aaa X\n"),
        ("", r"s/a\+/X/", "aaa a+\n", "X a+\n"),
        ("--posix", r"s/a\?/X/", "a?\n", "X\n"),
        ("--posix", r"s/a\|b/X/", "a|b\n", "X\n"),
        ("--posix -E", r"s/a+/X/", "aaa a+\n", "X a+\n"),
        ("--posix -E", r"s/a\+/X/", "aaa a+\n", "aaa X\n"),
        ("--posix", r"s/\(a\)\{2\}/[\1]/", "aa\n", "[a]\n"),
        ("--posix", r"s/a/\U&/", "a\n", "Ua\n"),
        ("", r"s/a/\U&/", "a\n", "A\n"),
        ("--posix", r"s/\ba/X/", "ba a\n", "X a\n"),
        ("--posix", r"s/\w/X/g", "a w\n", "a X\n"),
        ("--posix -n", r"/a\+/p", "a\na+\n", "a+\n"),
        ("--posix -n", r"\;a\+;p", "a\na+\n", "a+\n"),
        ("--posix", r"s/[+?|]/X/g", "+?|a\n", "XXXa\n"),
        ("--posix", r"s/\\+/X/", "\\+\n", "X\n"),
        ("--posix", r"s/a\+*/X/", "a+++\n", "X\n"),
        ("--posix", r"s/\x61/X/", "a\n", "X\n"),
        ("--posix", r"s/a/\x26/", "a\n", "&\n"),
        ("--posix", "N;s/\\n/-/", "a\nb\n", "a-b\n"),
        ("--posix", "a\\\ntext", "a\n", "a\ntext\n"),
        ("--posix", "1,2c\\\ntext", "a\nb\n", "text\n"),
        ("--posix", r"{s/a\+/X/;}", "aaa a+\n", "aaa X\n"),
        ("", "1~2p", "a\nb\n", "a\na\nb\n"),
    ] {
        let result = shell
            .exec_with_options(
                &format!("sed {flags} '{script}'"),
                ExecOptions {
                    stdin: Some(input.into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (0, expected),
            "{flags} {script}: {result:?}"
        );
        assert_eq!(result.stderr, "", "{flags} {script}");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn sed_posix_rejects_extensions_before_file_publication() {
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
            .exec(
                "printf 'a\\nb\\n' >input; printf 'backup\\n' >input.bak; printf 'keep\\n' >output"
            )
            .unwrap()
            .exit_code,
        0
    );
    let entries = shell.exec("ls -1A").unwrap().stdout;
    for script in [
        "1~2p",
        "0,/a/p",
        "1,+1p",
        "1,~2p",
        "Q",
        "z",
        "F",
        "T",
        "q 1",
        "l 10",
        "a text",
        "1,2a\\\ntext",
        "1,2i\\\ntext",
        "1,2=",
        "1,2l",
        "s/a/b/i",
        "s/a/b/I",
        "s/a/b/m",
        "s/a/b/M",
        "/a/Ip",
        "{1~2p;}",
    ] {
        // Check the exact stdin failure, then ensure compilation precedes all writes.
        for command in [
            format!("sed --posix '{script}'"),
            format!("sed --posix -i.bak 'w /output\n{script}' /input"),
        ] {
            let result = shell
                .exec_with_options(
                    &command,
                    ExecOptions {
                        stdin: Some("a\nb\n".into()),
                        env: [("LC_ALL".into(), "C".into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (1, ""),
                "{command}: {result:?}"
            );
            assert!(!result.stderr.is_empty(), "{command}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell.exec("cat input input.bak output").unwrap().stdout,
                "a\nb\nbackup\nkeep\n"
            );
            assert_eq!(shell.exec("ls -1A").unwrap().stdout, entries);
        }
    }
}
