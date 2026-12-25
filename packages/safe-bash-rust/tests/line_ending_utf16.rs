use safe_bash_rust::commands::coreutils::try_run_coreutil;
use safe_bash_rust::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use safe_bash_rust::{BackendMode, ExecutionBudget, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn utf16_matches_recorded_dos2unix_751_results() {
    // Original dos2unix/unix2dos 7.5.1, LC_ALL=C.UTF-8. Only the Rust
    // implementation runs here; expected bytes are recorded reference outputs.
    let cases = [
        (
            "dos2unix",
            [].as_slice(),
            b"\xff\xfeA\0\r\0\n\0B\0\n\0".as_slice(),
            b"A\nB\n".as_slice(),
        ),
        (
            "dos2unix",
            &["-u", "-b"],
            b"\xff\xfeA\0\r\0\n\0B\0\n\0",
            b"\xff\xfeA\0\n\0B\0\n\0",
        ),
        (
            "unix2dos",
            &["-ub"],
            b"\0A\0\r\0\n\0B\0\n",
            b"\xef\xbb\xbfA\r\nB\r\n",
        ),
        (
            "unix2dos",
            &["-ub", "-u"],
            b"\0A\0\r\0\n\0B\0\n",
            b"\xfe\xff\0A\0\r\0\n\0B\0\r\0\n",
        ),
        ("dos2unix", &["--assume-utf16le"], b"A\0\r\0\n\0", b"A\n"),
        (
            "dos2unix",
            &["--keep-utf16", "--keep-bom"],
            b"\xfe\xff\0A\0\r\0\n",
            b"\xfe\xff\0A\0\n",
        ),
        (
            "unix2dos",
            &["--assume-utf16be", "--keep-utf16", "-r"],
            b"\0A\0\n",
            b"\0A\0\r\0\n",
        ),
        ("dos2unix", &["-u"], b"\xff\xfeA\0\r\0\n\0", b"A\0\n\0"),
        (
            "dos2unix",
            &["-u", "-m"],
            b"\xff\xfeA\0\r\0\n\0",
            b"\xff\xfeA\0\n\0",
        ),
        ("dos2unix", &["-ub"], b"\xff\xfeA\0\r\0\n\0", b"A\n"),
        ("dos2unix", &["-ul"], b"\xef\xbb\xbfA\r\n", b"A\n"),
        (
            "dos2unix",
            &[],
            b"\xff\xfe\xe9\0=\xd8\0\xde\r\0\n\0",
            "é😀\n".as_bytes(),
        ),
        (
            "unix2dos",
            &[],
            b"\xfe\xff\0\xe9\xd8=\xde\0\0\n",
            "\u{feff}é😀\r\n".as_bytes(),
        ),
        (
            "dos2unix",
            &["-u", "-b"],
            b"\xff\xfe\xe9\0=\xd8\0\xde\r\0\n\0",
            b"\xff\xfe\xe9\0=\xd8\0\xde\n\0",
        ),
        (
            "dos2unix",
            &["-7"],
            b"\xff\xfe\xe9\0\r\0\n\0",
            "é\n".as_bytes(),
        ),
        (
            "dos2unix",
            &["-u", "-ascii"],
            b"\xff\xfeA\0\r\0\n\0",
            b"A\n",
        ),
        (
            "dos2unix",
            &["-u", "-c", "ascii"],
            b"\xff\xfeA\0\r\0\n\0",
            b"A\n",
        ),
        (
            "dos2unix",
            &["-l"],
            b"\xff\xfeA\0\r\0\n\0B\0\n\0",
            b"A\n\nB\n",
        ),
        (
            "unix2dos",
            &["-l"],
            b"\xff\xfeA\0\r\0\n\0B\0\n\0",
            b"\xef\xbb\xbfA\r\nB\r\n\r\n",
        ),
        (
            "dos2unix",
            &["-e", "-u", "-b"],
            b"\xff\xfeA\0",
            b"\xff\xfeA\0\n\0",
        ),
        (
            "unix2dos",
            &["-e", "-u"],
            b"\xfe\xff\0A",
            b"\xfe\xff\0A\0\r\0\n",
        ),
        (
            "dos2unix",
            &[],
            b"\xff\xfe\r\x01\n\x01\r\0\n\0",
            "čĊ\n".as_bytes(),
        ),
        (
            "dos2unix",
            &["-c", "mac"],
            b"\xff\xfeA\0\r\0B\0\r\0\n\0",
            b"A\nB\r\n",
        ),
        (
            "unix2dos",
            &["-c", "mac", "-u"],
            b"\xfe\xff\0A\0\n\0B\0\r\0\n",
            b"\xfe\xff\0A\0\r\0B\0\r\0\n",
        ),
        // Neighboring byte-mode controls, including binary input and UTF-8 BOMs.
        ("dos2unix", &[], b"A\r\nB\n", b"A\nB\n"),
        ("unix2dos", &[], b"A\r\nB\n", b"A\r\nB\r\n"),
        ("dos2unix", &["-u"], b"A\r\n", b"A\n"),
        ("dos2unix", &[], b"\xef\xbb\xbfA\r\n", b"A\n"),
        ("unix2dos", &[], b"\xef\xbb\xbfA\n", b"\xef\xbb\xbfA\r\n"),
        ("dos2unix", &["-f"], b"A\0\r\n", b"A\0\n"),
        ("dos2unix", &["-7"], b"\xe9\r\n", b" \n"),
    ];
    let mut failures = Vec::new();
    for (command, args, input, expected) in cases {
        let result = try_run_coreutil(
            command,
            &args.iter().map(|arg| (*arg).into()).collect::<Vec<_>>(),
            &bytes_to_stream_string(input),
            "/",
            &[("LC_ALL".into(), "C.UTF-8".into())].into(),
            &MemoryVfs::new().fuse(),
            &ExecutionBudget::default(),
        )
        .unwrap();
        if result.exit_code != 0
            || !result.stderr.is_empty()
            || stream_string_to_bytes(&result.stdout) != expected
        {
            failures.push(format!(
                "{command} {args:?}: {result:?}, expected {expected:?}"
            ));
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn utf16_conversion_uses_native_virtual_files_and_redirection() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec(
        "printf '\\377\\376A\\0\\r\\0\\n\\0' > /input; dos2unix -q -u -b -n /input /output && unix2dos -q -u /output && dos2unix -q -O /output"
    ).unwrap();
    assert!(!result.used_typescript_bridge);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "A\n");
    assert_eq!(result.stderr, "");
}

#[test]
fn utf16_conversion_obeys_cancellation_and_resource_limits() {
    for (memory, output, cancelled, expected) in [
        (0, 1024, false, "Memory budget exceeded"),
        (1024, 2, false, "maxOutputBytes"),
        (1024, 1024, true, "cancelled"),
    ] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: memory,
                max_output_bytes: output,
                ..Default::default()
            },
            None,
        );
        if cancelled {
            budget.cancel_token.cancel();
        }
        let result = try_run_coreutil(
            "unix2dos",
            &[],
            &bytes_to_stream_string(b"\xff\xfeA\0\n\0"),
            "/",
            &Default::default(),
            &MemoryVfs::new().fuse(),
            &budget,
        )
        .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(expected), "{result:?}");
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn invalid_utf16_preserves_virtual_files() {
    for input in [
        "\\377\\376A\\0X",
        "\\377\\376A\\0\\0\\330",
        "\\377\\376A\\0\\0\\334",
    ] {
        for args in ["-n /input /output", "/input"] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell
                .exec(&format!("printf '{input}' > /input; printf keep > /output"))
                .unwrap();
            let before = shell.exec("cat /input").unwrap().stdout;
            let result = shell.exec(&format!("dos2unix {args}")).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert_eq!(shell.exec("cat /input").unwrap().stdout, before);
            assert_eq!(shell.exec("cat /output").unwrap().stdout, "keep");
        }
    }
}
