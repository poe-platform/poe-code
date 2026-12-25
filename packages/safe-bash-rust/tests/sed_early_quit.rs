use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn quit_does_not_open_later_operands() {
    // First two cases are recorded GNU sed 4.9, LC_ALL=C; no reference process or host files.
    for (args, input, other, stdin, expected, status) in [
        ("q a missing", "one\ntwo\n", "three\nfour\n", "", "one\n", 0),
        ("q a missing", "a\n", "b\n", "a\n", "a\n", 0),
        (
            "--debug q a missing",
            "a\n",
            "b\n",
            "",
            "SED PROGRAM:\n  q\nINPUT:   'a' line 1\nPATTERN: a\nCOMMAND: q\na\n",
            0,
        ),
        ("'q; $p' a missing", "a\n", "three\nfour\n", "", "a\n", 0),
        ("'2,$p; q' a missing", "a\n", "three\nfour\n", "", "a\n", 0),
        ("'{q;}; $p' a missing", "a\n", "three\nfour\n", "", "a\n", 0),
        ("-n q a missing", "a\n", "three\nfour\n", "", "", 0),
        ("'q 7' a missing", "a\n", "three\nfour\n", "", "a\n", 7),
        ("'Q 7' a missing", "a\n", "three\nfour\n", "", "", 7),
        ("q empty a missing", "a\n", "three\nfour\n", "", "a\n", 0),
        (
            "q - missing",
            "a\n",
            "three\nfour\n",
            "stdin\n",
            "stdin\n",
            0,
        ),
        (
            "'2q' a b missing",
            "a\n",
            "three\nfour\n",
            "",
            "a\nthree\n",
            0,
        ),
        (
            "'n;q' a b missing",
            "a\n",
            "three\nfour\n",
            "",
            "a\nthree\n",
            0,
        ),
        (
            "'N;q' a b missing",
            "a\n",
            "three\nfour\n",
            "",
            "a\nthree\n",
            0,
        ),
        ("-s q a missing", "a\n", "three\nfour\n", "", "a\n", 0),
        (
            "-z q a missing",
            "one\0two\0",
            "three\nfour\n",
            "",
            "one\0",
            0,
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let setup = shell.exec_with_options(
            &format!("cat >a; printf '{other}' >b; printf 's/o/O/g\\n' >script; touch empty; chmod 644 a b script"),
            ExecOptions { stdin: Some(input.into()), ..Default::default() },
        ).unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell.exec("stat -c '%i %a %s' a b script; ls -1A").unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some(stdin.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (status, expected, ""),
            "{args}, input={input:?}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
        let after = shell.exec("stat -c '%i %a %s' a b script; ls -1A").unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout, "{args}");
        let contents = shell.exec("cat a b script").unwrap();
        assert_eq!(contents.exit_code, 0, "{contents:?}");
        assert_eq!(
            contents.stdout,
            format!("{input}{other}s/o/O/g\n"),
            "{args}"
        );
    }
}

#[test]
fn lazy_inputs_preserve_cross_file_state_and_last_addresses() {
    for (args, expected) in [
        ("-n '$p' a empty b empty", "four\n"),
        ("-n '2,$p' a empty b", "two\nthree\nfour\n"),
        ("-n '2h;3{g;p;}' a b", "two\n"),
        ("-n '3{F;=;p;}' a b", "b\n3\nthree\n"),
        ("-n 'N;F;=;p' one b", "b\n2\none\nthree\n"),
        ("-n 'n;F;=;p' one b", "b\n2\nthree\n"),
        ("-n '2,3p' a b", "two\nthree\n"),
        ("-sn '$p' a b", "two\nfour\n"),
        ("'2q' one - - b missing", "one\nstdin\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("printf 'one\\ntwo\\n' >a; printf 'three\\nfour\\n' >b; printf 'one\\n' >one; touch empty").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some("stdin\n".into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, expected, ""),
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
    }
}

#[test]
fn lookahead_reports_only_reached_input_errors() {
    for (args, expected) in [
        ("q missing a missing-later", "a\n"),
        ("'$p;q' a missing", "a\na\n"),
        ("-n '$p;q' a missing b missing-later", ""),
    ] {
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
                .exec("printf 'a\\n' >a; printf 'b\\n' >b")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec(&format!("sed {args}")).unwrap();
        assert_eq!(result.exit_code, 2, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(
            result.stderr, "sed: ENOENT: no such file or directory, readStream '/missing'\n",
            "{args}"
        );
        assert!(!result.used_typescript_bridge, "{args}");
    }
}
