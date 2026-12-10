mod fuse;
pub use fuse::{FuseMount, MountFuse};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::shell::fixtures::{contents, seed_file};
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse::{
        FuseAttributes, FuseFileSystem, FuseMutationOptions, FuseSetattrOptions,
    };
    use crate::vfs::fuse_runtime::*;
    use std::sync::Arc;

    fn shell_mount(root: &MemoryVfs, mounted: &MemoryVfs) -> MountFuse {
        MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/m".into(),
                core: Arc::new(mounted.fuse()),
                read_only: false,
            },
        ])
        .unwrap()
    }

    fn link_target(storage: &MemoryVfs, path: &[u8]) -> Result<Vec<u8>, String> {
        let fs = storage.fuse();
        let options = ResolveFusePathOptions {
            follow_final: false,
            ..Default::default()
        };
        let mut entry = resolve_fuse_path(&fs, path, &options)?;
        let target = fs.readlink(entry.entry.ino, &options.operation);
        entry.forget()?;
        target
    }

    fn move_with_quota(src: &MemoryVfs, dst: &MemoryVfs, command: &str, limit: usize) -> bool {
        let mut sh = crate::Shell::new(Arc::new(shell_mount(src, dst)), crate::ShellOptions {
            cwd: Some("/".into()), ..Default::default()
        });
        sh.use_provided_devices();
        sh.set_limits(crate::ShellLimits { max_filesystem_operations: limit, ..Default::default() });
        match sh.exec(command) {
            Ok(result) => { assert_eq!(result.exit_code, 0, "limit {limit}: {}", result.stderr); true }
            Err(error) => { assert!(error.contains("maxFileSystemOperations"), "limit {limit}: {error}"); false }
        }
    }

    #[test]
    fn cross_mount_operation_limit_preserves_every_file_until_publication() {
        for directory in [false, true] {
            let mut before = false;
            let mut published_with_source = false;
            let mut finished = false;
            for limit in 0..=128 {
                let src = MemoryVfs::new();
                seed_file(&src, "/w/f", b"A").unwrap();
                let dst = MemoryVfs::new();
                let command = if directory { "mv -T /w /m/copy" } else { "mv -T /w/f /m/copy" };
                let complete = move_with_quota(&src, &dst, command, limit);
                let source = contents(&src, "/w/f").ok();
                let target = contents(&dst, if directory { "/copy/f" } else { "/copy" }).ok();
                assert!(source.is_some() || target.is_some(), "lost file at limit {limit}");
                if let Some(bytes) = &source { assert_eq!(bytes, b"A", "limit {limit}"); }
                if let Some(bytes) = &target { assert_eq!(bytes, b"A", "limit {limit}"); }
                before |= target.is_none();
                published_with_source |= target.is_some() && source.is_some();
                if complete {
                    assert!(source.is_none() && target.is_some(), "limit {limit}");
                    if directory { assert!(stat_fuse_path(&src.fuse(), b"/w", &Default::default()).is_err()); }
                    finished = true;
                    break;
                }
            }
            assert!(before && published_with_source && finished, "directory={directory}");
        }
    }

    #[test]
    fn cross_mount_overwrite_publishes_complete_file_and_preserves_other_names() {
        for occupied in [0, 1, 128] {
            let mut before = false;
            let mut published_with_source = false;
            let mut finished = false;
            for limit in 0..=128 {
                let src = MemoryVfs::new();
                seed_file(&src, "/source", b"A").unwrap();
                run_fuse_future(setattr_fuse_path(&src.fuse(), b"/source", &FuseAttributes { mode: Some(0o640), ..Default::default() }, &Default::default())).unwrap();
                let dst = MemoryVfs::new();
                seed_file(&dst, "/copy", b"old").unwrap();
                run_fuse_future(link_fuse_path(&dst.fuse(), b"/copy", b"/alias", false, &Default::default())).unwrap();
                for n in 1..=occupied { seed_file(&dst, &format!("/.mv-{n}"), b"reserved").unwrap(); }
                let complete = move_with_quota(&src, &dst, "mv -T /source /m/copy", limit);
                let data = contents(&dst, "/copy").unwrap();
                assert_eq!(contents(&dst, "/alias").unwrap(), b"old", "limit {limit}");
                let source = contents(&src, "/source").ok();
                if let Some(bytes) = &source { assert_eq!(bytes, b"A"); }
                match data.as_slice() {
                    b"old" => { before = true; assert!(source.is_some()); }
                    b"A" => {
                        published_with_source |= source.is_some();
                        assert_eq!(stat_fuse_path(&dst.fuse(), b"/copy", &Default::default()).unwrap().metadata.mode & 0o777, 0o640);
                    }
                    other => panic!("partially published {other:?}, limit {limit}"),
                }
                for n in 1..=occupied { assert_eq!(contents(&dst, &format!("/.mv-{n}")).unwrap(), b"reserved"); }
                let unused = format!("/.mv-{}", occupied + 1);
                assert!(stat_fuse_path(&dst.fuse(), unused.as_bytes(), &Default::default()).is_err());
                if complete {
                    assert_eq!(data, b"A");
                    assert!(source.is_none());
                    finished = true;
                    break;
                }
            }
            assert!(before && published_with_source && finished, "occupied={occupied}");
        }
    }

    #[test]
    fn cross_mount_hardlink_copies_keep_the_access_time_from_before_either_read() {
        let src = Arc::new(MemoryVfs::new());
        seed_file(&src, "/w/a", b"A").unwrap();
        run_fuse_future(link_fuse_path(
            &src.fuse(),
            b"/w/a",
            b"/w/b",
            false,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &src.fuse(),
            b"/w/a",
            &FuseAttributes {
                atime_ns: Some(123456000000),
                mtime_ns: Some(654321000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let dst = Arc::new(MemoryVfs::new());
        let fs = shell_mount(&src, &dst);
        let result = {
            let mut sh = crate::Shell::new(
                Arc::new(fs),
                crate::ShellOptions {
                    cwd: Some("/".into()),
                    ..Default::default()
                },
            );
            sh.use_provided_devices();
            sh.exec("mv -T /w /m/out")
        }
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        for path in ["/out/a", "/out/b"] {
            let st = stat_fuse_path(
                &dst.fuse(),
                (path).as_bytes(),
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                },
            )
            .map(|stat| stat.metadata)
            .unwrap();
            assert_eq!(
                (st.atime_ms, st.mtime_ms, st.nlink),
                (123456.0, 654321.0, Some(1)),
                "{path}"
            );
        }
    }

    #[test]
    fn cross_mount_directories_keep_the_access_times_from_before_listing_their_children() {
        let src = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &src.fuse(),
            b"/w/d",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &src.fuse(),
            b"/w",
            &FuseAttributes {
                atime_ns: Some(123456000000),
                mtime_ns: Some(654321000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &src.fuse(),
            b"/w/d",
            &FuseAttributes {
                atime_ns: Some(345678000000),
                mtime_ns: Some(456789000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let dst = Arc::new(MemoryVfs::new());
        let fs = shell_mount(&src, &dst);
        let result = {
            let mut sh = crate::Shell::new(
                Arc::new(fs),
                crate::ShellOptions {
                    cwd: Some("/".into()),
                    ..Default::default()
                },
            );
            sh.use_provided_devices();
            sh.exec("mv -T /w /m/out")
        }
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let root = stat_fuse_path(
            &dst.fuse(),
            b"/out",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            },
        )
        .map(|stat| stat.metadata)
        .unwrap();
        let child = stat_fuse_path(
            &dst.fuse(),
            b"/out/d",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            },
        )
        .map(|stat| stat.metadata)
        .unwrap();
        assert_eq!((root.atime_ms, root.mtime_ms), (123456.0, 654321.0));
        assert_eq!((child.atime_ms, child.mtime_ms), (345678.0, 456789.0));
    }

    #[test]
    fn cross_mount_symlink_publication_preserves_link_text_and_referents() {
        for (source_target, dest_target) in [
            ("f", "old"), ("f", "missing"), ("f", "copy"),
            ("missing", "old"), ("f/x", "old"), ("l", "old"),
        ] {
            let mut before = false;
            let mut published_with_source = false;
            let mut finished = false;
            for limit in 0..=128 {
                let src = MemoryVfs::new();
                seed_file(&src, "/w/f", b"A").unwrap();
                run_fuse_future(symlink_fuse_path(&src.fuse(), source_target.as_bytes(), b"/w/l", &Default::default())).unwrap();
                let dst = MemoryVfs::new();
                seed_file(&dst, "/old", b"B").unwrap();
                run_fuse_future(symlink_fuse_path(&dst.fuse(), dest_target.as_bytes(), b"/copy", &Default::default())).unwrap();
                let complete = move_with_quota(&src, &dst, "mv -T /w/l /m/copy", limit);
                let source = link_target(&src, b"/w/l").ok();
                let target = link_target(&dst, b"/copy").unwrap();
                if target == dest_target.as_bytes() { before = true; assert!(source.is_some()); }
                else {
                    assert_eq!(target, source_target.as_bytes(), "limit {limit}");
                    published_with_source |= source.is_some();
                }
                if let Some(bytes) = &source { assert_eq!(bytes, source_target.as_bytes()); }
                assert_eq!(contents(&src, "/w/f").unwrap(), b"A");
                assert_eq!(contents(&dst, "/old").unwrap(), b"B");
                if complete {
                    assert!(source.is_none());
                    assert_eq!(target, source_target.as_bytes());
                    finished = true;
                    break;
                }
            }
            assert!(before && published_with_source && finished, "{source_target} -> {dest_target}");
        }
    }

    #[test]
    fn cross_mount_file_copy_charges_input_without_emitting_shell_output() {
        for existing in [false, true] {
            for input_limit in [0, 1] {
                let root = Arc::new(MemoryVfs::new());
                seed_file(&root, "/source", b"A").unwrap();
                let dst = Arc::new(MemoryVfs::new());
                if existing {
                    seed_file(&dst, "/out", b"old").unwrap();
                }
                let fs = shell_mount(&root, &dst);
                let budget = crate::ExecutionBudget::new(
                    crate::ShellLimits {
                        max_input_bytes: input_limit,
                        max_output_bytes: 0,
                        ..Default::default()
                    },
                    None,
                );
                let result = {
                    let mut sh = crate::Shell::new(
                        Arc::new(fs),
                        crate::ShellOptions {
                            cwd: Some("/".into()),
                            ..Default::default()
                        },
                    );
                    sh.use_provided_devices();
                    sh.set_limits(budget.limits.clone());
                    sh.exec("mv -T /source /m/out")
                };
                if input_limit == 0 {
                    assert!(result.unwrap_err().contains("maxInputBytes"));
                    assert_eq!(contents(&root, "/source").unwrap(), b"A");
                    if existing {
                        assert_eq!(contents(&dst, "/out").unwrap(), b"old");
                    } else {
                        let error = stat_fuse_path(&dst.fuse(), b"/out", &Default::default()).unwrap_err();
                        assert!(error.starts_with("ENOENT:"), "{error}");
                    }
                } else {
                    let result = result.unwrap();
                    assert_eq!(result.exit_code, 0, "{}", result.stderr);
                    assert!(result.stdout.is_empty() && result.stderr.is_empty());
                    assert!(!stat_fuse_path(&root.fuse(), b"/source", &Default::default()).is_ok());
                    assert_eq!(contents(&dst, "/out").unwrap(), b"A");
                }
            }
        }
    }

    #[test]
    fn cross_mount_move_uses_the_inspected_destination_for_each_child() {
        for alternate in ["missing", "occupied", "readonly"] {
            let root = Arc::new(MemoryVfs::new());
            seed_file(&root, "/w/d/b", b"b").unwrap();
            seed_file(&root, "/w/file", b"original").unwrap();
            let dst = Arc::new(MemoryVfs::new());
            run_fuse_future(mkdir_fuse_path(
                &dst.fuse(),
                b"/empty/leaf",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            run_fuse_future(mkdir_fuse_path(
                &dst.fuse(),
                b"/a",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            run_fuse_future(symlink_fuse_path(
                &dst.fuse(),
                b"/empty/leaf",
                b"/a/link",
                &Default::default(),
            ))
            .unwrap();
            if alternate != "missing" {
                run_fuse_future(mkdir_fuse_path(
                    &dst.fuse(),
                    b"/a/copy",
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                ))
                .unwrap();
            }
            if alternate == "occupied" {
                seed_file(&dst, "/a/copy/file", b"old").unwrap();
                run_fuse_future(link_fuse_path(
                    &dst.fuse(),
                    b"/a/copy/file",
                    b"/old",
                    false,
                    &Default::default(),
                ))
                .unwrap();
            }
            if alternate == "readonly" {
                run_fuse_future(setattr_fuse_path(
                    &dst.fuse(),
                    b"/a/copy",
                    &FuseAttributes {
                        mode: Some(0o555),
                        ..Default::default()
                    },
                    &Default::default(),
                ))
                .unwrap();
            }
            let fs = shell_mount(&root, &dst);
            let result = {
                let mut sh = crate::Shell::new(
                    Arc::new(fs),
                    crate::ShellOptions {
                        cwd: Some("/".into()),
                        ..Default::default()
                    },
                );
                sh.use_provided_devices();
                sh.exec("mv -T /w /m/a/link/../copy")
            };
            assert!(
                read_fuse_directory(&dst.fuse(), b"/empty/copy", &Default::default())
                    .map(|entries| entries
                        .into_iter()
                        .map(|entry| String::from_utf8(entry.name).unwrap())
                        .collect::<Vec<_>>())
                    .unwrap()
                    .is_empty()
            );
            if alternate == "occupied" {
                let result = result.unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(contents(&dst, "/a/copy/file").unwrap(), b"original");
                assert_eq!(contents(&dst, "/a/copy/d/b").unwrap(), b"b");
                assert_eq!(contents(&dst, "/old").unwrap(), b"old");
                assert!(!stat_fuse_path(&root.fuse(), b"/w", &Default::default()).is_ok());
            } else {
                let reason = if alternate == "missing" {
                    "ENOENT: no such file or directory"
                } else {
                    "EACCES: permission denied"
                };
                assert_eq!(
                    result.unwrap().stderr,
                    format!("mv: {reason}, mkdir '/m/a/copy/d'\n")
                );
                assert!(
                    stat_fuse_path(&root.fuse(), b"/w/file", &Default::default()).is_ok()
                        && stat_fuse_path(&root.fuse(), b"/w/d/b", &Default::default()).is_ok()
                );
            }
        }
    }

    #[test]
    fn cross_mount_copy_failure_preserves_completed_files_and_never_publishes_a_partial_file() {
        let root = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &root.fuse(),
            b"/src/d",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        seed_file(&root, "/src/a", b"first").unwrap();
        seed_file(&root, "/src/d/b", &vec![b'x'; 65537]).unwrap();
        seed_file(&root, "/src/z", b"last").unwrap();
        let dst = Arc::new(MemoryVfs::new());
        dst.set_max_file_bytes(65536);
        let fs = shell_mount(&root, &dst);
        let error = {
            let mut sh = crate::Shell::new(
                Arc::new(fs),
                crate::ShellOptions {
                    cwd: Some("/".into()),
                    ..Default::default()
                },
            );
            sh.use_provided_devices();
            sh.exec("mv -T /src /m/copy")
        }
        .unwrap()
        .stderr;
        assert_eq!(
            error,
            "mv: EFBIG: file too large, writeStream '/m/copy/d/b'\n"
        );
        assert_eq!(contents(&dst, "/copy/a").unwrap(), b"first");
        let missing = stat_fuse_path(&dst.fuse(), b"/copy/d/b", &Default::default()).unwrap_err();
        assert!(missing.starts_with("ENOENT:"), "{missing}");
        assert_eq!(
            stat_fuse_path(&dst.fuse(), b"/copy", &Default::default())
                .map(|stat| stat.metadata)
                .unwrap()
                .mode
                & 0o777,
            0o700
        );
        assert!(!stat_fuse_path(&dst.fuse(), b"/copy/z", &Default::default()).is_ok());
        assert_eq!(contents(&root, "/src/d/b").unwrap().len(), 65537);
        assert!(
            stat_fuse_path(&root.fuse(), b"/src/a", &Default::default()).is_ok()
                && stat_fuse_path(&root.fuse(), b"/src/z", &Default::default()).is_ok()
        );
    }

    #[test]
    fn cross_mount_permission_failure_keeps_the_copy_and_completed_source_unlinks() {
        let root = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &root.fuse(),
            b"/w/d",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        for p in ["/w/a", "/w/z", "/w/d/b"] {
            seed_file(&root, p, p.as_bytes()).unwrap();
        }
        run_fuse_future(setattr_fuse_path(
            &root.fuse(),
            b"/w/d",
            &FuseAttributes {
                mode: Some(0o555),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let dst = Arc::new(MemoryVfs::new());
        let fs = shell_mount(&root, &dst);
        let error = {
            let mut sh = crate::Shell::new(
                Arc::new(fs),
                crate::ShellOptions {
                    cwd: Some("/".into()),
                    ..Default::default()
                },
            );
            sh.use_provided_devices();
            sh.exec("mv -T /w/. /m/copy")
        }
        .unwrap()
        .stderr;
        for p in ["a", "d/b", "z"] {
            assert_eq!(
                contents(&dst, &format!("/copy/{p}")).unwrap(),
                format!("/w/{p}").as_bytes()
            );
        }
        assert_eq!(
            error,
            "mv: EACCES: permission denied, removeEntryConditional '/w/d/b'\n"
        );
        assert!(!stat_fuse_path(&root.fuse(), b"/w/z", &Default::default()).is_ok());
        assert!(stat_fuse_path(&root.fuse(), b"/w/a", &Default::default()).is_ok());
        assert!(stat_fuse_path(&root.fuse(), b"/w/d/b", &Default::default()).is_ok());
        let fs = shell_mount(&root, &dst);
        let error = {
            let mut sh = crate::Shell::new(
                Arc::new(fs),
                crate::ShellOptions {
                    cwd: Some("/".into()),
                    ..Default::default()
                },
            );
            sh.use_provided_devices();
            sh.exec("mv -T /w/d/b /m/single")
        }
        .unwrap()
        .stderr;
        assert_eq!(
            error,
            "mv: EACCES: permission denied, removeEntryConditional '/w/d/b'\n"
        );
        assert_eq!(contents(&dst, "/single").unwrap(), b"/w/d/b");
        assert!(stat_fuse_path(&root.fuse(), b"/w/d/b", &Default::default()).is_ok());
    }

    #[test]
    fn cross_mount_move_copies_only_the_child_entries_selected_during_planning() {
        for alternate in [false, true] {
            let root = Arc::new(MemoryVfs::new());
            run_fuse_future(mkdir_fuse_path(
                &root.fuse(),
                b"/w/dir",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            seed_file(&root, "/w/file", b"original").unwrap();
            run_fuse_future(mkdir_fuse_path(
                &root.fuse(),
                b"/a",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            run_fuse_future(symlink_fuse_path(
                &root.fuse(),
                b"/w/dir",
                b"/a/link",
                &Default::default(),
            ))
            .unwrap();
            if alternate {
                run_fuse_future(mkdir_fuse_path(
                    &root.fuse(),
                    b"/a/dir",
                    &FuseMkdirPathOptions {
                        recursive: true,
                        ..Default::default()
                    },
                ))
                .unwrap();
                seed_file(&root, "/a/file", b"alternate").unwrap();
            }
            let dst = Arc::new(MemoryVfs::new());
            let fs = shell_mount(&root, &dst);
            let error = {
                let mut sh = crate::Shell::new(
                    Arc::new(fs),
                    crate::ShellOptions {
                        cwd: Some("/".into()),
                        ..Default::default()
                    },
                );
                sh.use_provided_devices();
                sh.exec("mv -T /a/link/.. /m/copy")
            }
            .unwrap()
            .stderr;
            assert_eq!(contents(&root, "/w/file").unwrap(), b"original");
            assert!(stat_fuse_path(&root.fuse(), b"/w/dir", &Default::default()).is_ok());
            if alternate {
                assert_eq!(
                    error,
                    "mv: EAGAIN: resource temporarily unavailable, removeEntryConditional '/a/link/..'\n"
                );
                assert_eq!(contents(&dst, "/copy/file").unwrap(), b"alternate");
                assert!(!stat_fuse_path(&root.fuse(), b"/a/file", &Default::default()).is_ok());
                assert!(!stat_fuse_path(&root.fuse(), b"/a/dir", &Default::default()).is_ok());
            } else {
                assert_eq!(
                    error,
                    "mv: ENOENT: no such file or directory, lstat '/a/dir'\n"
                );
                assert!(!stat_fuse_path(&dst.fuse(), b"/copy", &Default::default()).is_ok());
            }
        }
    }

    #[test]
    fn cross_mount_directory_cleanup_rechecks_the_original_root_operand() {
        for (source, error) in [
            (
                "/w/.",
                Some("EAGAIN: resource temporarily unavailable, removeEntryConditional '/w/.'"),
            ),
            (
                "/w/dir/..",
                Some("ENOENT: no such file or directory, lstat '/w/dir/..'"),
            ),
            (
                "/w/dir/../../w",
                Some("ENOENT: no such file or directory, lstat '/w/dir/../../w'"),
            ),
            ("/w/", None),
        ] {
            let root = Arc::new(MemoryVfs::new());
            run_fuse_future(mkdir_fuse_path(
                &root.fuse(),
                b"/w/dir",
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            ))
            .unwrap();
            seed_file(&root, "/w/file", b"keep").unwrap();
            let store = Arc::new(MemoryVfs::new());
            let fs = shell_mount(&root, &store);
            let result = {
                let mut sh = crate::Shell::new(
                    Arc::new(fs),
                    crate::ShellOptions {
                        cwd: Some("/".into()),
                        ..Default::default()
                    },
                );
                sh.use_provided_devices();
                sh.exec(&format!("mv -T {} {}", source, "/m/copy/"))
            };
            let result = result.unwrap();
            assert_eq!(
                result.stderr,
                error.map_or_else(String::new, |error| format!("mv: {error}\n")),
                "{source}"
            );
            assert_eq!(result.exit_code, if error.is_some() { 1 } else { 0 });
            assert_eq!(contents(&store, "/copy/file").unwrap(), b"keep");
            assert!(
                read_fuse_directory(&store.fuse(), b"/copy/dir", &Default::default())
                    .map(|entries| entries
                        .into_iter()
                        .map(|entry| String::from_utf8(entry.name).unwrap())
                        .collect::<Vec<_>>())
                    .unwrap()
                    .is_empty()
            );
            if error.is_some() {
                assert!(
                    read_fuse_directory(&root.fuse(), b"/w", &Default::default())
                        .map(|entries| entries
                            .into_iter()
                            .map(|entry| String::from_utf8(entry.name).unwrap())
                            .collect::<Vec<_>>())
                        .unwrap()
                        .is_empty()
                );
            } else {
                assert!(!stat_fuse_path(&root.fuse(), b"/w", &Default::default()).is_ok());
            }
        }
    }

    #[test]
    fn rename_checks_the_source_before_a_protected_destination() {
        let root = MemoryVfs::new();
        seed_file(&root, "/file", b"keep").unwrap();
        let mounted = MemoryVfs::new();
        let fs = shell_mount(&root, &mounted);
        for (source, expected) in [(b"missing".as_slice(), "ENOENT"), (b"file", "EBUSY")] {
            let err = run_fuse_future(fs.rename(
                fs.root(),
                source,
                fs.root(),
                b"m",
                &Default::default(),
            ))
            .unwrap_err();
            assert_eq!(err.split(':').next().unwrap(), expected);
        }
        assert_eq!(contents(&root, "/file").unwrap(), b"keep");
        assert!(stat_fuse_path(&root.fuse(), b"/m", &Default::default()).is_err());
    }

    #[test]
    fn rename_checks_mounted_operands_before_rejecting_protected_entries() {
        let root = Arc::new(MemoryVfs::new());
        seed_file(&root, "/w/file", b"keep").unwrap();
        run_fuse_future(symlink_fuse_path(
            &root.fuse(),
            b"/",
            b"/rootlink",
            &Default::default(),
        ))
        .unwrap();
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/dev".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            },
        ])
        .unwrap();
        for (src, dst, expected) in [
            ("/missing", "/", "ENOENT"),
            ("/w/file/", "/", "ENOTDIR"),
            ("/", "/rootlink/", "ENOTDIR"),
            ("/", "/missing/", "EBUSY"),
            ("/w/file", "/missing/", "ENOENT"),
            ("/w/file", "/w/..", "EBUSY"),
            ("/w/.", "/dev/sub", "EXDEV"),
            ("/rootlink/..", "/w", "EACCES"),
            ("/w/.", "/w/other", "EINVAL"),
        ] {
            let err = run_fuse_future(rename_fuse_path(
                &fs,
                (src).as_bytes(),
                (dst).as_bytes(),
                false,
                &Default::default(),
            ))
            .unwrap_err();
            assert_eq!(err.split(':').next().unwrap(), expected, "{src} -> {dst}");
        }
        assert_eq!(contents(&root, "/w/file").unwrap(), b"keep");
    }

    #[test]
    fn symlink_walks_all_ancestors_before_selecting_the_writable_mount() {
        let root = Arc::new(MemoryVfs::new());
        let mounted = Arc::new(MemoryVfs::new());
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/base/m".into(),
                core: Arc::new(mounted.fuse()),
                read_only: false,
            },
        ])
        .unwrap();
        for path in ["/absent/../x", "/base/m/missing/../x"] {
            assert!(
                run_fuse_future(symlink_fuse_path(
                    &fs,
                    b"text",
                    (path).as_bytes(),
                    &Default::default()
                ))
                .unwrap_err()
                .starts_with("ENOENT:")
            );
        }
        for path in ["/", "/base", "/base/m"] {
            assert!(
                run_fuse_future(symlink_fuse_path(
                    &fs,
                    b"text",
                    (path).as_bytes(),
                    &Default::default()
                ))
                .unwrap_err()
                .starts_with("EBUSY:")
            );
        }
        assert!(
            stat_fuse_path(
                &root.fuse(),
                b"/x",
                &ResolveFusePathOptions {
                    follow_final: false,
                    ..Default::default()
                }
            )
            .map(|stat| stat.metadata)
            .is_err()
                && stat_fuse_path(
                    &mounted.fuse(),
                    b"/x",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .map(|stat| stat.metadata)
                .is_err()
        );
        run_fuse_future(symlink_fuse_path(
            &fs,
            b"text",
            b"/base/m/x",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(link_target(&mounted, b"/x").unwrap(), b"text");
    }

    #[test]
    fn symlinks_cannot_cross_into_covering_or_nested_mounts() {
        let root = Arc::new(MemoryVfs::new());
        let upper = Arc::new(MemoryVfs::new());
        seed_file(&root, "/mnt/private", b"covered").unwrap();
        run_fuse_future(symlink_fuse_path(
            &root.fuse(),
            b"/mnt",
            b"/alias",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &root.fuse(),
            b"/mnt/private",
            b"/file-link",
            &Default::default(),
        ))
        .unwrap();
        seed_file(&upper, "/nested/private", b"also covered").unwrap();
        run_fuse_future(symlink_fuse_path(
            &upper.fuse(),
            b"/nested/private",
            b"/nested-link",
            &Default::default(),
        ))
        .unwrap();
        seed_file(&upper, "/visible", b"ok").unwrap();
        run_fuse_future(symlink_fuse_path(
            &upper.fuse(),
            b"/visible",
            b"/ok",
            &Default::default(),
        ))
        .unwrap();
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/mnt".into(),
                core: Arc::new(upper.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/mnt/nested".into(),
                core: Arc::new(MemoryVfs::new().fuse()),
                read_only: false,
            },
        ])
        .unwrap();
        for path in ["/file-link", "/alias/private", "/mnt/nested-link"] {
            assert!(
                run_fuse_future(read_fuse_file(&fs, (path).as_bytes(), &Default::default()))
                    .unwrap_err()
                    .starts_with("EACCES"),
                "{path}"
            );
            assert!(
                run_fuse_future(write_fuse_file(
                    &fs,
                    (path).as_bytes(),
                    b"overwritten",
                    &Default::default()
                ))
                .is_err()
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/mnt/ok", &Default::default())).unwrap(),
            b"ok"
        );
        let mut link = resolve_fuse_path(
            &fs,
            b"/file-link",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            fs.readlink(link.entry.ino, &Default::default()).unwrap(),
            b"/mnt/private"
        );
        link.forget().unwrap();
        run_fuse_future(remove_fuse_path(
            &fs,
            b"/file-link",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(contents(&root, "/mnt/private").unwrap(), b"covered");
    }

    #[test]
    fn mount_routes_longest_prefix_to_native_providers() {
        let root = Arc::new(MemoryVfs::new());
        let mnt = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &root.fuse(),
            b"/mnt/data",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/mnt/data".into(),
                core: Arc::new(mnt.fuse()),
                read_only: false,
            },
        ])
        .unwrap();

        run_fuse_future(write_fuse_file(
            &fs,
            b"/root.txt",
            b"in-root",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/mnt/data/nested.txt",
            b"in-mount",
            &Default::default(),
        ))
        .unwrap();

        assert_eq!(contents(&root, "/root.txt").unwrap(), b"in-root");
        assert!(
            !stat_fuse_path(&root.fuse(), b"/mnt/data/nested.txt", &Default::default()).is_ok()
        );
        assert_eq!(contents(&mnt, "/nested.txt").unwrap(), b"in-mount");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs,
                b"/mnt/data/nested.txt",
                &Default::default()
            ))
            .unwrap(),
            b"in-mount"
        );
    }

    #[test]
    fn mount_nested_mounts_and_directory_listing() {
        let root = Arc::new(MemoryVfs::new());
        let m1 = Arc::new(MemoryVfs::new());
        let m2 = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &root.fuse(),
            b"/mnt/a/b",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/mnt/a".into(),
                core: Arc::new(m1.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/mnt/a/b".into(),
                core: Arc::new(m2.fuse()),
                read_only: false,
            },
        ])
        .unwrap();

        run_fuse_future(write_fuse_file(
            &fs,
            b"/mnt/a/f1.txt",
            b"m1-val",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/mnt/a/b/f2.txt",
            b"m2-val",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(contents(&m1, "/f1.txt").unwrap(), b"m1-val");
        assert_eq!(contents(&m2, "/f2.txt").unwrap(), b"m2-val");
        // Native memory roots expose their devices even when mounted below /.
        assert_eq!(
            read_fuse_directory(&m1.fuse(), b"/", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>(),
            [b"dev".to_vec(), b"f1.txt".to_vec()]
        );
        assert_eq!(
            read_fuse_directory(&fs, b"/mnt/a", &Default::default())
                .unwrap()
                .into_iter()
                .map(|entry| entry.name)
                .collect::<Vec<_>>(),
            [b"b".to_vec(), b"dev".to_vec(), b"f1.txt".to_vec()]
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/mnt/a/dev/null", &Default::default())
                .unwrap()
                .metadata
                .kind,
            crate::vfs::VfsEntryKind::Character
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/mnt/a/b/f2.txt", &Default::default())).unwrap(),
            b"m2-val"
        );
    }

    #[test]
    fn mount_stat_and_remove_route_to_mounted_fs() {
        let root = Arc::new(MemoryVfs::new());
        let mnt = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &root.fuse(),
            b"/mnt",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/mnt".into(),
                core: Arc::new(mnt.fuse()),
                read_only: false,
            },
        ])
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/mnt/temp.txt",
            b"1234",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            stat_fuse_path(&fs, b"/mnt/temp.txt", &Default::default())
                .map(|stat| stat.metadata)
                .unwrap()
                .size,
            4
        );
        run_fuse_future(remove_fuse_path(
            &fs,
            b"/mnt/temp.txt",
            &FuseRemovePathOptions {
                recursive: false,
                ..Default::default()
            },
        ))
        .unwrap();
        assert!(!stat_fuse_path(&mnt.fuse(), b"/temp.txt", &Default::default()).is_ok());
    }

    #[test]
    fn separate_filesystems_allocate_inodes_locally_and_mounted_links_stay_separate() {
        let root = MemoryVfs::new();
        let mounted = MemoryVfs::new();
        for (storage, bytes) in [(&root, b"A"), (&mounted, b"B")] {
            seed_file(storage, "/f", bytes).unwrap();
            let fs = storage.fuse();
            run_fuse_future(link_fuse_path(
                &fs,
                b"/f",
                b"/alias",
                false,
                &Default::default(),
            ))
            .unwrap();
            let file = stat_fuse_path(&fs, b"/f", &Default::default()).unwrap();
            let null = stat_fuse_path(&fs, b"/dev/null", &Default::default()).unwrap();
            let Some(crate::vfs::EntryIdentity::Memory(_, ino)) = file.metadata.identity else {
                panic!()
            };
            assert_eq!(ino, 2);
            assert_ne!(file.metadata.identity, null.metadata.identity);
            assert_eq!(null.metadata.nlink, Some(1));
        }
        let fs = shell_mount(&root, &mounted);
        let a = resolve_fuse_path(&fs, b"/f", &Default::default()).unwrap();
        let b = resolve_fuse_path(&fs, b"/m/f", &Default::default()).unwrap();
        assert_eq!(
            fs.same_inode(a.entry.ino, b.entry.ino, &Default::default())
                .unwrap(),
            Some(false)
        );
        run_fuse_future(write_fuse_file(&fs, b"/alias", b"C", &Default::default())).unwrap();
        assert_eq!(contents(&root, "/f").unwrap(), b"C");
        assert_eq!(contents(&mounted, "/alias").unwrap(), b"B");
    }

    #[test]
    fn mounted_namespace_hides_covered_files_and_protects_the_backing_tree() {
        let root = MemoryVfs::new();
        seed_file(&root, "/data/m/covered", b"hidden").unwrap();
        let mounted = MemoryVfs::new();
        seed_file(&mounted, "/shown", b"visible").unwrap();
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/data/m".into(),
                core: Arc::new(mounted.fuse()),
                read_only: false,
            },
        ])
        .unwrap();
        let entries = read_fuse_directory(&fs, b"/data/m", &Default::default()).unwrap();
        assert!(!entries.iter().any(|entry| entry.name == b"covered"));
        assert!(entries.iter().any(|entry| entry.name == b"shown"));
        assert!(
            run_fuse_future(remove_fuse_path(
                &fs,
                b"/data",
                &FuseRemovePathOptions {
                    recursive: true,
                    ..Default::default()
                }
            ))
            .is_err()
        );
        assert_eq!(contents(&root, "/data/m/covered").unwrap(), b"hidden");
    }

    #[test]
    fn conditional_chmod_pins_directories_in_each_backing_store() {
        let root = MemoryVfs::new();
        crate::shell::fixtures::seed_directory(&root, "/top").unwrap();
        let store = MemoryVfs::new();
        seed_file(&store, "/d/f", b"original").unwrap();
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: Arc::new(root.fuse()),
                read_only: false,
            },
            FuseMount {
                path: "/top/m".into(),
                core: Arc::new(store.fuse()),
                read_only: false,
            },
        ])
        .unwrap();
        let mut target = resolve_fuse_path(&fs, b"/top/m/d/f", &Default::default()).unwrap();
        let attributes = FuseAttributes {
            mode: Some(0o600),
            ..Default::default()
        };
        let first = run_fuse_future(fs.setattr(
            target.entry.ino,
            &attributes,
            None,
            &FuseSetattrOptions {
                mutation: FuseMutationOptions {
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.entry.stat.revision.clone(),
            },
        ))
        .unwrap();
        assert_eq!(
            stat_fuse_path(&store.fuse(), b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .mode,
            0o100600
        );
        run_fuse_future(rename_fuse_path(
            &root.fuse(),
            b"/top",
            b"/original",
            false,
            &Default::default(),
        ))
        .unwrap();
        crate::shell::fixtures::seed_directory(&root, "/top").unwrap();
        assert!(
            run_fuse_future(fs.setattr(
                target.entry.ino,
                &FuseAttributes {
                    mode: Some(0o777),
                    ..Default::default()
                },
                None,
                &FuseSetattrOptions {
                    mutation: FuseMutationOptions {
                        ancestors: &target.ancestors,
                        ..Default::default()
                    },
                    expected: first.revision,
                }
            ))
            .unwrap_err()
            .starts_with("EAGAIN:")
        );
        assert_eq!(
            stat_fuse_path(&store.fuse(), b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .mode,
            0o100600
        );
        target.forget().unwrap();
    }
}
