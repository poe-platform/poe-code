use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, ExecOptions, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn rm_interactive_preserves_c_locale_reply_boundaries() {
    // Recorded GNU coreutils 9.7 decisions; no external reference process.
    for (answer, removed) in [
        (" y\n", false),
        ("\ty\n", false),
        ("\ry\n", false),
        ("\u{feff}y\n", false),
        ("y\n", true),
        ("Y\n", true),
        ("yes\n", true),
        ("n\n", false),
        ("\n", false),
        ("", false),
    ] {
        let memory = MemoryVfs::new();
        let fs = memory.fuse();
        run_fuse_future(write_fuse_file(&fs, b"/a", b"NEW", &Default::default())).unwrap();
        let mut shell = Shell::new(
            Arc::new(memory.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec_with_options(
                "rm -i a",
                ExecOptions {
                    stdin: Some(answer.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{answer:?}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "rm: remove regular file 'a'? ");
        if removed {
            assert!(
                stat_fuse_path(&fs, b"/a", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
        } else {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs, b"/a", &Default::default())).unwrap(),
                b"NEW",
                "{answer:?}"
            );
        }
    }
}

#[test]
fn rm_recursive_once_and_ordered_policies_preserve_prefixed_replies() {
    for (args, answer, removed, stderr) in [
        (
            "-ri dir",
            " y\n",
            false,
            "rm: descend into directory 'dir'? ",
        ),
        (
            "-ri dir",
            "y\n\u{feff}y\n",
            false,
            "rm: descend into directory 'dir'? rm: remove regular file 'dir/a'? ",
        ),
        (
            "-rI dir",
            "\ty\n",
            false,
            "rm: remove 1 argument recursively? ",
        ),
        (
            "-fi dir/a",
            " y\n",
            false,
            "rm: remove regular file 'dir/a'? ",
        ),
        (
            "-f -i dir/a",
            " y\n",
            false,
            "rm: remove regular file 'dir/a'? ",
        ),
        ("-if dir/a", " y\n", true, ""),
        ("-i -f dir/a", " y\n", true, ""),
    ] {
        let memory = MemoryVfs::new();
        let fs = memory.fuse();
        run_fuse_future(mkdir_fuse_path(&fs, b"/dir", &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(&fs, b"/dir/a", b"NEW", &Default::default())).unwrap();
        let mut shell = Shell::new(
            Arc::new(memory.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                env: [("LC_ALL".into(), "C".into())].into(),
                mode: BackendMode::NativeOnly,
            },
        );
        let result = shell
            .exec_with_options(
                &format!("rm {args}"),
                ExecOptions {
                    stdin: Some(answer.into()),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{args}: {}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, stderr);
        if removed {
            assert!(
                stat_fuse_path(&fs, b"/dir/a", &Default::default())
                    .unwrap_err()
                    .starts_with("ENOENT:")
            );
        } else {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs, b"/dir/a", &Default::default())).unwrap(),
                b"NEW",
                "{args}"
            );
        }
    }
}
