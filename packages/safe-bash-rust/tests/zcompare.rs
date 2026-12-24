use safe_bash_rust::commands::codecs::gzip_compress;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn compressed_comparisons_are_native_and_preserve_statuses() {
    let fs = MemoryVfs::new();
    for (path, content) in [
        ("/a.gz", b"alpha\nbeta\n".as_slice()),
        ("/b.gz", b"alpha\ngamma\n"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &gzip_compress(content),
            &Default::default(),
        ))
        .unwrap();
    }
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in ["zcmp", "zdiff"] {
        for (args, status) in [
            ("/a.gz /a.gz", 0),
            ("/a.gz /b.gz", 1),
            ("/a.gz /missing.gz", 2),
        ] {
            let result = shell.exec(&format!("{command} {args}")).unwrap();
            assert_eq!(result.exit_code, status, "{command} {args}: {result:?}");
            assert!(!result.used_typescript_bridge);
            if status == 0 {
                assert_eq!((result.stdout.as_str(), result.stderr.as_str()), ("", ""));
            }
        }
        let result = shell.exec(&format!("command -v {command}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stdout),
            (0, format!("{command}\n"))
        );
    }
}

#[test]
fn compressed_comparisons_decode_selected_operands_and_infer_raw_counterparts() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let packed = gzip_compress(b"alpha\nbeta\n");
    let mut members = gzip_compress(b"alpha\n");
    members.extend(gzip_compress(b"beta\n"));
    for (path, bytes) in [
        ("/a", b"alpha\nbeta\n".to_vec()),
        ("/a.gz", packed.clone()),
        ("/plain.gz", b"alpha\nbeta\n".to_vec()),
        ("/members.gz", members),
        ("/raw", packed.clone()),
        ("/raw.gz", gzip_compress(&packed)),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    for command in ["zcmp", "zdiff"] {
        for args in [
            "/a.gz",
            "/a /a.gz",
            "/a.gz /a",
            "/plain.gz /a",
            "/members.gz /a",
            "/raw.gz",
            "/raw /raw",
            "- /a.gz < /a.gz",
            "- - < /a.gz",
        ] {
            let result = shell.exec(&format!("{command} {args}")).unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{command} {args}"
            );
        }
        for args in ["/a", "/plain.gz", "", "/a /a /a", "/missing.gz", "/a.gz /"] {
            let result = shell.exec(&format!("{command} {args}")).unwrap();
            assert_eq!(result.exit_code, 2, "{command} {args}: {result:?}");
            assert!(!result.stderr.is_empty());
        }
        for suffix in [".gz", "-gz", ".z", "-z", ".Z", "-Z", ".tgz", ".taz"] {
            let path = format!("/a{suffix}");
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                &packed,
                &Default::default(),
            ))
            .unwrap();
            let result = shell.exec(&format!("{command} {path}")).unwrap();
            assert_eq!(result.exit_code, 0, "{command} {path}: {result:?}");
        }
    }
}

#[test]
fn compressed_comparisons_reject_corrupt_members_even_for_equal_inputs() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let good = gzip_compress(b"same\n");
    let mut crc = good.clone();
    crc[good.len() - 8] ^= 1;
    let mut size = good.clone();
    size[good.len() - 4] ^= 1;
    let mut members = good.clone();
    members.extend(&crc);
    for bytes in [
        vec![0x1f, 0x8b, 0],
        good[..good.len() - 4].to_vec(),
        crc,
        size,
        members,
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/bad.gz",
            &bytes,
            &Default::default(),
        ))
        .unwrap();
        for command in ["zcmp", "zdiff"] {
            for args in ["/bad.gz /bad.gz", "- - < /bad.gz"] {
                let result = shell.exec(&format!("{command} {args}")).unwrap();
                assert_eq!(result.exit_code, 2, "{command} {args}: {result:?}");
                assert_eq!(result.stdout, "");
                assert!(result.stderr.starts_with(command), "{result:?}");
            }
        }
    }
}

