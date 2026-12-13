use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn zero_count_leaves_shared_stdin_at_its_current_offset() {
    for profile in ["memory", "mount", "overlay"] {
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
        for length in [7, 4097, 65537] {
            let mut input = vec![b'x'; length - 7];
            input.extend_from_slice(b"a\0\xff\nb\0\xff");
            run_fuse_future(write_fuse_file(
                fs.as_ref(),
                b"/input",
                &input,
                &Default::default(),
            ))
            .unwrap();
            for offset in [0, 1] {
                let remaining = &input[offset..];
                // Recorded GNU behavior: +0/+1 copy everything, ordinary zero
                // leaves stdin untouched, and nonzero tail consumes to EOF.
                for (command, first, rest) in [
                    ("tail -n 0", &b""[..], remaining),
                    ("tail -c 0", &b""[..], remaining),
                    ("head -n 0", &b""[..], remaining),
                    ("head -c 0", &b""[..], remaining),
                    ("tail -n +0", remaining, &b""[..]),
                    ("tail -n +1", remaining, &b""[..]),
                    ("tail -c +0", remaining, &b""[..]),
                    ("tail -c +1", remaining, &b""[..]),
                    ("tail -n 1", &b"b\0\xff"[..], &b""[..]),
                    ("tail -c 1", &b"\xff"[..], &b""[..]),
                    ("head -n -0", remaining, &b""[..]),
                    ("head -c -0", remaining, &b""[..]),
                ] {
                    for pipeline in [false, true] {
                        let script = if pipeline {
                            format!(
                                "cat input | {{ head -c {offset} >prior; {command} >first; status=$?; cat >rest; exit $status; }}"
                            )
                        } else {
                            format!(
                                "exec 3<input; head -c {offset} <&3 >prior; {command} <&3 >first; status=$?; cat <&3 >rest; exec 3<&-; exit $status"
                            )
                        };
                        let case = format!("{profile}/{length}/{offset}/{script}");
                        let result = shell.exec(&script).unwrap();
                        assert_eq!(
                            (
                                result.exit_code,
                                result.stdout.as_str(),
                                result.stderr.as_str()
                            ),
                            (0, "", ""),
                            "{case}"
                        );
                        assert!(!result.used_typescript_bridge, "{case}");
                        for (path, expected) in [
                            ("/prior", &input[..offset]),
                            ("/first", first),
                            ("/rest", rest),
                        ] {
                            let actual = run_fuse_future(read_fuse_file(
                                fs.as_ref(),
                                path.as_bytes(),
                                &Default::default(),
                            ))
                            .unwrap();
                            assert!(
                                actual == expected,
                                "{case}/{path}: expected {} bytes, got {}",
                                expected.len(),
                                actual.len()
                            );
                        }
                    }
                }
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
        if profile != "memory" {
            run_fuse_future(upper.destroy()).unwrap();
        }
        run_fuse_future(lower.destroy()).unwrap();
    }
}

#[test]
fn zero_count_still_validates_options_and_operands_and_emits_headers() {
    let (mut shell, _) = Shell::with_memory_fs();
    for flag in ["-n", "-c"] {
        for (arguments, status) in [
            ("missing", 1),
            ("/", 1),
            ("--unknown", 2),
            ("--bytes=invalid", 2),
        ] {
            let result = shell.exec(&format!("tail {flag} 0 {arguments}")).unwrap();
            assert_eq!(result.exit_code, status, "{arguments}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.starts_with("tail: "), "{result:?}");
        }
        let result = shell
            .exec(&format!("printf abc | {{ tail {flag} 0 -v; cat; }}"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        assert_eq!(result.stdout, "==> standard input <==\nabc");
    }
}
