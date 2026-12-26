use safe_bash_rust::vfs::fuse_runtime::stat_fuse_path;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn chmod_recursive_traversal_and_last_option_precedence() {
    // Recorded GNU 9.7 expectations: searchable directories, referent modes only.
    for (flags, top, nested) in [
        ("-R", true, false),
        ("-RH", true, false),
        ("-RL", true, true),
        ("-RP", false, false),
        ("-RLH", true, false),
        ("-RHL", true, true),
        ("-RHLP", false, false),
        ("-RPLHL", true, true),
        ("-R -L -H", true, false),
        ("-R -P -L", true, true),
    ] {
        for operand in ["src", "link"] {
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
                .exec(
                    "mkdir src outside-dir; touch src/a outside outside-dir/b; \
                 chmod 755 src outside-dir; chmod 644 src/a outside outside-dir/b; \
                 ln -s ../outside src/file-link; ln -s ../outside-dir src/dir-link; \
                 ln -s src link",
                )
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let command = format!("chmod {flags} 700 {operand}");
            let result = shell.exec(&command).unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {result:?}");
            assert_eq!(result.stderr, "", "{command}");
            assert!(!result.used_typescript_bridge, "{command}");
            for (path, changed, original) in [
                ("/src", operand == "src" || top, 0o755),
                ("/src/a", operand == "src" || top, 0o644),
                ("/outside", nested, 0o644),
                ("/outside-dir", nested, 0o755),
                ("/outside-dir/b", nested, 0o644),
            ] {
                let stat =
                    stat_fuse_path(fs.as_ref(), path.as_bytes(), &Default::default()).unwrap();
                assert_eq!(
                    stat.metadata.mode & 0o7777,
                    if changed { 0o700 } else { original },
                    "{command}: {path}"
                );
            }
        }
    }
}

#[test]
fn chmod_nonrecursive_traversal_flags_follow_operand_links() {
    for flag in ["-H", "-L", "-P"] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("mkdir src; touch src/a; chmod 755 src; chmod 644 src/a; ln -s src link")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec(&format!("chmod {flag} 700 link")).unwrap();
        assert_eq!(result.exit_code, 0, "{flag}: {result:?}");
        assert!(!result.used_typescript_bridge);
        for (path, mode) in [(b"/src".as_slice(), 0o700), (b"/src/a", 0o644)] {
            assert_eq!(
                stat_fuse_path(fs.as_ref(), path, &Default::default())
                    .unwrap()
                    .metadata
                    .mode
                    & 0o7777,
                mode,
                "{flag}"
            );
        }
    }
}

#[test]
fn chmod_logical_traversal_detects_cycles_and_protects_root() {
    for (target, diagnostic) in [(".", "ELOOP"), ("/", "virtual root")] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(shell.exec(&format!("mkdir src; touch src/a later; chmod 755 src; chmod 644 src/a later; ln -s {target} src/loop")).unwrap().exit_code, 0);
        let root_mode = stat_fuse_path(fs.as_ref(), b"/", &Default::default())
            .unwrap()
            .metadata
            .mode;
        let result = shell.exec("chmod -RL 700 src later").unwrap();
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains(diagnostic), "{result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            stat_fuse_path(fs.as_ref(), b"/", &Default::default())
                .unwrap()
                .metadata
                .mode,
            root_mode
        );
        for path in [b"/src".as_slice(), b"/src/a", b"/later"] {
            assert_eq!(
                stat_fuse_path(fs.as_ref(), path, &Default::default())
                    .unwrap()
                    .metadata
                    .mode
                    & 0o7777,
                0o700
            );
        }
    }
}

#[test]
fn chmod_logical_traversal_allows_separate_aliases_and_releases_ancestors() {
    let fs = Arc::new(MemoryVfs::new().fuse());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir src outside; touch outside/a; chmod 755 src outside; chmod 644 outside/a; ln -s ../outside src/one; ln -s /outside src/two").unwrap().exit_code, 0);
    let result = shell.exec("chmod -RLv 700 src outside").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert!(!result.used_typescript_bridge);
    for path in ["src/one/a", "src/two/a", "outside/a"] {
        assert!(
            result.stdout.contains(&format!("mode of '{path}'")),
            "{result:?}"
        );
    }
    assert_eq!(
        stat_fuse_path(fs.as_ref(), b"/outside/a", &Default::default())
            .unwrap()
            .metadata
            .mode
            & 0o7777,
        0o700
    );
}

#[test]
fn chmod_dangling_links_are_only_errors_when_followed() {
    for (flags, status) in [("-RH", 0), ("-RP", 0), ("-RL", 1)] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(
            fs.clone(),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        assert_eq!(
            shell
                .exec("mkdir src; touch later; chmod 644 later; ln -s ../missing src/link")
                .unwrap()
                .exit_code,
            0
        );
        let result = shell.exec(&format!("chmod {flags} 700 src later")).unwrap();
        assert_eq!(result.exit_code, status, "{flags}: {result:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(
            stat_fuse_path(fs.as_ref(), b"/later", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o7777,
            0o700
        );
    }
}

#[test]
fn chmod_verbose_reports_skipped_links_and_inaccessible_operands() {
    let mut failures = Vec::new();
    for (command, status, stdout, stderr) in [
        (
            "chmod -Rv 100 tree", 0,
            "mode of 'tree/file' changed from 0666 (rw-rw-rw-) to 0100 (--x------)\nneither symbolic link 'tree/link' nor referent has been changed\nmode of 'tree' changed from 0777 (rwxrwxrwx) to 0100 (--x------)\n", "",
        ),
        (
            "chmod -Rc 100 tree", 0,
            "mode of 'tree/file' changed from 0666 (rw-rw-rw-) to 0100 (--x------)\nmode of 'tree' changed from 0777 (rwxrwxrwx) to 0100 (--x------)\n", "",
        ),
        ("chmod -v 700 dangling", 1, "'dangling' could not be accessed\n", "chmod: ENOENT: no such file or directory, stat '/dangling'\n"),
        ("chmod -fv 700 dangling", 1, "'dangling' could not be accessed\n", ""),
        ("chmod -c 700 dangling", 1, "", "chmod: ENOENT: no such file or directory, stat '/dangling'\n"),
    ] {
        let fs = Arc::new(MemoryVfs::new().fuse());
        let mut shell = Shell::new(fs.clone(), ShellOptions {
            cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
        });
        let setup = shell.exec("mkdir tree; touch tree/file outside; chmod 777 tree; chmod 666 tree/file; chmod 640 outside; ln -s /outside tree/link; ln -s /absent dangling").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec(command).unwrap();
        assert!(!result.used_typescript_bridge);
        if (result.exit_code, result.stdout.as_str(), result.stderr.as_str()) != (status, stdout, stderr) {
            failures.push(format!("{command}: {result:?}"));
        }
        assert_eq!(stat_fuse_path(fs.as_ref(), b"/outside", &Default::default()).unwrap().metadata.mode & 0o7777, 0o640);
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}
