use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

#[test]
fn files0_reads_virtual_starting_points() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("mkdir -p tree/sub; touch tree/a.txt; printf 'tree/a.txt\\0tree/sub\\0' >roots")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    // Recorded GNU findutils 4.9.0 audit output; no host reference is invoked.
    let result = shell
        .exec("find -files0-from roots -maxdepth 0 -print")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "tree/a.txt\ntree/sub\n", "")
    );
    assert!(!result.used_typescript_bridge);
}

#[test]
fn files0_preserves_records_and_path_bytes_from_files_and_streams() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    for name in [b"/a".as_slice(), b"/-name", b"/line\nbreak", b"/\xc3\xa9"] {
        run_fuse_future(write_fuse_file(fs.as_ref(), name, b"", &Default::default())).unwrap();
    }
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    // Empty input visits nothing; the final record need not end with NUL.
    for (input, expected, code) in [
        (b"".as_slice(), b"".as_slice(), 0),
        (b"a", b"a\0", 0),
        (b"a\0a\0", b"a\0a\0", 0),
        (
            b"-name\0line\nbreak\0\xc3\xa9\0",
            b"-name\0line\nbreak\0\xc3\xa9\0",
            0,
        ),
        (b"\0a\0\0", b"a\0", 1),
    ] {
        run_fuse_future(write_fuse_file(
            fs.as_ref(),
            b"/roots",
            input,
            &Default::default(),
        ))
        .unwrap();
        for source in ["roots", "-", "- <roots"] {
            let result = shell
                .exec_with_stream(
                    &format!("find -files0-from {source} -maxdepth 0 -print0"),
                    input
                        .iter()
                        .map(|&byte| Ok(vec![byte]))
                        .collect::<Vec<_>>()
                        .into_iter(),
                )
                .unwrap();
            assert_eq!(result.exit_code, code, "{source}: {input:?}: {result:?}");
            assert_eq!(stream_string_to_bytes(&result.stdout), expected);
            if code == 0 {
                assert!(result.stderr.is_empty(), "{result:?}");
            } else {
                assert_eq!(result.stderr.matches("zero-length").count(), 2);
            }
            assert!(!result.used_typescript_bridge);
        }
    }
}

#[test]
fn files0_validates_before_reading_and_stays_in_the_virtual_filesystem() {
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
            .exec("touch a; printf 'a\\0' >roots")
            .unwrap()
            .exit_code,
        0
    );
    for (args, message) in [
        ("a -files0-from -", "starting points"),
        ("-files0-from", "requires an argument"),
        ("-files0-from - -unsupported", "unsupported"),
        ("-files0-from /etc/passwd", "ENOENT"),
        ("-files0-from /", "EISDIR"),
    ] {
        let result = shell
            .exec_with_stream(
                &format!("find {args}"),
                std::iter::from_fn(|| -> Option<Result<Vec<u8>, String>> {
                    panic!("unexpected stdin read")
                }),
            )
            .unwrap();
        assert_ne!(result.exit_code, 0, "{args}: {result:?}");
        assert!(result.stderr.contains(message), "{args}: {result:?}");
        assert!(result.stdout.is_empty());
    }
    for expression in ["-false -a -delete", "-true -o -delete"] {
        let result = shell
            .exec(&format!("find -files0-from roots {expression}"))
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (0, "", "")
        );
        assert_eq!(shell.exec("test -f a").unwrap().exit_code, 0);
    }
    let result = shell
        .exec("find -type f -files0-from roots -name a -printf '%f\\n'")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "a\n", "")
    );
}

#[test]
fn files0_quit_stops_reading_and_flushes_exec_batches() {
    let mut shell = Shell::new(
        Arc::new(MemoryVfs::new().fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("touch a").unwrap().exit_code, 0);
    let result = shell
        .exec_with_stream(
            "find -files0-from - -exec echo '{}' + -quit",
            std::iter::once(Ok(b"a\0".to_vec())).chain(std::iter::from_fn(
                || -> Option<Result<Vec<u8>, String>> { panic!("read after quit") },
            )),
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "a\n", "")
    );

    assert_eq!(
        shell
            .exec("printf 'a\\0' >roots; printf '%70000s' missing >>roots")
            .unwrap()
            .exit_code,
        0
    );
    shell.set_limits(ShellLimits {
        max_input_bytes: 65536,
        ..Default::default()
    });
    let result = shell.exec("find -files0-from roots -print -quit").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "a\n", "")
    );
}

#[test]
fn files0_releases_record_memory_and_preserves_child_stdin() {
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
            .exec("touch a; printf 'a\\0' >roots")
            .unwrap()
            .exit_code,
        0
    );
    for args in ["a", "-files0-from roots"] {
        let result = shell
            .exec_with_options(
                &format!("find {args} -exec cat \\;"),
                ExecOptions {
                    stdin: Some("payload".into()),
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
            (0, "payload", "")
        );
    }
    shell.set_limits(ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let result = shell
        .exec_with_stream(
            "find -files0-from - -false",
            (0..1000).map(|_| Ok(b"a\0".to_vec())),
        )
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
}

#[test]
fn files0_enforces_input_memory_output_and_filesystem_limits() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/a",
        b"",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        fs.as_ref(),
        b"/roots",
        b"a\0a\0",
        &Default::default(),
    ))
    .unwrap();
    for (limits, expected) in [
        (
            ShellLimits {
                max_input_bytes: 3,
                ..Default::default()
            },
            "maxInputBytes",
        ),
        (
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "maxOutputBytes",
        ),
        (
            ShellLimits {
                max_filesystem_operations: 1,
                ..Default::default()
            },
            "maxFileSystemOperations",
        ),
    ] {
        for source in ["roots", "-", "- <roots"] {
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            shell.set_limits(limits.clone());
            let result = shell.exec_with_stream(
                &format!("find -files0-from {source}"),
                [Ok(b"a\0a\0".to_vec())].into_iter(),
            );
            match result {
                Err(error) => assert!(error.contains(expected), "{source}: {error}"),
                Ok(result) => {
                    // Redirected file input reports its existing EFBIG diagnostic.
                    assert_eq!(expected, "maxInputBytes", "{source}: {result:?}");
                    assert_eq!(result.exit_code, 1, "{source}: {result:?}");
                    assert!(result.stderr.contains("EFBIG"), "{source}: {result:?}");
                }
            }
        }
    }
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(ShellLimits {
        max_memory_bytes: 4096,
        ..Default::default()
    });
    let error = shell
        .exec_with_stream("find -files0-from -", [Ok(vec![b'a'; 8192])].into_iter())
        .unwrap_err();
    assert!(
        error.contains("Memory budget") || error.contains("maxMemoryBytes"),
        "{error}"
    );
}
