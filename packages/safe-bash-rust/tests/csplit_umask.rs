use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn csplit_honors_shell_umask_and_preserves_existing_modes_and_cleanup() {
    for (mask, mode) in [
        ("022", 0o644),
        ("077", 0o600),
        ("002", 0o664),
        ("000", 0o666),
    ] {
        for (command, existing, status, retained) in [
            ("csplit input 2", false, 0, true),
            ("csplit input '/two/'", false, 0, true),
            ("csplit -k input 2 '/missing/'", false, 1, true),
            ("csplit input 2 '/missing/'", false, 1, false),
            ("csplit input 2", true, 0, true),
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
            let setup = shell
                .exec(&format!(
                    "umask {mask} && printf 'one\\ntwo\\nthree\\n' >input"
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            if existing {
                let setup = shell.exec("printf old >xx00 && chmod 640 xx00").unwrap();
                assert_eq!(setup.exit_code, 0, "{setup:?}");
            }

            let result = shell.exec(command).unwrap();
            let case = format!("umask {mask}; {command}; existing={existing}");
            assert_eq!(result.exit_code, status, "{case}: {result:?}");
            assert_eq!(result.stdout, "4\n10\n", "{case}");
            assert!(!result.used_typescript_bridge, "{case}");
            if status == 0 {
                assert!(result.stderr.is_empty(), "{case}: {result:?}");
            } else {
                assert!(
                    result.stderr.contains("match not found"),
                    "{case}: {result:?}"
                );
            }

            for (path, bytes, expected_mode) in [
                (b"/input".as_slice(), b"one\ntwo\nthree\n".as_slice(), mode),
                (
                    b"/xx00".as_slice(),
                    b"one\n".as_slice(),
                    if existing { 0o640 } else { mode },
                ),
                (b"/xx01".as_slice(), b"two\nthree\n".as_slice(), mode),
            ] {
                let stat = stat_fuse_path(fs.as_ref(), path, &Default::default());
                if path != b"/input" && !retained {
                    assert!(stat.unwrap_err().starts_with("ENOENT:"), "{case}");
                    continue;
                }
                let stat = stat.unwrap();
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                        .unwrap(),
                    bytes,
                    "{case}: {path:?}"
                );
                assert_eq!(
                    stat.metadata.mode & 0o777,
                    expected_mode,
                    "{case}: {path:?}"
                );
            }
            assert!(
                stat_fuse_path(fs.as_ref(), b"/xx02", &Default::default()).is_err(),
                "{case}"
            );
            run_fuse_future(fs.destroy()).unwrap();
        }
    }
}
