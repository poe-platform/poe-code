use safe_bash_rust::vfs::fuse_runtime::{read_fuse_directory, stat_fuse_path};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn ln_rejects_repeated_target_directories_without_creating_links() {
    for symbolic in ["", "-s"] {
        for options in [
            "-t d -t e",
            "-t d -t d",
            "-td -te",
            "--target-directory d --target-directory e",
            "--target-directory=d --target-directory=d",
            "-td --target-directory=e",
            "-vt d -vte",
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
            let setup = shell.exec("printf source >a; mkdir d e").unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            let command = format!("ln {symbolic} {options} a");
            let result = shell.exec(&command).unwrap();
            // Recorded GNU coreutils 9.7 rejection; no host reference command.
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (1, "", "ln: multiple target directories specified\n"),
                "{command}"
            );
            assert!(!result.used_typescript_bridge);
            for directory in [b"/d", b"/e"] {
                assert!(
                    read_fuse_directory(fs.as_ref(), directory, &Default::default())
                        .unwrap()
                        .is_empty()
                );
            }
        }
    }
}

#[test]
fn ln_preserves_single_target_directory_and_no_target_directory_conflicts() {
    for symbolic in ["", "-s"] {
        for options in [
            "-t d",
            "-td",
            "--target-directory d",
            "--target-directory=d",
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
            let setup = shell.exec("printf source >a; mkdir d").unwrap();
            assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
            for command in [
                format!("ln -T {symbolic} {options} a"),
                format!("ln {symbolic} {options} a -T"),
            ] {
                let result = shell.exec(&command).unwrap();
                assert_eq!(
                    (result.exit_code, result.stderr.as_str()),
                    (
                        2,
                        "ln: cannot combine --target-directory and --no-target-directory\n"
                    ),
                    "{command}"
                );
                assert!(!result.used_typescript_bridge);
                assert!(
                    read_fuse_directory(fs.as_ref(), b"/d", &Default::default())
                        .unwrap()
                        .is_empty()
                );
            }
            let result = shell.exec(&format!("ln {symbolic} {options} a")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            if symbolic.is_empty() {
                assert_eq!(
                    stat_fuse_path(fs.as_ref(), b"/d/a", &Default::default())
                        .unwrap()
                        .metadata
                        .identity,
                    stat_fuse_path(fs.as_ref(), b"/a", &Default::default())
                        .unwrap()
                        .metadata
                        .identity
                );
            } else {
                let link = shell.exec("readlink d/a").unwrap();
                assert_eq!(
                    (link.exit_code, link.stdout.as_str(), link.stderr.as_str()),
                    (0, "a\n", "")
                );
            }
        }
    }
}