#[test]
fn compressed_comparisons_reuse_byte_and_diff_options() {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        ("/a.gz", b"a\0\xff".as_slice()),
        ("/b.gz", b"a\0\xfe"),
        ("/old.gz", b"old\n"),
        ("/new.gz", b"new\n"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path.as_bytes(),
            &gzip_compress(bytes),
            &Default::default(),
        ))
        .unwrap();
    }
    for (script, code, stdout) in [
        ("cmp -i 2 -n 0 /a.gz /b.gz", 0, ""),
        ("diff /a.gz /a.gz", 0, ""),
        (
            "zcmp /a.gz /b.gz",
            1,
            "/dev/fd/5 - differ: char 3, line 1\n",
        ),
        ("zcmp -l /a.gz /b.gz", 1, "3 377 376\n"),
        ("zcmp -s /a.gz /b.gz", 1, ""),
        ("zcmp -n 2 /a.gz /b.gz", 0, ""),
        ("zcmp -i 3 /a.gz /b.gz", 0, ""),
        (
            "zdiff /a.gz /b.gz",
            1,
            "Binary files /a.gz and /b.gz differ\n",
        ),
        ("zdiff /old.gz /new.gz", 1, "1c1\n< old\n---\n> new\n"),
        (
            "zdiff -u --label old --label new /old.gz /new.gz",
            1,
            "--- old\n+++ new\n@@ -1 +1 @@\n-old\n+new\n",
        ),
        (
            "zdiff -q /old.gz /new.gz",
            1,
            "Files /old.gz and /new.gz differ\n",
        ),
        ("zdiff -I old -I new /old.gz /new.gz", 0, ""),
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (code, stdout, ""),
            "{script}"
        );
    }
    for command in ["zcmp", "zdiff"] {
        for option in ["--help", "--version"] {
            let result = shell
                .exec(&format!("{command} {option} /missing.gz"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            assert!(result.stdout.contains(command));
        }
    }
}

#[test]
fn compressed_comparisons_share_input_decoded_and_output_budgets() {
    use safe_bash_rust::ShellLimits;
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = gzip_compress(&vec![b'x'; 4096]);
    for path in [b"/a.gz", b"/b.gz"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &input,
            &Default::default(),
        ))
        .unwrap();
    }
    for command in ["zcmp", "zdiff"] {
        for (limits, expected) in [
            (
                ShellLimits {
                    max_input_bytes: input.len() * 2 - 1,
                    ..Default::default()
                },
                "maxInputBytes",
            ),
            (
                ShellLimits {
                    max_memory_bytes: 6144,
                    ..Default::default()
                },
                "maxMemoryBytes",
            ),
            (
                ShellLimits {
                    max_memory_bytes: 1024,
                    ..Default::default()
                },
                "maxMemoryBytes",
            ),
        ] {
            shell.set_limits(limits);
            let error = shell.exec(&format!("{command} /a.gz /b.gz")).unwrap_err();
            assert!(error.contains(expected), "{command}: {error}");
        }
        shell.set_limits(ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        });
        let error = shell.exec(&format!("{command} --help")).unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{error}");
        shell.set_limits(ShellLimits {
            max_memory_bytes: 6144,
            ..Default::default()
        });
        let error = shell.exec(&format!("{command} - - < /a.gz")).unwrap_err();
        assert!(error.contains("maxMemoryBytes"), "{error}");
    }
}

#[test]
fn compressed_comparisons_check_cancellation_before_reading() {
    use safe_bash_rust::ExecutionBudget;
    let fs = MemoryVfs::new();
    let budget = ExecutionBudget::default();
    budget.cancel_token.cancel();
    for command in ["zcmp", "zdiff"] {
        let result = safe_bash_rust::commands::text::try_run_text_command(
            command,
            &["missing.gz".into(), "missing.gz".into()],
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stderr.contains("cancelled"), "{result:?}");
    }
}
