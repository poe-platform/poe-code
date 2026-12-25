use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::{
    BackendMode, ExecOptions, FuseMount, MemoryVfs, MountFuse, OverlayFuse, Shell, ShellOptions,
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
    let mut shell = Shell::new(
        fs,
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(shell.exec("mkdir /work; cd /work").unwrap().exit_code, 0);
    shell
}

#[test]
fn expanded_backups_preserve_bytes_modes_and_retained_readers() {
    for profile in ["memory", "mount", "overlay"] {
        for file in ["f1", "two words", "żółw 🦀"] {
            for (suffix, backup) in [
                ("bak_*", format!("bak_{file}")),
                ("*.orig", format!("{file}.orig")),
                ("*-copy-*", format!("{file}-copy-{file}")),
                (".bak", format!("{file}.bak")),
                ("backups/*", format!("backups/{file}")),
                ("./backups/*", format!("backups/{file}")),
                ("backups//./*", format!("backups/{file}")),
            ] {
                for option in ["-i", "--in-place="] {
                    for existing in [false, true] {
                        for (mask, mode) in [("022", "640"), ("077", "755")] {
                            let mut shell = shell(profile);
                            if suffix.contains('/') {
                                assert_eq!(shell.exec("mkdir backups").unwrap().exit_code, 0);
                            }
                            let setup = shell.exec(&format!(
                                "umask {mask}; printf 'a\\n' >'{file}'; chmod {mode} '{file}'; ln '{file}' alias"
                            )).unwrap();
                            assert_eq!(setup.exit_code, 0, "{setup:?}");
                            if existing {
                                let setup = shell
                                    .exec(&format!(
                                        "printf 'previous\\n' >'{backup}'; chmod 600 '{backup}'"
                                    ))
                                    .unwrap();
                                assert_eq!(setup.exit_code, 0, "{setup:?}");
                            }
                            let command = format!("sed '{option}{suffix}' 's/a/b/' '{file}'");
                            let (open_backup, read_backup, expected_readers) = if existing {
                                (
                                    format!("exec 4<'{backup}';"),
                                    "cat <&4; exec 4<&-;",
                                    "a\nprevious\n",
                                )
                            } else {
                                (String::new(), "", "a\n")
                            };
                            let result = shell.exec(&format!(
                                "exec 3<'{file}'; {open_backup} {command}; status=$?; cat <&3; exec 3<&-; {read_backup} exit $status"
                            )).unwrap();
                            assert_eq!(
                                (
                                    result.exit_code,
                                    result.stdout.as_str(),
                                    result.stderr.as_str()
                                ),
                                (0, expected_readers, ""),
                                "{profile} {command} existing={existing} mode={mode}"
                            );
                            assert!(!result.used_typescript_bridge);
                            let files = shell
                                .exec(&format!(
                                    "cat '{file}' '{backup}' alias; stat -c %a '{file}' '{backup}'"
                                ))
                                .unwrap();
                            assert_eq!(files.exit_code, 0, "{profile} {command}: {files:?}");
                            assert_eq!(files.stderr, "");
                            assert_eq!(files.stdout, format!("b\na\na\n{mode}\n{mode}\n"));
                            let independent = shell
                                .exec(&format!("printf 'x\\n' >alias; cat '{file}' '{backup}'"))
                                .unwrap();
                            assert_eq!(independent.exit_code, 0, "{independent:?}");
                            assert_eq!(independent.stdout, "b\na\n");
                            let listing = shell.exec("ls -1A").unwrap();
                            assert_eq!(listing.exit_code, 0, "{listing:?}");
                            // Only the input, alias, and backup entry or directory remain.
                            assert_eq!(
                                listing.stdout.lines().count(),
                                3,
                                "{profile} {command}: {listing:?}"
                            );
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn expanded_backup_destinations_keep_publication_guards() {
    for profile in ["memory", "mount", "overlay"] {
        for (suffix, setup) in [
            ("*", "true"),
            ("bak_*", "ln f1 bak_f1"),
            ("bak_*", "mkdir bak_f1"),
            ("backups/*", "mkdir backups; ln f1 backups/f1"),
            ("backups/*", "mkdir backups; ln -s ../f1 backups/f1"),
            ("backups/*", "mkdir -p backups/f1"),
            ("backups/*", "mkdir real; ln -s real backups"),
            ("backups/*", "printf sentinel >backups"),
            ("backups/*", "mkdir backups; chmod 555 backups"),
            ("backups/../*", "mkdir backups"),
            ("backups/missing/../*", "mkdir backups"),
        ] {
            let mut shell = shell(profile);
            assert_eq!(
                shell
                    .exec(&format!("printf 'a\\n' >f1; {setup}"))
                    .unwrap()
                    .exit_code,
                0
            );
            let before = shell.exec("ls -1A").unwrap().stdout;
            let result = shell
                .exec(&format!("sed '-i{suffix}' 's/a/b/' f1"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{profile} {setup}: {result:?}");
            assert_eq!(result.stdout, "");
            assert!(result.stderr.starts_with("sed: "), "{result:?}");
            assert!(!result.used_typescript_bridge);
            assert_eq!(shell.exec("cat f1").unwrap().stdout, "a\n");
            assert_eq!(shell.exec("ls -1A").unwrap().stdout, before);
        }
    }
}

// Recorded GNU sed 4.9 results, LC_ALL=C. No reference executable is used.
#[test]
fn directory_backup_patterns_match_recorded_gnu_results() {
    for profile in ["memory", "mount", "overlay"] {
        for (directory, setup, stdin, status, content) in [
            (
                "backups",
                "mkdir backups; chmod 755 backups",
                "",
                0,
                "new\n",
            ),
            ("missing", "true", "stdin\n", 4, "old\n"),
        ] {
            let mut shell = shell(profile);
            let setup = shell
                .exec(&format!("printf 'old\\n' >a; chmod 644 a; {setup}"))
                .unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let result = shell
                .exec_with_options(
                    &format!("LC_ALL=C sed '-i{directory}/*' 's/old/new/' a"),
                    ExecOptions {
                        stdin: Some(stdin.into()),
                        ..Default::default()
                    },
                )
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stdout.as_str()),
                (status, ""),
                "{profile}: {result:?}"
            );
            assert!(!result.used_typescript_bridge);
            if status == 0 {
                assert_eq!(result.stderr, "");
                let backup = shell
                    .exec("cat backups/a; stat -c %a backups/a backups")
                    .unwrap();
                assert_eq!(
                    (
                        backup.exit_code,
                        backup.stdout.as_str(),
                        backup.stderr.as_str()
                    ),
                    (0, "old\n644\n755\n", "")
                );
                assert_eq!(shell.exec("ls -1A backups").unwrap().stdout, "a\n");
            } else {
                assert!(result.stderr.starts_with("sed: "), "{result:?}");
                assert_ne!(shell.exec("test -e missing").unwrap().exit_code, 0);
            }
            let input = shell.exec("cat a; stat -c %a a").unwrap();
            assert_eq!(
                (
                    input.exit_code,
                    input.stdout.as_str(),
                    input.stderr.as_str()
                ),
                (0, format!("{content}644\n").as_str(), "")
            );
            assert_eq!(
                shell.exec("ls -1A").unwrap().stdout,
                if status == 0 { "a\nbackups\n" } else { "a\n" }
            );
        }
    }
}
