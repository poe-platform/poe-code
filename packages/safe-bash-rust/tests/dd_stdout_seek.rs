use mcp_protocol_rust::json::{Value, parse};
use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions, VfsEntryKind};
use std::sync::Arc;

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string")
    };
    String::from_utf16(value).unwrap()
}

#[test]
fn dd_stdout_seek_matches_recorded_native_bytes_metadata_and_cleanup() {
    // GNU dd 9.11: 32 scripts across three filesystems, including named-output controls.
    let Value::Array(cases) = parse(
        include_bytes!("fixtures/dd-stdout-seek.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("expected cases")
    };
    assert_eq!(cases.len(), 32);
    let mut mismatches = Vec::new();
    for profile in ["memory", "mount", "overlay"] {
        for case in &cases {
            let name = format!("{profile}/{}", text(case.get("name").unwrap()));
            let lower = Arc::new(MemoryVfs::new().fuse());
            let upper = Arc::new(MemoryVfs::new().fuse());
            let fs: Arc<dyn FuseFileSystem> = match profile {
                "mount" => Arc::new(
                    MountFuse::new(vec![FuseMount {
                        path: "/".into(),
                        core: upper.clone(),
                        read_only: false,
                    }])
                    .unwrap(),
                ),
                "overlay" => Arc::new(OverlayFuse::new(lower.clone(), upper.clone()).unwrap()),
                _ => upper.clone(),
            };
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell.exec(&text(case.get("script").unwrap())).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{name}"
            );
            assert_eq!(result.stdout, text(case.get("stdout").unwrap()), "{name}");
            assert!(!result.used_typescript_bridge, "{name}");
            let Value::Array(files) = case.get("files").unwrap() else {
                panic!("expected files")
            };
            for file in files {
                let Value::Array(fields) = file else {
                    panic!("expected file")
                };
                let path = format!("/{}", text(&fields[0]));
                let stat = stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default());
                if fields.len() == 1 {
                    assert!(stat.unwrap_err().starts_with("ENOENT:"), "{name}/{path}");
                    continue;
                }
                let stat = stat.unwrap();
                assert_eq!(stat.metadata.kind, VfsEntryKind::File, "{name}/{path}");
                assert_eq!(
                    Value::Number((stat.metadata.mode & 0o7777) as f64),
                    fields[1],
                    "{name}/{path}"
                );
                assert_eq!(
                    Value::Number(stat.metadata.nlink.unwrap() as f64),
                    fields[2],
                    "{name}/{path}"
                );
                let bytes = run_fuse_future(read_fuse_file(
                    fs.as_ref(),
                    path.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                let expected = text(&fields[3]);
                let expected: Vec<u8> = (0..expected.len())
                    .step_by(2)
                    .map(|i| u8::from_str_radix(&expected[i..i + 2], 16).unwrap())
                    .collect();
                if bytes != expected {
                    mismatches.push(format!("{name}/{path}: {bytes:?} != {expected:?}"));
                }
            }
            let cleanup = shell
                .exec("rm -f input output alias reader status; find . -type f")
                .unwrap();
            assert_eq!(
                (
                    cleanup.exit_code,
                    cleanup.stdout.as_str(),
                    cleanup.stderr.as_str()
                ),
                (0, "", ""),
                "{name}"
            );
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
            if profile != "memory" {
                run_fuse_future(upper.destroy()).unwrap();
            }
            run_fuse_future(lower.destroy()).unwrap();
        }
    }
    assert!(
        mismatches.is_empty(),
        "{} mismatched files:\n{}",
        mismatches.len(),
        mismatches.join("\n")
    );
}

#[test]
fn dd_stdout_seek_uses_shared_offsets_and_byte_units() {
    for open in [
        "exec 5<>output",
        "exec 5>output; printf 0123456789abcdefghijklmnop >output",
    ] {
        for flags in [
            "bs=1 seek=2",
            "bs=4 oseek=2B",
            "ibs=1 obs=4 seek=2 oflag=seek_bytes",
        ] {
            let fs = Arc::new(MemoryVfs::new().fuse());
            let mut shell = Shell::new(
                fs.clone(),
                ShellOptions {
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let script = format!(
                "printf 0123456789abcdefghijklmnop >output; {open}; exec 6>&5; printf ABC >&5; printf xyz | dd {flags} count=3 conv=notrunc status=none >&6; printf END >&5; exec 5>&-; exec 6>&-; cat output"
            );
            let result = shell.exec(&script).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "ABC34xyzENDbcdefghijklmnop", ""),
                "{open} {flags}"
            );
            assert!(!result.used_typescript_bridge);
            drop(shell);
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}

#[test]
fn dd_retained_input_skip_count_and_unread_suffix_controls() {
    // Small independent byte slices preserve partial-block and count=0 coverage.
    for profile in ["memory", "mount", "overlay"] {
        for input in ["abcdefg", "abcdefghijklmno"] {
            for bs in [1, 4] {
                for skip in [0, 1, 3] {
                    for count in [0, 1, 3] {
                        for start in [0, 3] {
                            let storage = Arc::new(MemoryVfs::new().fuse());
                            let fs: Arc<dyn FuseFileSystem> = match profile {
                                "mount" => Arc::new(
                                    MountFuse::new(vec![FuseMount {
                                        path: "/".into(),
                                        core: storage,
                                        read_only: false,
                                    }])
                                    .unwrap(),
                                ),
                                "overlay" => Arc::new(
                                    OverlayFuse::new(storage, Arc::new(MemoryVfs::new().fuse()))
                                        .unwrap(),
                                ),
                                _ => storage,
                            };
                            let mut shell = Shell::new(
                                fs.clone(),
                                ShellOptions {
                                    cwd: Some("/".into()),
                                    mode: BackendMode::NativeOnly,
                                    ..Default::default()
                                },
                            );
                            let result = shell.exec(&format!("printf {input} >input; exec 3<input; exec 4<&3; dd bs=1 count={start} status=none <&3 >prefix; dd bs={bs} skip={skip} count={count} status=none <&4; printf :; cat <&3; exec 3<&-; exec 4<&-; cat input")).unwrap();
                            let begin = (start + bs * skip).min(input.len());
                            let end = (begin + bs * count).min(input.len());
                            let expected =
                                format!("{}:{}{}", &input[begin..end], &input[end..], input);
                            assert_eq!(
                                (
                                    result.exit_code,
                                    result.stdout.as_str(),
                                    result.stderr.as_str()
                                ),
                                (0, expected.as_str(), ""),
                                "{profile} {input} bs={bs} skip={skip} count={count} start={start}"
                            );
                            assert!(!result.used_typescript_bridge);
                            drop(shell);
                            run_fuse_future(fs.destroy()).unwrap();
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn dd_positive_stdout_seek_rejects_pipes() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for count in [0, 3] {
        let result = shell
            .exec(&format!(
                "set -o pipefail; printf xyz | dd bs=1 seek=2 count={count} status=none | cat"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert!(
            result
                .stderr
                .contains("dd: 'standard output': cannot seek: Illegal seek"),
            "{}",
            result.stderr
        );
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn dd_zero_count_seek_preserves_file_size_and_checks_cursor_overflow() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("printf abc >output; exec 5<>output; dd bs=1 seek=4294967297 count=0 status=none >&5; cat <&5; cat output; dd bs=1 seek=18446744073709551615 count=0 status=none >&5; printf ':%s:' \"$?\"; cat <&5; exec 5>&-; cat output").unwrap();
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stdout, "abc:1:abc");
    assert_eq!(
        result.stderr,
        "dd: 'standard output': cannot seek: File too large\n"
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
