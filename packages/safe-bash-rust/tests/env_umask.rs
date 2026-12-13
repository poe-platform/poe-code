use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, stat_fuse_path};
use safe_bash_rust::{
    BackendMode, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
};
use std::sync::Arc;

fn filesystem(profile: &str) -> Arc<dyn FuseFileSystem> {
    let memory = Arc::new(MemoryVfs::new().fuse());
    match profile {
        "memory" => memory,
        "mount" => Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: memory,
                read_only: false,
            }])
            .unwrap(),
        ),
        "overlay" => Arc::new(OverlayFuse::new(Arc::new(MemoryVfs::new().fuse()), memory).unwrap()),
        _ => unreachable!(),
    }
}

fn assert_output(shell: &mut Shell, script: &str, expected: &str) {
    let result = shell.exec(script).unwrap();
    assert_eq!(result.exit_code, 0, "{script}: {result:?}");
    assert_eq!(result.stderr, "", "{script}");
    assert_eq!(result.stdout, expected, "{script}");
    assert!(!result.used_typescript_bridge, "{script}");
}

#[test]
fn env_clear_inherits_umask_for_shells_and_direct_commands() {
    // GNU env/sh controls: clearing exports preserves the process umask.
    for profile in ["memory", "mount", "overlay"] {
        for mask in [0o000, 0o002, 0o022, 0o027, 0o077] {
            for options in [
                "-i",
                "--ignore-environment",
                "-",
                "-S '-i'",
                "--split-string='--ignore-environment'",
                "",
                "-u KEEP",
            ] {
                let fs = filesystem(profile);
                let mut shell = Shell::new(
                    fs.clone(),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                assert_output(
                    &mut shell,
                    &format!("umask {mask:03o}; export KEEP=parent"),
                    "",
                );
                // Includes the minimal reproduction and direct utility dispatch.
                assert_output(
                    &mut shell,
                    &format!(
                        "env {options} sh -c 'umask; : >made'; stat -c '%a' made; \
                         env {options} touch touched; env {options} mkdir directory"
                    ),
                    &format!("{mask:04o}\n{:o}\n", 0o666 & !mask),
                );
                for (path, mode) in [
                    ("/made", 0o666 & !mask),
                    ("/touched", 0o666 & !mask),
                    ("/directory", 0o777 & !mask),
                ] {
                    let stat =
                        stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default()).unwrap();
                    assert_eq!(
                        stat.metadata.mode & 0o777,
                        mode,
                        "{profile}: umask {mask:03o}; env {options}; {path}"
                    );
                }
                assert_output(
                    &mut shell,
                    "umask; printf '%s\\n' \"$KEEP\"",
                    &format!("{mask:04o}\nparent\n"),
                );
                drop(shell);
                run_fuse_future(fs.destroy()).unwrap();
            }
        }
    }
}

#[test]
fn env_clear_keeps_exports_clean_and_existing_files_intact() {
    let fs = filesystem("memory");
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_output(
        &mut shell,
        "umask 027; export KEEP=parent; LOCAL=private; \
         printf retained >existing; chmod 640 existing; ln existing alias",
        "",
    );
    let before = stat_fuse_path(fs.as_ref(), b"/existing", &Default::default()).unwrap();
    for (script, expected) in [
        ("env -i", ""),
        ("env -i env", ""),
        ("env -i CHILD=value", "CHILD=value\n"),
        ("env -i CHILD=value env", "CHILD=value\n"),
        (
            "env -i sh -c 'printf \"%s:%s\\n\" \"$KEEP\" \"$LOCAL\"'",
            ":\n",
        ),
        ("env -i sh -c 'sh -c \"umask; : >nested\"'", "0027\n"),
        (
            "env -i sh -c 'umask 077; env -i sh -c \"umask; : >override\"'",
            "0077\n",
        ),
        (
            "exec 3<existing; env -i touch existing; env -i sh -c ': >>alias'; cat <&3; exec 3<&-",
            "retained",
        ),
        (
            "umask; printf '%s:%s\\n' \"$KEEP\" \"$LOCAL\"",
            "0027\nparent:private\n",
        ),
    ] {
        assert_output(&mut shell, script, expected);
    }
    for path in [b"/existing".as_slice(), b"/alias"] {
        let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
        assert_eq!(stat.metadata.mode & 0o777, 0o640);
        assert_eq!(stat.metadata.identity, before.metadata.identity);
        assert_eq!(stat.metadata.nlink, Some(2));
        assert_eq!(
            run_fuse_future(read_fuse_file(fs.as_ref(), path, &Default::default())).unwrap(),
            b"retained"
        );
    }
    for (path, mode) in [(b"/nested".as_slice(), 0o640), (b"/override", 0o600)] {
        let stat = stat_fuse_path(fs.as_ref(), path, &Default::default()).unwrap();
        assert_eq!(stat.metadata.mode & 0o777, mode);
    }
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}

#[test]
fn env_clear_uses_default_umask_without_an_override() {
    let fs = filesystem("memory");
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_output(
        &mut shell,
        "env -i sh -c 'umask; : >made'; stat -c '%a' made",
        "0022\n644\n",
    );
    drop(shell);
    run_fuse_future(fs.destroy()).unwrap();
}
