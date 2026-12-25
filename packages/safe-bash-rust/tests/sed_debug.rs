use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn sed_debug_matches_recorded_gnu_49() {
    // GNU sed 4.9 recordings; no reference processes or host files at test time.
    for (args, input, expected) in [
        (
            "-n --debug '1h;2g;p'",
            "a\nb\n",
            concat!(
                "SED PROGRAM:\n  1 h\n  2 g\n  p\n",
                "INPUT:   'STDIN' line 1\nPATTERN: a\n",
                "COMMAND: 1 h\nHOLD:    a\nCOMMAND: 2 g\nCOMMAND: p\na\nEND-OF-CYCLE:\n",
                "INPUT:   'STDIN' line 2\nPATTERN: b\n",
                "COMMAND: 1 h\nCOMMAND: 2 g\nHOLD:    a\nCOMMAND: p\na\nEND-OF-CYCLE:\n",
            ),
        ),
        (
            "--debug 's/a/X/'",
            "aa\nb\n",
            concat!(
                "SED PROGRAM:\n  s/a/X/\n",
                "INPUT:   'STDIN' line 1\nPATTERN: aa\nCOMMAND: s/a/X/\n",
                "MATCHED REGEX REGISTERS\n  regex[0] = 0-1 'a'\nPATTERN: Xa\nEND-OF-CYCLE:\nXa\n",
                "INPUT:   'STDIN' line 2\nPATTERN: b\nCOMMAND: s/a/X/\nPATTERN: b\nEND-OF-CYCLE:\nb\n",
            ),
        ),
        ("-n '1h;2g;p'", "a\nb\n", "a\na\n"),
        ("'s/a/X/'", "aa\nb\n", "Xa\nb\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell
            .exec("printf EXTRA >extra; printf KEEP >output; chmod 644 extra output")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some(input.into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stderr, "", "{args}");
        assert_eq!(result.stdout.as_bytes(), expected.as_bytes(), "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
        let files = shell
            .exec("cat extra output; stat -c %a extra output")
            .unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, "EXTRAKEEP644\n644\n");
    }
}

#[test]
fn sed_debug_hold_regex_and_text_recordings() {
    // GNU 4.9 recordings shared with the TypeScript implementation's debug cases.
    let cases: Vec<(String, String, String)> =
        serde_json::from_str(include_str!("fixtures/sed-debug.json")).unwrap();
    for (command, input, expected) in cases {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec_with_options(
                &command,
                ExecOptions {
                    stdin: Some(input),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stderr, "", "{command}");
        assert_eq!(result.stdout, expected, "{command}");
        assert!(!result.used_typescript_bridge, "{command}");
    }
}

#[test]
fn sed_debug_keeps_traces_out_of_in_place_files() {
    for (operands, code, stderr) in [
        ("input", 0, ""),
        (
            "missing input",
            2,
            "sed: ENOENT: no such file or directory, lstat '/missing'\n",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("printf 'aa\\nb\\n' >input; chmod 640 input")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell
            .exec(&format!("sed --debug -i.bak 's/a/X/' {operands}"))
            .unwrap();
        assert_eq!(result.exit_code, code, "{result:?}");
        assert_eq!(result.stderr, stderr);
        assert_eq!(
            result.stdout,
            concat!(
                "SED PROGRAM:\n  s/a/X/\nINPUT:   'input' line 1\nPATTERN: aa\nCOMMAND: s/a/X/\n",
                "MATCHED REGEX REGISTERS\n  regex[0] = 0-1 'a'\nPATTERN: Xa\nEND-OF-CYCLE:\n",
                "INPUT:   'input' line 2\nPATTERN: b\nCOMMAND: s/a/X/\nPATTERN: b\nEND-OF-CYCLE:\n",
            )
        );
        assert!(!result.used_typescript_bridge);
        let files = shell
            .exec("cat input input.bak; stat -c %a input input.bak")
            .unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, "Xa\nb\naa\nb\n640\n640\n");
    }
}

#[test]
fn sed_debug_limits_prevent_in_place_publication() {
    for (limits, expected) in [
        (
            ShellLimits {
                max_output_bytes: 150,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_memory_bytes: 256,
                ..Default::default()
            },
            "maxMemoryBytes",
        ),
        (
            ShellLimits {
                max_loop_iterations: 5,
                ..Default::default()
            },
            "maxLoopIterations",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec("printf 'a\\n' >input").unwrap().exit_code, 0);
        shell.set_limits(limits);
        let error = shell
            .exec("sed --debug -i.bak ':again;h;b again' input")
            .unwrap_err();
        assert!(error.contains(expected), "{error}");
        shell.set_limits(ShellLimits::default());
        let files = shell.exec("cat input; test ! -e input.bak").unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, "a\n");
    }
}
