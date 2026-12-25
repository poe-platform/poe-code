use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::{
    BackendMode, ExecOptions, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellLimits,
    ShellOptions,
};
use std::sync::Arc;

#[path = "support/fresh_fuse.rs"]
mod fresh_fuse;

fn shell(profile: &str) -> Shell {
    let memory = Arc::new(MemoryVfs::new().fuse());
    let fs: Arc<dyn FuseFileSystem> = match profile {
        "memory" => memory,
        "mount" => Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: memory,
                read_only: false,
            }])
            .unwrap(),
        ),
        "overlay" => Arc::new(OverlayFuse::new(memory, Arc::new(MemoryVfs::new().fuse())).unwrap()),
        _ => unreachable!(),
    };
    Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    )
}

#[test]
fn follow_symlinks_matches_recorded_gnu_49() {
    // Recorded GNU 4.9 inplace/follow and inplace/follow-link cases.
    // All files and links live in memory; no reference process runs here.
    for (input, directories) in [
        ("stdin\n", "true"),
        ("", "mkdir backups; chmod 755 backups"),
    ] {
        let mut shell = shell("memory");
        let setup = shell
            .exec(&format!(
                "printf 'old\\n' >a; chmod 644 a; ln -s a link; {directories}"
            ))
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell
            .exec_with_options(
                "sed --follow-symlinks -i.bak 's/old/new/' link",
                ExecOptions {
                    stdin: Some(input.into()),
                    env: [("LC_ALL".into(), "C".into())].into(),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let files = shell.exec("cat a a.bak link; stat -c '%F %a' a a.bak link; readlink link; test ! -e link.bak && test ! -e backups/a && test ! -e bak_a").unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(
            files.stdout,
            "new\nold\nnew\nregular file 644\nregular file 644\nsymbolic link 777\na\n"
        );
        if input.is_empty() {
            assert_eq!(
                shell.exec("stat -c '%F %a' backups").unwrap().stdout,
                "directory 755\n"
            );
        }
    }
}

#[test]
fn followed_chains_keep_links_modes_and_old_readers() {
    for profile in ["memory", "mount", "overlay"] {
        for (suffix, backup) in [
            ("", ""),
            (".bak", "a.bak"),
            ("*.bak", "a.bak"),
            ("bak_*", "bak_a"),
        ] {
            let mut shell = shell(profile);
            let setup = shell.exec("mkdir work; cd work; printf 'old\\n' >a; chmod 640 a; ln a alias; ln -s a first; ln -s first link").unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell.exec(&format!("exec 3<a; sed --follow-symlinks '-i{suffix}' 's/old/new/' link; status=$?; cat <&3; exec 3<&-; exit $status")).unwrap();
            assert_eq!(result.exit_code, 0, "{profile} {suffix}: {result:?}");
            assert_eq!(result.stdout, "old\n");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let files = shell.exec("cat a link alias; stat -c %a a; readlink first link; test ! -e link.bak && test ! -e first.bak").unwrap();
            assert_eq!(files.exit_code, 0, "{files:?}");
            assert_eq!(files.stdout, "new\nnew\nold\n640\na\nfirst\n");
            if !backup.is_empty() {
                let result = shell
                    .exec(&format!("cat '{backup}'; stat -c %a '{backup}'"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert_eq!(result.stdout, "old\n640\n");
            }
        }
    }
}

#[test]
fn follow_symlinks_keeps_publication_guards() {
    for profile in ["memory", "mount", "overlay"] {
        for setup in [
            "ln -s a a.bak",
            "ln a a.bak",
            "mkdir a.bak",
            "rm a",
            "rm link; ln -s link link",
        ] {
            let mut shell = shell(profile);
            assert_eq!(
                shell
                    .exec(&format!("printf 'old\\n' >a; ln -s a link; {setup}"))
                    .unwrap()
                    .exit_code,
                0
            );
            let before = shell.exec("ls -l; cat a").unwrap().stdout;
            let result = shell
                .exec("sed --follow-symlinks -i.bak 's/old/new/' link")
                .unwrap();
            assert_ne!(result.exit_code, 0, "{profile} {setup}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("ls -l; cat a").unwrap().stdout, before);
        }
        let mut shell = shell(profile);
        assert_eq!(
            shell
                .exec("printf 'old\\n' >a; ln -s a link")
                .unwrap()
                .exit_code,
            0
        );
        shell.set_limits(ShellLimits {
            max_output_bytes: 3,
            ..Default::default()
        });
        let error = shell
            .exec("sed --follow-symlinks -i.bak 's/old/new/' link")
            .unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{error}");
        shell.set_limits(ShellLimits::default());
        let files = shell
            .exec("cat a; readlink link; test ! -e a.bak && test ! -e link.bak")
            .unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, "old\na\n");
    }
}

#[test]
fn follow_symlinks_is_accepted_without_in_place() {
    let mut shell = shell("memory");
    assert_eq!(
        shell
            .exec("printf 'old\\n' >a; ln -s a link")
            .unwrap()
            .exit_code,
        0
    );
    let result = shell
        .exec("sed --follow-symlinks 's/old/new/' link")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "new\n");
    assert!(!result.used_typescript_bridge);
    let files = shell
        .exec("cat a; readlink link; test ! -e a.bak && test ! -e link.bak")
        .unwrap();
    assert_eq!(files.exit_code, 0, "{files:?}");
    assert_eq!(files.stdout, "old\na\n");
}

#[test]
fn followed_links_stay_inside_their_virtual_mount() {
    let fs = MountFuse::new(vec![
        FuseMount {
            path: "/".into(),
            core: Arc::new(MemoryVfs::new().fuse()),
            read_only: false,
        },
        FuseMount {
            path: "/mnt".into(),
            core: Arc::new(MemoryVfs::new().fuse()),
            read_only: false,
        },
    ])
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let setup = shell.exec("printf 'outside\\n' >a; printf 'old\\n' >/mnt/a; ln -s /a /mnt/absolute; ln -s ../a /mnt/escape").unwrap();
    assert_eq!(setup.exit_code, 0, "{setup:?}");
    let result = shell
        .exec("sed --follow-symlinks -i.bak 's/old/new/' /mnt/escape")
        .unwrap();
    assert_ne!(result.exit_code, 0, "{result:?}");
    assert!(result.stderr.contains("EACCES"), "{result:?}");
    let result = shell
        .exec("sed --follow-symlinks -i.bak 's/old/new/' /mnt/absolute")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    let files = shell.exec("cat a /mnt/a /mnt/a.bak; readlink /mnt/absolute /mnt/escape; test ! -e a.bak && test ! -e /mnt/absolute.bak && test ! -e /mnt/escape.bak").unwrap();
    assert_eq!(files.exit_code, 0, "{files:?}");
    assert_eq!(files.stdout, "outside\nnew\nold\n/a\n../a\n");
}

#[test]
fn followed_referent_publication_requires_the_observed_revision() {
    use safe_bash_rust::vfs::fuse_runtime::{
        read_fuse_file, run_fuse_future, symlink_fuse_path, write_fuse_file,
    };

    let inner = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(
        &inner,
        b"/a",
        b"old\n",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(symlink_fuse_path(
        &inner,
        b"a",
        b"/link",
        &Default::default(),
    ))
    .unwrap();
    let source = inner
        .lookup(inner.root(), b"a", &Default::default())
        .unwrap();
    let fs = Arc::new(fresh_fuse::FreshFs::new(inner, source.ino));
    *fs.mutate_on_publish.lock().unwrap() = Some(b"race".to_vec());
    let mut shell = Shell::new(
        fs.clone(),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("sed --follow-symlinks -i 's/old/new/' link")
        .unwrap();
    assert_eq!(result.exit_code, 4, "{result:?}");
    assert!(result.stderr.contains("EAGAIN"), "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.inner, b"/a", &Default::default())).unwrap(),
        b"race"
    );
    assert_eq!(shell.exec("readlink link").unwrap().stdout, "a\n");
    fs.inner.forget(source.ino, 1).unwrap();
}
