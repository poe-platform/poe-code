use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn read_record_matches_recorded_gnu_sed_49() {
    // Recorded GNU sed 4.9 bytes; tests never invoke a reference executable.
    for (args, extra, input, expected) in [
        (
            "'R extra'",
            b"R1\nR2".as_slice(),
            b"a\nb\nc\n".as_slice(),
            b"a\nR1\nb\nR2c\n".as_slice(),
        ),
        ("'R extra'", b"R1\nR2\n", b"a\nb\n", b"a\nR1\nb\nR2\n"),
        ("'1R extra'", b"R1\nR2\n", b"a\nb\n", b"a\nR1\nb\n"),
        ("'2R extra'", b"R1\nR2", b"a\nb\nc\n", b"a\nb\nR1\nc\n"),
        ("'1,2R extra'", b"R1\nR2", b"a\nb\nc\n", b"a\nR1\nb\nR2c\n"),
        (
            "'R extra\nR extra'",
            b"R1\nR2",
            b"a\nb\nc\n",
            b"a\nR1\nR2b\nc\n",
        ),
        ("'R extra\nd'", b"R1\nR2", b"a\nb\nc\n", b"R1\nR2"),
        ("-n 'R extra'", b"R1\nR2", b"a\nb\nc\n", b"R1\nR2"),
        ("'R missing'", b"R1\nR2", b"a\nb\nc\n", b"a\nb\nc\n"),
        ("'R extra'", b"", b"a\nb", b"a\nb"),
        ("'R extra'", b"\n\n", b"a\nb\nc\n", b"a\n\nb\n\nc\n"),
        ("-z 'R extra'", b"R1\0R2", b"a\0b\0", b"a\0R1\0b\0R2"),
        (
            "'R extra'",
            b"\xff\0\n\xc3",
            b"a\nb\n",
            b"a\n\xff\0\nb\n\xc3",
        ),
        ("'R extra'", b"R1\nR2", b"a", b"a\nR1\n"),
        ("'R extra\nq'", b"R1\nR2", b"a\nb\n", b"a\nR1\n"),
        ("'R extra\nQ'", b"R1\nR2", b"a\nb\n", b""),
        (
            "--debug 'R extra'",
            b"R1\n",
            b"a\n",
            b"SED PROGRAM:\n  R extra\nINPUT:   'STDIN' line 1\nPATTERN: a\nCOMMAND: R extra\nEND-OF-CYCLE:\na\nR1\n",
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
        let setup = shell
            .exec_with_options(
                "cat >extra; printf OLD >output; chmod 644 extra output",
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(extra)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell
            .exec("stat -c '%i %a %s' extra output; ls -1A")
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        let result = shell
            .exec_with_options(
                &format!("sed {args}"),
                ExecOptions {
                    stdin: Some(bytes_to_stream_string(input)),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{args}");
        assert_eq!(result.stderr, "", "{args}");
        assert!(!result.used_typescript_bridge, "{args}");
        let after = shell
            .exec("stat -c '%i %a %s' extra output; ls -1A")
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout, "{args}");
        let contents = shell.exec("cat extra output").unwrap();
        assert_eq!(contents.exit_code, 0, "{contents:?}");
        assert_eq!(
            stream_string_to_bytes(&contents.stdout),
            [extra, b"OLD"].concat(),
            "{args}"
        );
    }
}

#[test]
fn auxiliary_cursor_is_shared_and_rewinds_for_separate_inputs() {
    for (args, expected) in [
        ("'R extra' one two", "a\nR1\nb\nR2\n"),
        ("-s 'R extra' one two", "a\nR1\nb\nR1\n"),
        ("-i 'R extra' one two; cat one two", "a\nR1\nb\nR1\n"),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell
            .exec("printf 'R1\\nR2\\n' >extra; printf 'a\\n' >one; printf 'b\\n' >two")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(&format!("sed {args}")).unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {result:?}");
        assert_eq!(result.stdout, expected, "{args}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn records_cross_stream_chunks_without_splitting_utf8() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let extra = format!("{}é\nlast", "x".repeat(65535));
    let setup = shell
        .exec_with_options(
            "cat >extra",
            ExecOptions {
                stdin: Some(extra.clone()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell
        .exec_with_options(
            "sed -n 'R extra'",
            ExecOptions {
                stdin: Some("a\nb\nc\n".into()),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, extra);
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn auxiliary_read_limits_preserve_in_place_input_and_backup() {
    use safe_bash_rust::ShellLimits;
    for (limits, expected_error) in [
        (
            ShellLimits {
                max_input_bytes: 8,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 8,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
    ] {
        let mut shell = Shell::new(
            Arc::new(MemoryVfs::new().fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let setup = shell.exec("printf 'a\\n' >input; printf OLD >input.bak; printf '123456789\\n' >extra; chmod 640 input input.bak").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let before = shell
            .exec("cat input input.bak extra; stat -c '%i %a %s' input input.bak extra; ls -1A")
            .unwrap();
        assert_eq!(before.exit_code, 0, "{before:?}");
        shell.set_limits(limits);
        let error = match shell.exec("sed -i.bak 'R extra' input") {
            Ok(result) => {
                assert_ne!(result.exit_code, 0, "{result:?}");
                result.stderr
            }
            Err(error) => error,
        };
        assert!(error.contains(expected_error), "{error}");
        shell.set_limits(ShellLimits::default());
        let after = shell
            .exec("cat input input.bak extra; stat -c '%i %a %s' input input.bak extra; ls -1A")
            .unwrap();
        assert_eq!(after.exit_code, 0, "{after:?}");
        assert_eq!(after.stdout, before.stdout);
    }
}

#[test]
fn posix_rejects_read_record_before_opening_output_files() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("printf 'a\\n' >input; printf OLD >input.bak; printf KEEP >output; printf 'R1\\n' >extra").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let before = shell
        .exec("cat input input.bak output extra; ls -1A")
        .unwrap();
    assert_eq!(before.exit_code, 0, "{before:?}");
    let result = shell
        .exec("sed --posix -i.bak 'w output\nR extra' input")
        .unwrap();
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(result.stderr.contains("POSIX mode"), "{result:?}");
    assert!(!result.used_typescript_bridge);
    let after = shell
        .exec("cat input input.bak output extra; ls -1A")
        .unwrap();
    assert_eq!(after.exit_code, 0, "{after:?}");
    assert_eq!(after.stdout, before.stdout);
}
