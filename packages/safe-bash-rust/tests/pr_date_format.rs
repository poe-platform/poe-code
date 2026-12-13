use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn date_format_forms_preserve_reports_and_redirected_file_identity() {
    // Recorded GNU pr output with LC_ALL=C, TZ=UTC, -l12 and -h T.
    let report = "\n\nAUDIT                              T                              Page 1\n\n\na\nb\n\n\n\n\n\n";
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
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
            },
        );
        assert_eq!(
            shell.exec("printf 'a\\nb\\n' > input").unwrap().exit_code,
            0
        );
        for date in [
            "--date-format=AUDIT",
            "--date-format AUDIT",
            "-D AUDIT",
            "-DAUDIT",
        ] {
            for input in ["input", "< input", "- < input"] {
                for (flags, expected) in [("", report), ("-t", "a\nb\n")] {
                    let command = format!("pr -l12 -h T {date} {flags} {input}");
                    let result = shell.exec(&command).unwrap();
                    assert_eq!(
                        (
                            result.exit_code,
                            result.stderr.as_str(),
                            result.stdout.as_str()
                        ),
                        (0, "", expected),
                        "{profile}: {command}"
                    );
                    assert!(!result.used_typescript_bridge);
                    for umask in ["022", "077"] {
                        let setup = shell
                            .exec(&format!(
                                "umask {umask}; printf old > output; ln output alias"
                            ))
                            .unwrap();
                        assert_eq!(setup.exit_code, 0, "{setup:?}");
                        let before =
                            stat_fuse_path(fs.as_ref(), b"/output", &Default::default()).unwrap();
                        let result = shell.exec(&format!(
                            "exec 3<output; {command} >output; status=$?; cat <&3; exec 3<&-; exit $status"
                        )).unwrap();
                        assert_eq!(
                            (
                                result.exit_code,
                                result.stdout.as_str(),
                                result.stderr.as_str()
                            ),
                            (0, expected, ""),
                            "{profile}: {command}"
                        );
                        assert!(!result.used_typescript_bridge);
                        for path in [b"/output".as_slice(), b"/alias"] {
                            assert_eq!(
                                run_fuse_future(read_fuse_file(
                                    fs.as_ref(),
                                    path,
                                    &Default::default()
                                ))
                                .unwrap(),
                                expected.as_bytes()
                            );
                            let after =
                                stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                            assert_eq!(after.metadata.identity, before.metadata.identity);
                            assert_eq!(after.metadata.mode, before.metadata.mode);
                            assert_eq!(after.metadata.nlink, Some(2));
                        }
                        assert_eq!(shell.exec("rm output alias").unwrap().exit_code, 0);
                    }
                }
            }
        }
        assert_eq!(shell.exec("rm input").unwrap().exit_code, 0);
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
        if profile != "memory" {
            run_fuse_future(upper.destroy()).unwrap();
        }
        run_fuse_future(lower.destroy()).unwrap();
    }
}

#[test]
fn missing_date_format_reports_required_argument_and_preserves_redirection_truncation() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (option, message) in [
        ("-D", "pr: option requires an argument -- 'D'"),
        (
            "--date-format",
            "pr: option '--date-format' requires an argument",
        ),
    ] {
        assert_eq!(shell.exec("printf old > /output").unwrap().exit_code, 0);
        let result = shell.exec(&format!("pr {option} > /output")).unwrap();
        assert_eq!(result.exit_code, 1);
        assert!(result.stdout.is_empty());
        assert_eq!(
            result.stderr,
            format!("{message}\nTry 'pr --help' for more information.\n")
        );
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/output", &Default::default())).unwrap(),
            b""
        );
    }
}
