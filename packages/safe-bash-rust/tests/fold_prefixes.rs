use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn fold_prefixes_preserve_files_across_fuse_profiles() {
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
        let setup = shell.exec("printf 'abc def ghi\\n' >input").unwrap();
        assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
        let before = stat_fuse_path(fs.as_ref(), b"/work/input", &Default::default()).unwrap();
        // Recorded GNU output for the four abbreviations and their full/short controls.
        for options in [
            "--byt -w4",
            "--space -w4",
            "--wi=4",
            "--wid 4",
            "--bytes -w4",
            "--spaces -w4",
            "--width=4",
            "--width 4",
            "-b -w4",
            "-s -w4",
            "-w4",
        ] {
            let result = shell
                .exec(&format!("fold {options} input >report"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", ""),
                "{profile}/{options}"
            );
            assert!(!result.used_typescript_bridge);
            for (path, expected) in [
                (b"/work/input".as_slice(), b"abc def ghi\n".as_slice()),
                (b"/work/report".as_slice(), b"abc \ndef \nghi\n".as_slice()),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default()))
                        .unwrap(),
                    expected,
                    "{profile}/{options}"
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
        drop(shell);
        run_fuse_future(fs.destroy()).unwrap();
    }
}

#[test]
fn fold_accepts_every_data_option_prefix() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            mode: BackendMode::NativeOnly,
        },
    );
    for (name, input, expected) in [
        ("bytes", "ééé", "é\né\né"),
        ("spaces", " abc", " \nab\nc"),
        ("characters", "界界界", "界界\n界"),
    ] {
        for length in 1..=name.len() {
            let prefix = &name[..length];
            let result = shell
                .exec(&format!("printf '{input}' | fold --{prefix} -w2"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{prefix}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    for prefix in ["w", "wi", "wid", "widt", "width"] {
        for (argument, expected) in [("=2", "ab\ncd\ne"), (" 3", "abc\nde")] {
            let result = shell
                .exec(&format!("printf abcde | fold --{prefix}{argument}"))
                .unwrap();
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, expected, ""),
                "{prefix}{argument}"
            );
            assert!(!result.used_typescript_bridge);
        }
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn fold_information_prefixes_use_canonical_output() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            env: [("LC_ALL".into(), "C.UTF-8".into())].into(),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for name in ["help", "version"] {
        let canonical = shell.exec(&format!("fold --{name}")).unwrap();
        assert_eq!((canonical.exit_code, canonical.stderr.as_str()), (0, ""));
        assert!(!canonical.used_typescript_bridge);
        if name == "help" {
            assert!(canonical.stdout.starts_with("Usage: fold "));
        } else {
            assert_eq!(
                canonical.stdout,
                "fold (safe-bash virtual implementation)\n"
            );
        }
        for length in 1..=name.len() {
            let prefix = &name[..length];
            for options in [
                format!("--{prefix}"),
                format!("-w3 --{prefix}"),
                format!("--{prefix} -w3"),
                format!("--char -w3 --{prefix}"),
            ] {
                let result = shell
                    .exec(&format!("printf 'abc\\n' | fold {options}"))
                    .unwrap();
                // The recorded GNU cases succeed; prose remains this implementation's own.
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, canonical.stdout.as_str(), ""),
                    "{options}"
                );
                assert!(!result.used_typescript_bridge);
            }
        }
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn fold_information_prefixes_after_option_terminator_are_files() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell
        .exec("printf 'abcde\\n' >./--he; printf 'vwxyz\\n' >./--vers")
        .unwrap();
    assert_eq!((setup.exit_code, setup.stderr.as_str()), (0, ""));
    let result = shell.exec("fold -w3 -- --he --vers").unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "abc\nde\nvwx\nyz\n", "")
    );
    assert!(!result.used_typescript_bridge);
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn fold_rejects_unknown_empty_and_invalid_prefix_arguments() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for option in [
        "--unknown",
        "--widths=2",
        "--spacesx",
        "--bytesx",
        "--charactersx",
        "--=2",
        "--byt=1",
        "--space=1",
        "--char=1",
        "--he=1",
        "--vers=1",
        "--helpx",
        "--versionx",
        "--wi",
        "--wi=",
        "--wi=0",
    ] {
        let result = shell
            .exec(&format!("printf abcde | fold {option}"))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stdout.as_str()),
            (1, ""),
            "{option}"
        );
        assert!(!result.stderr.is_empty(), "{option}");
        assert!(!result.used_typescript_bridge);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
