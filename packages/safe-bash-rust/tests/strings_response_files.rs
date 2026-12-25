use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn shell() -> Shell {
    Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

fn file(shell: &mut Shell, path: &str, bytes: &[u8]) {
    let result = shell
        .exec_with_stream(&format!("cat > '{path}'"), [Ok(bytes.to_vec())].into_iter())
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
}

#[test]
fn response_files_match_recorded_gnu_2_44_controls() {
    let mut shell = shell();
    file(&mut shell, "payload", b"AB\0CDE\0");
    file(&mut shell, "file space", b"XY\0ZAB\0");
    file(&mut shell, "inner", b"-n 2 payload");
    // Recorded reference outputs; no host strings binary is invoked.
    for (args, expected) in [
        (b"-n 2 -t x payload".as_slice(), "      0 AB\n      3 CDE\n"),
        (b"-n 2 -s \" | \" \"file space\"", "XY | ZAB | "),
        (b"@inner", "AB\nCDE\n"),
        (b"-n 2 file\\ space", "XY\nZAB\n"),
        (b"-n 2 -s ' | ' 'file space'", "XY | ZAB | "),
    ] {
        file(&mut shell, "args", args);
        let result = shell.exec("LC_ALL=C TZ=UTC strings @args").unwrap();
        assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
        assert_eq!(result.stdout, expected, "{args:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
    }
}

#[test]
fn response_tokens_preserve_empty_quotes_nul_and_non_utf8_bytes() {
    let mut shell = shell();
    file(&mut shell, "payload", b"AB\0CDE\0");
    for (args, expected) in [
        (b"-n 2 -s '' payload".as_slice(), b"ABCDE".as_slice()),
        (b"-n 2 -s '\xff' payload", b"AB\xffCDE\xff"),
        (b"-n 2 -s '\xc3\xa9' payload", b"AB\xc3\xa9CDE\xc3\xa9"),
        (
            b"-n 2 -s '\xef\xbb\xbf' payload",
            b"AB\xef\xbb\xbfCDE\xef\xbb\xbf",
        ),
        (
            b"-n 2 -s '\xee\x83\xbf' payload",
            b"AB\xee\x83\xbfCDE\xee\x83\xbf",
        ),
        (b"-n 2 -s 'a\\'b' payload", b"ABa'bCDEa'b"),
        (b"-n\t2\r\npayload\x0b\x0c\0 --invalid", b"AB\nCDE\n"),
        (b"-n 2 'payload", b"AB\nCDE\n"),
        (b"-n 2 payload\\", b"AB\nCDE\n"),
    ] {
        file(&mut shell, "args", args);
        let result = shell.exec("strings @args").unwrap();
        assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
        assert_eq!(
            safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout),
            expected,
            "{args:?}"
        );
        assert_eq!(result.stderr, "");
    }
}

#[test]
fn response_file_and_operand_names_retain_utf8_bytes() {
    use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
    let fs = Arc::new(MemoryVfs::new().fuse());
    for (path, data) in [
        (b"/args".as_slice(), b"@inner\xc3\xa9".as_slice()),
        (b"/inner\xc3\xa9", b"-n 2 'file\xee\x83\xbf'"),
        (b"/file\xee\x83\xbf", b"AB\0CDE\0"),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            path,
            data,
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("strings @args").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "AB\nCDE\n");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
}

#[test]
fn expansion_is_in_place_and_missing_response_files_stay_literal() {
    let mut shell = shell();
    file(&mut shell, "payload", b"AB\0CDE\0");
    file(&mut shell, "args", b"-n 2");
    file(&mut shell, "empty", b"");
    file(&mut shell, "@missing", b"literal\0");
    for (command, expected) in [
        ("strings -n 4 @args payload", "AB\nCDE\n"),
        ("strings @args -n 3 payload", "CDE\n"),
        ("strings -n 2 @empty payload", "AB\nCDE\n"),
        ("strings @missing", "literal\n"),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
    }
    file(&mut shell, "args", b"--bytes=0 payload");
    let result = shell.exec("strings @args").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("invalid number '0'"), "{result:?}");
}

