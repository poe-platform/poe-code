use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::{
    BackendMode, ExecOptions, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellLimits,
    ShellOptions,
};
use std::sync::Arc;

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
fn final_symlink_matches_recorded_gnu_49_in_place_results() {
    // Recorded GNU sed 4.9 results: edit the named link, keep its referent,
    // and preserve the original symbolic link in the optional backup.
    for profile in ["memory", "mount", "overlay"] {
        for (option, stdin, backup) in [
            ("-i", "", false),
            ("-i.bak", "stdin\n", true),
            ("-i.bak", "", true),
        ] {
            let mut shell = shell(profile);
            let directories = if stdin.is_empty() {
                "mkdir backups; chmod 755 backups"
            } else {
                "true"
            };
            let setup = shell
                .exec(&format!(
                    "printf 'old\\n' >a; chmod 644 a; ln -s a link; {directories}"
                ))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell
                .exec_with_options(
                    &format!("sed {option} 's/old/new/' link"),
                    ExecOptions {
                        stdin: Some(stdin.into()),
                        env: [("LC_ALL".into(), "C".into())].into(),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(result.exit_code, 0, "{profile} {option}: {result:?}");
            assert_eq!(result.stdout, "");
            assert_eq!(result.stderr, "");
            assert!(!result.used_typescript_bridge);
            let files = shell.exec("cat a link; stat -c %a a link; test -f link && test ! -L link && test ! -e a.bak && test ! -e backups/a && test ! -e bak_a").unwrap();
            assert_eq!(files.exit_code, 0, "{files:?}");
            assert_eq!(files.stdout, "old\nnew\n644\n644\n");
            if stdin.is_empty() {
                let directory = shell.exec("stat -c '%F %a' backups").unwrap();
                assert_eq!(directory.exit_code, 0, "{directory:?}");
                assert_eq!(directory.stdout, "directory 755\n");
            }
            if backup {
                let saved = shell
                    .exec("cat link.bak; readlink link.bak; stat -c %a link.bak; test -L link.bak")
                    .unwrap();
                assert_eq!(saved.exit_code, 0, "{saved:?}");
                assert_eq!(saved.stdout, "old\na\n777\n");
                assert_eq!(
                    shell
                        .exec("printf 'later\\n' >a; cat link link.bak")
                        .unwrap()
                        .stdout,
                    "new\nlater\n"
                );
            } else {
                assert_eq!(shell.exec("test ! -e link.bak").unwrap().exit_code, 0);
            }
        }
    }
}

#[test]
fn symlink_chain_keeps_referent_mode_and_replaces_existing_backup() {
    for profile in ["memory", "mount", "overlay"] {
        let mut shell = shell(profile);
        let setup = shell.exec("mkdir data; printf 'old\\n' >data/a; chmod 640 data/a; ln -s data/a first; ln -s first link; printf 'saved\\n' >link.bak").unwrap();
        assert_eq!(setup.exit_code, 0, "{setup:?}");
        let result = shell.exec("exec 3<link; exec 4<link.bak; sed -i.bak 's/old/new/' link; status=$?; cat <&3; cat <&4; exec 3<&-; exec 4<&-; exit $status").unwrap();
        assert_eq!(result.exit_code, 0, "{profile}: {result:?}");
        assert_eq!(result.stdout, "old\nsaved\n");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let files = shell.exec("cat data/a first link link.bak; stat -c %a data/a link; readlink first link.bak; test ! -L link").unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(
            files.stdout,
            "old\nold\nnew\nold\n640\n640\ndata/a\nfirst\n"
        );
    }
}

#[test]
fn lower_overlay_links_and_backups_keep_the_lower_layer_unchanged() {
    for option in ["-i", "-i.bak"] {
        let lower = Arc::new(MemoryVfs::new().fuse());
        let mut original = Shell::new(lower.clone(), ShellOptions::default());
        assert_eq!(
            original
                .exec("printf 'old\\n' >a; chmod 640 a; ln -s a link")
                .unwrap()
                .exit_code,
            0
        );
        let mut shell = Shell::new(
            Arc::new(OverlayFuse::new(lower, Arc::new(MemoryVfs::new().fuse())).unwrap()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let result = shell
            .exec(&format!("sed {option} 's/old/new/' link"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{option}: {result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let files = shell
            .exec("cat a link; stat -c %a link; test ! -L link")
            .unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, "old\nnew\n640\n");
        if option == "-i.bak" {
            let backup = shell.exec("readlink link.bak; cat link.bak").unwrap();
            assert_eq!(backup.exit_code, 0, "{backup:?}");
            assert_eq!(backup.stdout, "a\nold\n");
        }
        let files = original
            .exec("readlink link; cat a link; test ! -e link.bak")
            .unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, "a\nold\nold\n");
    }
}

#[test]
fn failed_lower_overlay_publication_rolls_back_the_copied_link() {
    let lower = Arc::new(MemoryVfs::new().fuse());
    let mut original = Shell::new(lower.clone(), ShellOptions::default());
    assert_eq!(
        original
            .exec("printf 'old\\n' >a; ln -s a link")
            .unwrap()
            .exit_code,
        0
    );
    let upper = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
        max_file_bytes: 4,
        ..Default::default()
    })
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(OverlayFuse::new(lower, Arc::new(upper.fuse())).unwrap()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let before = shell
        .exec("readlink link; cat a link; ls -1A")
        .unwrap()
        .stdout;
    let result = shell.exec("sed -i.bak 's/old/longer/' link").unwrap();
    assert_eq!(result.exit_code, 4, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    let files = shell.exec("readlink link; cat a link; ls -1A").unwrap();
    assert_eq!(files.exit_code, 0, "{files:?}");
    assert_eq!(files.stdout, before);
}

#[test]
fn rejected_symlink_edits_preserve_input_and_backup() {
    for profile in ["memory", "mount", "overlay"] {
        for (setup, operand, program) in [
            ("ln -s missing link", "link", "s/old/new/"),
            ("ln -s backups link", "link", "s/old/new/"),
            ("ln -s link link", "link", "s/old/new/"),
            ("ln -s a link; ln -s . parent", "parent/link", "s/old/new/"),
            ("ln -s a link", "link", "s/[/new/"),
            (
                "ln -s a link; rm link.bak; ln a link.bak",
                "link",
                "s/old/new/",
            ),
        ] {
            let mut shell = shell(profile);
            assert_eq!(
                shell
                    .exec(&format!(
                        "printf 'old\\n' >a; printf 'saved\\n' >link.bak; mkdir backups; {setup}"
                    ))
                    .unwrap()
                    .exit_code,
                0
            );
            let before = shell
                .exec("readlink link; cat a link.bak; ls -1A")
                .unwrap()
                .stdout;
            let result = shell
                .exec(&format!("sed -i.bak '{program}' {operand}"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{profile} {setup}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                shell
                    .exec("readlink link; cat a link.bak; ls -1A")
                    .unwrap()
                    .stdout,
                before
            );
        }
    }
}

#[test]
fn symlink_edit_budget_failure_does_not_publish() {
    for profile in ["memory", "mount", "overlay"] {
        let mut shell = shell(profile);
        assert_eq!(
            shell
                .exec("printf 'old\\n' >a; ln -s a link; printf 'saved\\n' >link.bak")
                .unwrap()
                .exit_code,
            0
        );
        let before = shell
            .exec("readlink link; cat a link.bak; ls -1A")
            .unwrap()
            .stdout;
        shell.set_limits(ShellLimits {
            max_output_bytes: 3,
            ..Default::default()
        });
        let error = shell.exec("sed -i.bak 's/old/new/' link").unwrap_err();
        assert!(error.contains("maxOutputBytes"), "{error}");
        shell.set_limits(ShellLimits::default());
        let files = shell.exec("readlink link; cat a link.bak; ls -1A").unwrap();
        assert_eq!(files.exit_code, 0, "{files:?}");
        assert_eq!(files.stdout, before);
    }
}

#[test]
fn symlink_publication_failure_preserves_both_entries() {
    let fs = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
        max_file_bytes: 4,
        ..Default::default()
    })
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("printf 'old\\n' >a; ln -s a link; printf 'bak\\n' >link.bak")
            .unwrap()
            .exit_code,
        0
    );
    let before = shell
        .exec("readlink link; cat a link.bak; ls -1A")
        .unwrap()
        .stdout;
    let result = shell.exec("sed -i.bak 's/old/longer/' link").unwrap();
    assert_eq!(result.exit_code, 4, "{result:?}");
    assert_eq!(result.stdout, "");
    assert!(!result.used_typescript_bridge);
    let files = shell.exec("readlink link; cat a link.bak; ls -1A").unwrap();
    assert_eq!(files.exit_code, 0, "{files:?}");
    assert_eq!(files.stdout, before);
}
