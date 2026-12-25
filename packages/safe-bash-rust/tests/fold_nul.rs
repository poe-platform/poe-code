use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn fold_nul_width_preserves_files_across_fuse_profiles() {
    for profile in ["memory", "mount", "overlay"] {
        let fs: Arc<dyn FuseFileSystem> = match profile {
            "mount" => Arc::new(
                MountFuse::new(vec![
                    FuseMount {
                        path: "/".into(),
                        core: Arc::new(MemoryVfs::with_null_device().fuse()),
                        read_only: false,
                    },
                    FuseMount {
                        path: "/work".into(),
                        core: Arc::new(MemoryVfs::new().fuse()),
                        read_only: false,
                    },
                ])
                .unwrap(),
            ),
            "overlay" => Arc::new(
                OverlayFuse::new(
                    Arc::new(MemoryVfs::with_null_device().fuse()),
                    Arc::new(MemoryVfs::new().fuse()),
                )
                .unwrap(),
            ),
            _ => Arc::new(MemoryVfs::with_null_device().fuse()),
        };
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/work".into()),
                env: [("LC_ALL".into(), "C".into()), ("TZ".into(), "UTC".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        // The current GNU 9.10/shared profile gives C-locale NUL zero columns.
        // GNU 9.7 counted it as one; byte and character modes still count it.
        for (input, width, spaces, columns, bytes) in [
            ("A\0BC\n", "2", false, "A\0B\nC\n", "A\0\nBC\n"),
            ("\0\0\0\0", "2", false, "\0\0\0\0", "\0\0\n\0\0"),
            ("ab\0cd", "4", false, "ab\0cd", "ab\0c\nd"),
            (
                "\0\0\0\0abcdefgh\n",
                "5",
                false,
                "\0\0\0\0abcde\nfgh\n",
                "\0\0\0\0a\nbcdef\ngh\n",
            ),
            ("abcde\0f\n", "5", false, "abcde\0\nf\n", "abcde\n\0f\n"),
            (
                "ab \0cdefgh\n",
                "5",
                true,
                "ab \n\0cdefg\nh\n",
                "ab \n\0cdef\ngh\n",
            ),
        ] {
            for (locale, mode, expected) in [
                ("C.UTF-8", "", columns),
                ("C.UTF-8", "-b", bytes),
                ("C.UTF-8", "-c", bytes),
                ("C", "", columns),
                ("C", "-b", bytes),
                ("C", "-c", bytes),
            ] {
                let options = format!("{} -w {width}", if spaces { "-s" } else { "" });
                let escaped = input.replace('\0', "\\000").replace('\n', "\\n");
                let setup = shell.exec(&format!("printf '{escaped}' >input")).unwrap();
                assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
                let before =
                    stat_fuse_path(fs.as_ref(), b"/work/input", &Default::default()).unwrap();
                let result = shell
                    .exec(&format!(
                        "LC_ALL={locale} fold {mode} {options} input >report"
                    ))
                    .unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, "", "")
                );
                assert!(!result.used_typescript_bridge);
                for (path, contents) in [
                    (b"/work/input".as_slice(), input),
                    (b"/work/report".as_slice(), expected),
                ] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                            .unwrap(),
                        contents.as_bytes(),
                        "{profile} {locale} {mode} {options} {input:?}"
                    );
                    let after = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
                    assert_eq!(
                        (
                            after.metadata.kind,
                            after.metadata.mode,
                            after.metadata.nlink
                        ),
                        (
                            before.metadata.kind,
                            before.metadata.mode,
                            before.metadata.nlink
                        )
                    );
                    if path == b"/work/input" {
                        assert_eq!(after.metadata.identity, before.metadata.identity);
                        assert_eq!(
                            (after.mtime_ns, after.ctime_ns),
                            (before.mtime_ns, before.ctime_ns)
                        );
                    }
                }
                let cleanup = shell.exec("rm input report; find . -type f").unwrap();
                assert_eq!(
                    (
                        cleanup.exit_code,
                        cleanup.stdout.as_str(),
                        cleanup.stderr.as_str()
                    ),
                    (0, "", "")
                );
            }
        }
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}