#[test]
fn recursive_response_files_and_expansion_bombs_are_bounded() {
    for response in [b"@args".as_slice(), b"@inner"] {
        let mut shell = shell();
        file(&mut shell, "args", response);
        file(&mut shell, "inner", b"@./args");
        let result = shell.exec("strings @args").unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(result.stderr.contains("response file"), "{result:?}");
    }
    for (limits, response, expected) in [
        (
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            "                 ",
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_input_bytes: 16,
                ..Default::default()
            },
            "@inner @inner",
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_expansion_bytes: 16,
                ..Default::default()
            },
            "                 ",
            "maxExpansionBytes",
        ),
        (
            ShellLimits {
                max_expansion_fields: 4,
                ..Default::default()
            },
            "'' '' '' '' ''",
            "maxExpansionFields",
        ),
    ] {
        let mut shell = shell();
        file(&mut shell, "args", response.as_bytes());
        file(&mut shell, "inner", b"    ");
        shell.set_limits(limits);
        let error = shell.exec("strings @args").unwrap_err();
        assert!(error.contains(expected), "{error}");
    }
}

#[test]
fn nested_response_paths_use_cwd_and_preserve_filesystem_traversal() {
    let mut shell = shell();
    assert_eq!(
        shell
            .exec("mkdir -p /work/sub/deep; ln -s sub/deep /work/link; cd /work")
            .unwrap()
            .exit_code,
        0
    );
    file(&mut shell, "sub/args", b"@inner");
    file(&mut shell, "inner", b"-n 2 payload");
    file(&mut shell, "payload", b"AB\0CDE\0");
    for command in [
        "strings @sub/args",
        "strings @link/../args",
        "strings @sub/args @sub/args",
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {result:?}");
        let expected = if command == "strings @sub/args @sub/args" {
            "AB\nCDE\nAB\nCDE\n"
        } else {
            "AB\nCDE\n"
        };
        assert_eq!(result.stdout, expected);
        assert_eq!(result.stderr, "");
    }
    file(&mut shell, "names", b"payload");
    let result = shell.exec("strings -n 2 -- @names").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "AB\nCDE\n");
}

#[test]
fn depth_and_total_file_caps_allow_their_boundaries() {
    let mut shell = shell();
    for index in 0..64 {
        file(
            &mut shell,
            &format!("args{index}"),
            format!("@args{}", index + 1).as_bytes(),
        );
    }
    file(&mut shell, "args64", b"-n 2");
    let result = shell.exec("strings @args0").unwrap();
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("response files"), "{result:?}");
    let result = shell.exec("strings @args1").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    file(&mut shell, "empty", b"");
    for (count, code) in [(1999, 0), (2000, 1)] {
        file(&mut shell, "args", "@empty ".repeat(count).as_bytes());
        let result = shell.exec("strings @args").unwrap();
        assert_eq!(result.exit_code, code, "{result:?}");
        if code != 0 {
            assert!(result.stderr.contains("response files"), "{result:?}");
        }
    }
}

#[test]
fn response_reads_cross_chunks_and_keep_stdin_and_output_limits() {
    let mut shell = shell();
    let args = format!("{}-n 2", " ".repeat(65534));
    file(&mut shell, "args", args.as_bytes());
    for (max_output_bytes, expected) in [(7, None), (6, Some("maxOutputBytes"))] {
        shell.set_limits(ShellLimits {
            max_input_bytes: args.len(),
            max_output_bytes,
            ..Default::default()
        });
        let result = shell.exec_with_stream(
            "strings @args",
            b"AB\0CDE\0".chunks(1).map(|chunk| Ok(chunk.to_vec())),
        );
        if let Some(expected) = expected {
            assert!(result.unwrap_err().contains(expected));
        } else {
            let result = result.unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert_eq!(result.stdout, "AB\nCDE\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
        }
    }
}
