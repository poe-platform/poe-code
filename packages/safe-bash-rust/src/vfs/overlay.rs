mod fuse;
pub use fuse::OverlayFuse;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::FuseBytesSource;
    use crate::shell::fixtures::{contents, seed_directory, seed_file};
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse::*;
    use crate::vfs::fuse_runtime::*;
    use crate::vfs::mount::{FuseMount, MountFuse};
    use std::sync::Arc;

    #[test]
    fn rename_cannot_separate_one_name_from_a_lower_hardlink_group() {
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/src/f", b"keep").unwrap();
        run_fuse_future(link_fuse_path(
            &lower.fuse(),
            b"/src/f",
            b"/peer",
            false,
            &Default::default(),
        ))
        .unwrap();
        let fs =
            OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
        for (path, error) in [
            ("/src/f", "ENOTSUP: rename cannot split a lower hardlink group"),
            ("/src", "ENOTSUP: overlay copy-up cannot split a lower hardlink group"),
        ] {
            assert_eq!(
                run_fuse_future(rename_fuse_path(
                    &fs,
                    (path).as_bytes(),
                    b"/out",
                    false,
                    &Default::default()
                ))
                .unwrap_err(),
                error
            );
            assert!(!stat_fuse_path(&fs, b"/out", &Default::default()).is_ok());
            assert_eq!(
                stat_fuse_path(
                    &fs,
                    b"/src/f",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .unwrap()
                .metadata
                .identity,
                stat_fuse_path(
                    &fs,
                    b"/peer",
                    &ResolveFusePathOptions {
                        follow_final: false,
                        ..Default::default()
                    }
                )
                .unwrap()
                .metadata
                .identity
            );
        }
    }

    #[test]
    fn copying_up_from_a_mount_rejects_writes_that_would_split_hard_links() {
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/f", b"original").unwrap();
        run_fuse_future(link_fuse_path(
            &lower.fuse(),
            b"/f",
            b"/alias",
            false,
            &Default::default(),
        ))
        .unwrap();
        let upper = Arc::new(MemoryVfs::new());
        let overlay = OverlayFuse::new(
            Arc::new(
                MountFuse::new(vec![FuseMount {
                    path: "/".into(),
                    core: Arc::new(lower.fuse()),
                    read_only: false,
                }])
                .unwrap(),
            ),
            Arc::new(upper.fuse()),
        )
        .unwrap();
        for result in [
            run_fuse_future(write_fuse_file(
                &overlay,
                b"/f",
                b"new",
                &Default::default(),
            )),
            run_fuse_future(write_fuse_file(
                &overlay,
                b"/f",
                b"+",
                &OpenFuseOutputOptions {
                    flag: FuseCreateFlag::Append,
                    ..Default::default()
                },
            )),
            run_fuse_future(setattr_fuse_path(
                &overlay,
                b"/f",
                &FuseAttributes {
                    mode: Some(0o600),
                    ..Default::default()
                },
                &Default::default(),
            ))
            .map(|_| ()),
        ] {
            assert_eq!(
                result.unwrap_err(),
                "ENOTSUP: overlay copy-up cannot split a lower hardlink group"
            );
        }
        assert!(!stat_fuse_path(&upper.fuse(), b"/f", &Default::default()).is_ok());
        assert_eq!(
            stat_fuse_path(&overlay, b"/f", &Default::default())
                .unwrap()
                .metadata
                .identity,
            stat_fuse_path(&overlay, b"/alias", &Default::default())
                .unwrap()
                .metadata
                .identity
        );
    }

    #[test]
    fn timestamp_copy_up_preserves_parents_and_rejects_unsafe_copies() {
        let lower = Arc::new(MemoryVfs::new());
        let upper = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/dir/file", b"hello").unwrap();
        seed_file(&lower, "/dir/private", b"secret").unwrap();
        seed_file(&lower, "/dir/linked", b"alias").unwrap();
        run_fuse_future(link_fuse_path(
            &lower.fuse(),
            b"/dir/linked",
            b"/alias",
            false,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/dir/private",
            &FuseAttributes {
                mode: Some(0o200),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(mkdir_fuse_path(
            &lower.fuse(),
            b"/dir/child",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/dir",
            &FuseAttributes {
                mode: Some(0o555),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let set = |p: &str| {
            run_fuse_future(setattr_fuse_path(
                &fs,
                (p).as_bytes(),
                &FuseAttributes {
                    atime_ns: Some(-1500000),
                    mtime_ns: Some(123750000),
                    ..Default::default()
                },
                &Default::default(),
            ))
        };
        assert!(set("/dir/child").unwrap_err().starts_with("EACCES:"));
        assert!(!stat_fuse_path(&upper.fuse(), b"/dir/child", &Default::default()).is_ok());
        assert_eq!(
            set("/dir/file").unwrap_err(),
            "EACCES: overlay access denied"
        );
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/dir",
            &FuseAttributes {
                mode: Some(0o751),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        assert!(set("/dir/private").unwrap_err().starts_with("EACCES:"));
        assert!(set("/dir/linked").unwrap_err().starts_with("ENOTSUP:"));
        assert!(
            !stat_fuse_path(&upper.fuse(), b"/dir/file", &Default::default()).is_ok()
                && !stat_fuse_path(&upper.fuse(), b"/dir/private", &Default::default()).is_ok()
                && !stat_fuse_path(&upper.fuse(), b"/dir/linked", &Default::default()).is_ok()
        );
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/dir",
            &FuseAttributes {
                atime_ns: Some(5000000),
                mtime_ns: Some(7000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let held_dir = resolve_fuse_path(&fs, b"/dir", &Default::default()).unwrap();
        let dir = &held_dir.entry.stat.metadata;
        set("/dir/file").unwrap();
        let after = stat_fuse_path(&fs, b"/dir", &Default::default())
            .unwrap()
            .metadata;
        assert_eq!(
            (after.mode, after.identity, after.atime_ms),
            (dir.mode, dir.identity.clone(), 5.0)
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/dir/file", &Default::default())
                .unwrap()
                .metadata
                .mtime_ms,
            123.75
        );
        assert_ne!(
            stat_fuse_path(&lower.fuse(), b"/dir/file", &Default::default())
                .unwrap()
                .metadata
                .mtime_ms,
            123.75
        );
    }

    #[test]
    fn chmod_copies_lower_metadata_and_leaves_unreadable_files_untouched() {
        let lower = Arc::new(MemoryVfs::new());
        let upper = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/private/f", b"x").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private",
            &FuseAttributes {
                mode: Some(0o700),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private/f",
            &FuseAttributes {
                atime_ns: Some(123000000),
                mtime_ns: Some(456000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private/f",
            &FuseAttributes {
                mode: Some(0o200),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        assert!(
            run_fuse_future(setattr_fuse_path(
                &fs,
                b"/private/f",
                &FuseAttributes {
                    mode: Some(0o600),
                    ..Default::default()
                },
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("EACCES:")
        );
        assert!(!stat_fuse_path(&upper.fuse(), b"/private", &Default::default()).is_ok());
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private/f",
            &FuseAttributes {
                mode: Some(0o400),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &fs,
            b"/private/f",
            &FuseAttributes {
                mode: Some(0o600),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let st = stat_fuse_path(&fs, b"/private/f", &Default::default())
            .unwrap()
            .metadata;
        assert_eq!(
            (st.mode & 0o777, st.atime_ms, st.mtime_ms),
            (0o600, 123.0, 456.0)
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/private", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o700
        );
        assert_eq!(
            stat_fuse_path(&lower.fuse(), b"/private/f", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o400
        );
    }

    #[test]
    fn copying_up_timestamps_updates_the_root_and_existing_parent_once() {
        let lower = Arc::new(MemoryVfs::new());
        let upper = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/pre/dir/file", b"x").unwrap();
        run_fuse_future(mkdir_fuse_path(
            &upper.fuse(),
            b"/pre",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        for path in ["/", "/pre"] {
            run_fuse_future(setattr_fuse_path(
                &upper.fuse(),
                (path).as_bytes(),
                &FuseAttributes {
                    mtime_ns: Some(-1000000),
                    ..Default::default()
                },
                &Default::default(),
            ))
            .unwrap();
        }
        run_fuse_future(setattr_fuse_path(
            &fs,
            b"/pre/dir/file",
            &FuseAttributes {
                atime_ns: Some(10000000),
                mtime_ns: Some(20000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        for path in ["/", "/pre"] {
            assert!(
                stat_fuse_path(&fs, (path).as_bytes(), &Default::default())
                    .unwrap()
                    .metadata
                    .mtime_ms
                    > 0.0,
                "{path}"
            );
            run_fuse_future(setattr_fuse_path(
                &upper.fuse(),
                (path).as_bytes(),
                &FuseAttributes {
                    mtime_ns: Some(-1000000),
                    ..Default::default()
                },
                &Default::default(),
            ))
            .unwrap();
        }
        run_fuse_future(setattr_fuse_path(
            &fs,
            b"/pre/dir/file",
            &FuseAttributes {
                mtime_ns: Some(30000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        for path in ["/", "/pre"] {
            assert_eq!(
                stat_fuse_path(&fs, (path).as_bytes(), &Default::default())
                    .unwrap()
                    .metadata
                    .mtime_ms,
                -1.0,
                "{path}"
            );
        }
    }

    #[test]
    fn direct_reads_through_a_confirmed_lower_link_use_the_visible_file_and_directory() {
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/dir/file", b"lower").unwrap();
        run_fuse_future(symlink_fuse_path(
            &lower.fuse(),
            b"dir",
            b"/alias",
            &Default::default(),
        ))
        .unwrap();
        let fs =
            OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/dir/file",
            b"upper",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/dir/new",
            b"new",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/alias/file", &Default::default())).unwrap(),
            b"upper"
        );
        assert_eq!(
            read_fuse_directory(&fs, b"/alias", &Default::default())
                .map(|entries| entries
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect::<Vec<_>>())
                .unwrap(),
            [b"file".to_vec(), b"new".to_vec()]
        );
    }

    #[test]
    fn directory_scope_preserves_owned_copy_up_but_not_external_layer_replacements() {
        let lower = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &lower.fuse(),
            b"/a/b",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let upper = Arc::new(MemoryVfs::new());
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let held_a = resolve_fuse_path(&fs, b"/a", &Default::default()).unwrap();
        let a = held_a.entry.stat.metadata.identity.clone();
        let held_b = resolve_fuse_path(&fs, b"/a/b", &Default::default()).unwrap();
        let b = held_b.entry.stat.metadata.identity.clone();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/a/b/new",
            b"data",
            &OpenFuseOutputOptions {
                flag: FuseCreateFlag::WriteExclusive,
                mode: Some(0o600),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            stat_fuse_path(&fs, b"/a", &Default::default())
                .unwrap()
                .metadata
                .identity,
            a
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/a/b", &Default::default())
                .unwrap()
                .metadata
                .identity,
            b
        );
        run_fuse_future(remove_fuse_path(
            &upper.fuse(),
            b"/a",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(mkdir_fuse_path(
            &upper.fuse(),
            b"/a/b",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let held_replacement = resolve_fuse_path(&fs, b"/a", &Default::default()).unwrap();
        let replacement = held_replacement.entry.stat.metadata.identity.clone();
        assert_ne!(replacement, a);
        assert_ne!(
            stat_fuse_path(&fs, b"/a/b", &Default::default())
                .unwrap()
                .metadata
                .identity,
            b
        );
        run_fuse_future(remove_fuse_path(
            &lower.fuse(),
            b"/a",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        assert_ne!(
            stat_fuse_path(&fs, b"/a", &Default::default())
                .unwrap()
                .metadata
                .identity,
            replacement
        );
    }

    #[test]
    fn writing_overlay_files_preserves_lower_modes_and_access_times() {
        let lower = Arc::new(MemoryVfs::new());
        let upper = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/private/old", b"old").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private",
            &FuseAttributes {
                mode: Some(0o710),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private",
            &FuseAttributes {
                atime_ns: Some(10000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private/old",
            &FuseAttributes {
                mode: Some(0o600),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private/old",
            &FuseAttributes {
                atime_ns: Some(20000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/private/new",
            b"new",
            &Default::default(),
        ))
        .unwrap();
        let parent = stat_fuse_path(&fs, b"/private", &Default::default())
            .unwrap()
            .metadata;
        assert_eq!((parent.mode & 0o777, parent.atime_ms), (0o710, 10.0));
        run_fuse_future(setattr_fuse_path(
            &upper.fuse(),
            b"/",
            &FuseAttributes {
                mtime_ns: Some(-1000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/private/old",
            b"replacement",
            &Default::default(),
        ))
        .unwrap();
        let file = stat_fuse_path(&fs, b"/private/old", &Default::default())
            .unwrap()
            .metadata;
        assert_eq!((file.mode & 0o777, file.atime_ms), (0o600, 20.0));
        assert!(
            stat_fuse_path(&upper.fuse(), b"/", &Default::default())
                .unwrap()
                .metadata
                .mtime_ms
                > 0.0
        );
        run_fuse_future(setattr_fuse_path(
            &upper.fuse(),
            b"/",
            &FuseAttributes {
                mtime_ns: Some(-1000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/private/old",
            b"second",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            stat_fuse_path(&upper.fuse(), b"/", &Default::default())
                .unwrap()
                .metadata
                .mtime_ms,
            -1.0
        );
        assert_eq!(contents(&lower, "/private/old").unwrap(), b"old");
    }

    #[test]
    fn failed_append_does_not_publish_or_read_the_lower_file() {
        let lower = Arc::new(MemoryVfs::new());
        let upper = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/d/f", b"old").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/d/f",
            &FuseAttributes {
                atime_ns: Some(100000000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        upper.set_max_total_bytes(4);
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        assert!(
            run_fuse_future(write_fuse_file(
                &fs,
                b"/d/f",
                b"!!",
                &OpenFuseOutputOptions {
                    flag: FuseCreateFlag::Append,
                    ..Default::default()
                }
            ))
            .unwrap_err()
            .starts_with("ENOSPC:")
        );
        assert!(!stat_fuse_path(&upper.fuse(), b"/d", &Default::default()).is_ok());
        assert_eq!(
            stat_fuse_path(&lower.fuse(), b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .atime_ms,
            100.0
        );
        run_fuse_future(write_fuse_file(
            &fs,
            b"/d/f",
            b"!",
            &OpenFuseOutputOptions {
                flag: FuseCreateFlag::Append,
                ..Default::default()
            },
        ))
        .unwrap();
        assert!(
            run_fuse_future(write_fuse_file(
                &fs,
                b"/d/f",
                b"?",
                &OpenFuseOutputOptions {
                    flag: FuseCreateFlag::Append,
                    ..Default::default()
                }
            ))
            .unwrap_err()
            .starts_with("ENOSPC:")
        );
        assert_eq!(
            stat_fuse_path(&upper.fuse(), b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .atime_ms,
            100.0
        );
        assert_eq!(contents(&upper, "/d/f").unwrap(), b"old!");
    }

    #[test]
    fn exclusive_copy_creation_keeps_lower_entries_and_copies_parent_modes() {
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/private/old", b"lower").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private",
            &FuseAttributes {
                mode: Some(0o710),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let upper = Arc::new(MemoryVfs::new());
        let overlay = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        assert!(
            run_fuse_future(write_fuse_file(
                &overlay,
                b"/private/old",
                b"no",
                &OpenFuseOutputOptions {
                    flag: FuseCreateFlag::WriteExclusive,
                    mode: Some(0o600),
                    ..Default::default()
                }
            ))
            .unwrap_err()
            .starts_with("EEXIST")
        );
        run_fuse_future(write_fuse_file(
            &overlay,
            b"/private/new",
            b"new",
            &OpenFuseOutputOptions {
                flag: FuseCreateFlag::WriteExclusive,
                mode: Some(0o640),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            stat_fuse_path(&upper.fuse(), b"/private", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o710
        );
        assert_eq!(
            stat_fuse_path(&upper.fuse(), b"/private/new", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o640
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &overlay,
                b"/private/old",
                &Default::default()
            ))
            .unwrap(),
            b"lower"
        );
        assert!(!stat_fuse_path(&lower.fuse(), b"/private/new", &Default::default()).is_ok());
    }

    #[test]
    fn overlay_isolates_upper_writes_and_tracks_whiteouts() {
        let lower = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &lower.fuse(),
            b"/app",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        seed_file(&lower, "/app/base.txt", b"original").unwrap();
        seed_file(&lower, "/app/keep.txt", b"unchanged").unwrap();

        let upper = Arc::new(MemoryVfs::new());
        let overlay = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();

        run_fuse_future(write_fuse_file(
            &overlay,
            b"/app/base.txt",
            b"modified",
            &Default::default(),
        ))
        .unwrap();
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &overlay,
                b"/app/base.txt",
                &Default::default()
            ))
            .unwrap(),
            b"modified"
        );
        assert_eq!(contents(&lower, "/app/base.txt").unwrap(), b"original");

        run_fuse_future(remove_fuse_path(
            &overlay,
            b"/app/keep.txt",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        assert!(!stat_fuse_path(&overlay, b"/app/keep.txt", &Default::default()).is_ok());
        assert!(stat_fuse_path(&lower.fuse(), b"/app/keep.txt", &Default::default()).is_ok());
    }

    #[test]
    fn symlink_copies_only_existing_lower_parents_and_preserves_collisions() {
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/private/shared/taken", b"keep").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private",
            &FuseAttributes {
                mode: Some(0o700),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &lower.fuse(),
            b"/private/shared/taken",
            b"/private/shared/old",
            &Default::default(),
        ))
        .unwrap();
        let upper = Arc::new(MemoryVfs::new());
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        assert!(
            run_fuse_future(symlink_fuse_path(
                &fs,
                b"x",
                b"/missing/x",
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("ENOENT:")
        );
        assert!(
            run_fuse_future(symlink_fuse_path(
                &fs,
                b"x",
                b"/private/shared/taken",
                &Default::default()
            ))
            .unwrap_err()
            .starts_with("EEXIST:")
        );
        assert!(!stat_fuse_path(&upper.fuse(), b"/missing", &Default::default()).is_ok());
        assert!(!stat_fuse_path(&upper.fuse(), b"/private", &Default::default()).is_ok());
        run_fuse_future(rename_fuse_path(
            &fs,
            b"/private/shared/old",
            b"/moved",
            false,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(symlink_fuse_path(
            &fs,
            b"taken",
            b"/private/shared/link",
            &Default::default(),
        ))
        .unwrap();
        let mut link = resolve_fuse_path(
            &fs,
            b"/private/shared/link",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(
            fs.readlink(link.entry.ino, &Default::default()).unwrap(),
            b"taken"
        );
        link.forget().unwrap();
        assert_eq!(
            stat_fuse_path(&upper.fuse(), b"/private", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o700
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs,
                b"/private/shared/taken",
                &Default::default()
            ))
            .unwrap(),
            b"keep"
        );
    }

    #[test]
    fn mkdir_copies_parent_modes_without_exposing_private_ancestors() {
        let lower = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &lower.fuse(),
            b"/private/shared",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private",
            &FuseAttributes {
                mode: Some(0o700),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private/shared",
            &FuseAttributes {
                mode: Some(0o750),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let overlay =
            OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap();
        run_fuse_future(mkdir_fuse_path(
            &overlay,
            b"/private/shared/new",
            &FuseMkdirPathOptions {
                mode: Some(0o711),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            stat_fuse_path(&overlay, b"/private", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o700
        );
        assert_eq!(
            stat_fuse_path(&overlay, b"/private/shared", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o750
        );
        assert_eq!(
            stat_fuse_path(&overlay, b"/private/shared/new", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o711
        );
        assert!(
            !stat_fuse_path(&lower.fuse(), b"/private/shared/new", &Default::default()).is_ok()
        );
    }

    #[test]
    fn removing_one_overlay_entry_respects_children_in_both_layers() {
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/dir/lower", b"keep").unwrap();
        let upper = Arc::new(MemoryVfs::new());
        seed_file(&upper, "/dir/upper", b"keep").unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        assert!(
            run_fuse_future(rmdir_fuse_path(&fs, b"/dir", None, &Default::default()))
                .unwrap_err()
                .starts_with("ENOTEMPTY")
        );
        run_fuse_future(remove_fuse_path(&fs, b"/dir/upper", &Default::default())).unwrap();
        assert!(
            run_fuse_future(rmdir_fuse_path(&fs, b"/dir", None, &Default::default()))
                .unwrap_err()
                .starts_with("ENOTEMPTY")
        );
        run_fuse_future(remove_fuse_path(&fs, b"/dir/lower", &Default::default())).unwrap();
        run_fuse_future(rmdir_fuse_path(&fs, b"/dir", None, &Default::default())).unwrap();
        assert!(!stat_fuse_path(&fs, b"/dir", &Default::default()).is_ok());
        assert!(!stat_fuse_path(&upper.fuse(), b"/dir", &Default::default()).is_ok());
        assert_eq!(contents(&lower, "/dir/lower").unwrap(), b"keep");
    }

    #[test]
    fn listing_an_upper_directory_cannot_disclose_unreadable_lower_names() {
        let lower = Arc::new(MemoryVfs::new());
        seed_file(&lower, "/private/secret", b"data").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/private",
            &FuseAttributes {
                mode: Some(0o100),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let upper = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &upper.fuse(),
            b"/private",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        let overlay = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        assert!(
            read_fuse_directory(&overlay, b"/private", &Default::default())
                .map(|entries| entries
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect::<Vec<_>>())
                .unwrap_err()
                .starts_with("EACCES")
        );
    }

    #[test]
    fn overlay_recreating_deleted_lower_file_clears_whiteout() {
        let lower = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &lower.fuse(),
            b"/cfg",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        seed_file(&lower, "/cfg/item.conf", b"v1").unwrap();

        let upper = Arc::new(MemoryVfs::new());
        let overlay = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();

        run_fuse_future(remove_fuse_path(
            &overlay,
            b"/cfg/item.conf",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        assert!(!stat_fuse_path(&overlay, b"/cfg/item.conf", &Default::default()).is_ok());

        run_fuse_future(write_fuse_file(
            &overlay,
            b"/cfg/item.conf",
            b"v2",
            &Default::default(),
        ))
        .unwrap();
        assert!(stat_fuse_path(&overlay, b"/cfg/item.conf", &Default::default()).is_ok());
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &overlay,
                b"/cfg/item.conf",
                &Default::default()
            ))
            .unwrap(),
            b"v2"
        );
        assert_eq!(contents(&lower, "/cfg/item.conf").unwrap(), b"v1");
    }

    #[test]
    fn overlay_merges_directory_listings_and_hides_whiteouts() {
        let lower = Arc::new(MemoryVfs::new());
        run_fuse_future(mkdir_fuse_path(
            &lower.fuse(),
            b"/dir",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        seed_file(&lower, "/dir/a.txt", b"a").unwrap();
        seed_file(&lower, "/dir/b.txt", b"b").unwrap();

        let upper = Arc::new(MemoryVfs::new());
        let overlay = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        run_fuse_future(write_fuse_file(
            &overlay,
            b"/dir/c.txt",
            b"c",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(remove_fuse_path(
            &overlay,
            b"/dir/a.txt",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();

        let mut entries = read_fuse_directory(&overlay, b"/dir", &Default::default())
            .map(|entries| {
                entries
                    .into_iter()
                    .map(|entry| entry.name)
                    .collect::<Vec<_>>()
            })
            .unwrap();
        entries.sort();
        assert_eq!(entries, vec![b"b.txt".to_vec(), b"c.txt".to_vec()]);
    }
    #[test]
    fn deferred_symlink_rechecks_the_overlay_entry_across_copy_up() {
        for upper_file in [false, true] {
            let lower = MemoryVfs::new();
            let upper = MemoryVfs::new();
            let backing = if upper_file { &upper } else { &lower };
            seed_file(backing, "/dir/file", b"old").unwrap();
            run_fuse_future(link_fuse_path(
                &backing.fuse(),
                b"/dir/file",
                b"/alias",
                false,
                &Default::default(),
            ))
            .unwrap();
            let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
            let mut target =
                resolve_fuse_publication_target(&fs, b"/dir/file", &Default::default()).unwrap();
            let options = FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.expected_revision().unwrap(),
                ..Default::default()
            };
            run_fuse_future(write_fuse_file(
                &fs,
                b"/dir/later",
                b"new",
                &Default::default(),
            ))
            .unwrap();
            let published = run_fuse_future(fs.publish_symlink(
                target.parent,
                &target.name,
                b"later",
                &options,
            ))
            .unwrap();
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs, b"/alias", &Default::default())).unwrap(),
                b"old"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs, b"/dir/file", &Default::default())).unwrap(),
                b"new"
            );
            assert!(
                run_fuse_future(fs.publish_symlink(
                    target.parent,
                    &target.name,
                    b"alias",
                    &options
                ))
                .is_err()
            );
            assert_eq!(
                fs.readlink(published.ino, &Default::default()).unwrap(),
                b"later"
            );
            fs.forget(published.ino, 1).unwrap();
            target.forget().unwrap();
        }
    }

    #[test]
    fn conditional_publications_respect_the_merged_namespace_and_file_version() {
        let lower = MemoryVfs::new();
        seed_file(&lower, "/docs/page", b"source").unwrap();
        seed_file(&lower, "/docs/result", b"prior").unwrap();
        run_fuse_future(symlink_fuse_path(
            &lower.fuse(),
            b"/docs/page",
            b"/docs/link",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(link_fuse_path(
            &lower.fuse(),
            b"/docs/page",
            b"/docs/alias",
            false,
            &Default::default(),
        ))
        .unwrap();
        let upper = MemoryVfs::new();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let page = resolve_fuse_path(&fs, b"/docs/page", &Default::default()).unwrap();
        let alias =
            resolve_fuse_publication_target(&fs, b"/docs/alias", &Default::default()).unwrap();
        assert_eq!(
            fs.same_inode(
                page.entry.ino,
                alias.entry.as_ref().unwrap().ino,
                &Default::default()
            )
            .unwrap(),
            Some(true)
        );
        let link = resolve_fuse_publication_target(
            &fs,
            b"/docs/link",
            &ResolveFusePathOptions {
                follow_final: false,
                ..Default::default()
            },
        )
        .unwrap();
        let error = run_fuse_future(fs.publish(
            link.parent,
            &link.name,
            Box::new(FuseBytesSource::new(b"PDF")),
            &FusePublicationOptions {
                expected: link.expected_revision().unwrap(),
                preserve_identity: true,
                ..Default::default()
            },
        ))
        .err()
        .unwrap();
        assert_eq!(error, "EINVAL: invalid publication target kind");
        assert!(stat_fuse_path(&upper.fuse(), b"/docs", &Default::default()).is_err());
        let observed = [alias.entry_binding().unwrap()];
        run_fuse_future(remove_fuse_path(&fs, b"/docs/alias", &Default::default())).unwrap();
        let new = resolve_fuse_publication_target(&fs, b"/docs/new", &Default::default()).unwrap();
        assert!(
            run_fuse_future(fs.publish(
                new.parent,
                &new.name,
                Box::new(FuseBytesSource::new(b"PDF")),
                &FusePublicationOptions {
                    mutation: FuseMutationOptions {
                        entries: &observed,
                        ancestors: &new.ancestors,
                        ..Default::default()
                    },
                    ..Default::default()
                }
            ))
            .err()
            .unwrap()
            .starts_with("EAGAIN:")
        );
        let target =
            resolve_fuse_publication_target(&fs, b"/docs/result", &Default::default()).unwrap();
        let first = run_fuse_future(fs.publish(
            target.parent,
            &target.name,
            Box::new(FuseBytesSource::new(b"PDF")),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.expected_revision().unwrap(),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(contents(&lower, "/docs/result").unwrap(), b"prior");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/docs/result", &Default::default())).unwrap(),
            b"PDF"
        );
        run_fuse_future(write_fuse_file(
            &fs,
            b"/docs/result",
            b"newer",
            &Default::default(),
        ))
        .unwrap();
        assert!(
            run_fuse_future(fs.unlink(
                target.parent,
                &target.name,
                &FuseRemoveOptions {
                    expected: first.entry.stat.revision.clone(),
                    ..Default::default()
                }
            ))
            .unwrap_err()
            .starts_with("EAGAIN:")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/docs/result", &Default::default())).unwrap(),
            b"newer"
        );
        fs.forget(first.entry.ino, 1).unwrap();
        let target =
            resolve_fuse_publication_target(&fs, b"/docs/result", &Default::default()).unwrap();
        let second = run_fuse_future(fs.publish(
            target.parent,
            &target.name,
            Box::new(FuseBytesSource::new(b"PDF")),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.expected_revision().unwrap(),
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(fs.unlink(
            target.parent,
            &target.name,
            &FuseRemoveOptions {
                expected: second.entry.stat.revision.clone(),
                ..Default::default()
            },
        ))
        .unwrap();
        assert!(stat_fuse_path(&fs, b"/docs/result", &Default::default()).is_err());
        assert_eq!(contents(&lower, "/docs/result").unwrap(), b"prior");
        fs.forget(second.entry.ino, 1).unwrap();
    }

    #[test]
    fn installing_an_entry_detaches_aliases_in_both_layers() {
        let lower = MemoryVfs::new();
        seed_file(&lower, "/dir/archive", b"old").unwrap();
        run_fuse_future(link_fuse_path(
            &lower.fuse(),
            b"/dir/archive",
            b"/alias",
            false,
            &Default::default(),
        ))
        .unwrap();
        let upper = MemoryVfs::new();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let target =
            resolve_fuse_publication_target(&fs, b"/dir/archive", &Default::default()).unwrap();
        let first = run_fuse_future(fs.publish(
            target.parent,
            &target.name,
            Box::new(FuseBytesSource::new(b"first")),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.expected_revision().unwrap(),
                mode: Some(0o600),
                atime_ns: Some(-500_000_000),
                mtime_ns: Some(1_000_000_000),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            (
                first.entry.stat.metadata.atime_ms,
                first.entry.stat.metadata.mtime_ms
            ),
            (-500., 1000.)
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/alias", &Default::default())).unwrap(),
            b"old"
        );
        assert_eq!(contents(&lower, "/dir/archive").unwrap(), b"old");
        run_fuse_future(link_fuse_path(
            &upper.fuse(),
            b"/dir/archive",
            b"/second-alias",
            false,
            &Default::default(),
        ))
        .unwrap();
        assert!(
            run_fuse_future(fs.publish(
                target.parent,
                &target.name,
                Box::new(FuseBytesSource::new(b"stale")),
                &FusePublicationOptions {
                    expected: first.entry.stat.revision.clone(),
                    mode: Some(0o644),
                    ..Default::default()
                }
            ))
            .is_err()
        );
        fs.forget(first.entry.ino, 1).unwrap();
        let target =
            resolve_fuse_publication_target(&fs, b"/dir/archive", &Default::default()).unwrap();
        let second = run_fuse_future(fs.publish(
            target.parent,
            &target.name,
            Box::new(FuseBytesSource::new(b"second")),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.expected_revision().unwrap(),
                mode: Some(0o640),
                atime_ns: Some(1_500_000_000),
                mtime_ns: Some(2_500_000_000),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            (
                second.entry.stat.metadata.atime_ms,
                second.entry.stat.metadata.mtime_ms
            ),
            (1500., 2500.)
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/second-alias", &Default::default())
                .unwrap()
                .metadata
                .mtime_ms,
            1000.
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/second-alias", &Default::default())).unwrap(),
            b"first"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/dir/archive", &Default::default())).unwrap(),
            b"second"
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/dir/archive", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o7777,
            0o640
        );
        fs.forget(second.entry.ino, 1).unwrap();
    }

    #[test]
    fn conditional_edits_copy_up_once_and_reject_changed_or_replaced_files() {
        let lower = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_file(&lower, "/d/f", b"base").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/d/f",
            &FuseAttributes {
                atime_ns: Some(42_000_000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let base = resolve_fuse_publication_target(&fs, b"/d/f", &Default::default()).unwrap();
        let copied = run_fuse_future(fs.publish(
            base.parent,
            &base.name,
            Box::new(FuseBytesSource::new(b"copy")),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &base.ancestors,
                    ..Default::default()
                },
                expected: base.expected_revision().unwrap(),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(contents(&lower, "/d/f").unwrap(), b"base");
        let before = &base.entry.as_ref().unwrap().stat.metadata;
        let copy = &copied.entry.stat.metadata;
        assert_ne!(before.identity, copy.identity);
        assert_ne!(before.atime_ms, copy.atime_ms);
        assert!(
            run_fuse_future(fs.publish(
                base.parent,
                &base.name,
                Box::new(FuseBytesSource::new(b"stale")),
                &FusePublicationOptions {
                    expected: base.expected_revision().unwrap(),
                    ..Default::default()
                }
            ))
            .is_err()
        );
        assert!(
            run_fuse_future(fs.publish(
                base.parent,
                &base.name,
                Box::new(FuseBytesSource::new(b"stale")),
                &FusePublicationOptions {
                    mutation: FuseMutationOptions {
                        entries: &[base.entry_binding().unwrap()],
                        ..Default::default()
                    },
                    expected: copied.entry.stat.revision.clone(),
                    preserve_identity: true,
                    ..Default::default()
                }
            ))
            .is_err()
        );
        let mut held = run_fuse_future(open_fuse_file(
            &fs,
            b"/d/f",
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let edited = run_fuse_future(fs.publish(
            base.parent,
            &base.name,
            Box::new(FuseBytesSource::new(b"new")),
            &FusePublicationOptions {
                expected: copied.entry.stat.revision.clone(),
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            fs.read(held.path.entry.ino, held.fh, 0, 16, &Default::default())
                .unwrap(),
            b"copy"
        );
        let replaced = run_fuse_future(fs.publish(
            base.parent,
            &base.name,
            Box::new(FuseBytesSource::new(b"in place")),
            &FusePublicationOptions {
                expected: edited.entry.stat.revision.clone(),
                preserve_identity: true,
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            stat_fuse_path(&fs, b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .identity,
            edited.entry.stat.metadata.identity
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/d/f", &Default::default())).unwrap(),
            b"in place"
        );
        held.release(&Default::default()).unwrap();
        for ino in [copied.entry.ino, edited.entry.ino, replaced.entry.ino] {
            fs.forget(ino, 1).unwrap();
        }
    }
    #[test]
    fn guarded_removal_and_rename_validate_before_hiding_their_own_bindings() {
        for high in [false, true] {
            for rename in [false, true] {
                let lower = MemoryVfs::new();
                let upper = MemoryVfs::new();
                seed_file(if high { &upper } else { &lower }, "/file", b"source").unwrap();
                let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
                let source = resolve_fuse_publication_target(&fs, b"/file", &Default::default()).unwrap();
                let entries = [source.entry_binding().unwrap()];
                let mutation = FuseMutationOptions { entries: &entries, ancestors: &source.ancestors, ..Default::default() };
                if rename {
                    run_fuse_future(fs.rename(source.parent, &source.name, fs.root(), b"moved",
                        &FuseRenameOptions { mutation, ..Default::default() })).unwrap();
                    assert_eq!(run_fuse_future(read_fuse_file(&fs, b"/moved", &Default::default())).unwrap(), b"source");
                } else {
                    run_fuse_future(fs.unlink(source.parent, &source.name,
                        &FuseRemoveOptions { mutation, expected: source.expected_revision().unwrap(), ..Default::default() })).unwrap();
                }
                assert!(stat_fuse_path(&fs, b"/file", &Default::default()).is_err());
                if !high { assert_eq!(contents(&lower, "/file").unwrap(), b"source"); }
            }
        }
    }

    #[test]
    fn directory_guards_track_their_layers_and_whiteouts_without_unrelated_changes() {
        let lower = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_file(&lower, "/source/file", b"source").unwrap();
        seed_directory(&upper, "/source").unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let source = resolve_fuse_publication_target(&fs, b"/source", &Default::default()).unwrap();
        let entries = [source.entry_binding().unwrap()];
        let guards = FuseMutationOptions { entries: &entries, ..Default::default() };
        run_fuse_future(mkdir_fuse_path(&fs, b"/other", &Default::default())).unwrap();
        fs.check_entries(&guards).unwrap();
        seed_file(&lower, "/source/added", b"added").unwrap();
        assert!(fs.check_entries(&guards).unwrap_err().starts_with("EAGAIN:"));
        let refreshed = resolve_fuse_publication_target(&fs, b"/source", &Default::default()).unwrap();
        let entries = [refreshed.entry_binding().unwrap()];
        run_fuse_future(remove_fuse_path(&fs, b"/source/file", &Default::default())).unwrap();
        assert!(fs.check_entries(&FuseMutationOptions { entries: &entries, ..Default::default() })
            .unwrap_err().starts_with("EAGAIN:"));
        assert_eq!(contents(&lower, "/source/file").unwrap(), b"source");
    }

    #[test]
    fn entry_guards_accept_visible_upper_lower_and_absent_bindings() {
        for high in [false, true] {
            let lower = MemoryVfs::new();
            let upper = MemoryVfs::new();
            seed_file(if high { &upper } else { &lower }, "/source/file", b"source").unwrap();
            seed_directory(&lower, "/out").unwrap();
            let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
            let source = resolve_fuse_publication_target(&fs, b"/source/file", &Default::default()).unwrap();
            let target = resolve_fuse_publication_target(&fs, b"/out/file", &Default::default()).unwrap();
            let entries = [source.entry_binding().unwrap(), target.entry_binding().unwrap()];
            let mut ancestors = source.ancestors.clone();
            ancestors.extend_from_slice(&target.ancestors);
            let mutation = FuseMutationOptions { entries: &entries, ancestors: &ancestors, ..Default::default() };
            fs.check_entries(&mutation).unwrap();
            let published = run_fuse_future(fs.publish(target.parent, &target.name,
                Box::new(FuseBytesSource::new(b"published")),
                &FusePublicationOptions { mutation, ..Default::default() })).unwrap();
            fs.forget(published.entry.ino, 1).unwrap();
            assert_eq!(contents(&upper, "/out/file").unwrap(), b"published");
            assert_eq!(contents(if high { &upper } else { &lower }, "/source/file").unwrap(), b"source");
        }
    }

    #[test]
    fn publication_rechecks_entry_guards_after_the_producer_and_rolls_back_parents() {
        for change in ["lower", "upper", "whiteout", "absent"] {
            let lower = MemoryVfs::new();
            let upper = MemoryVfs::new();
            seed_file(&lower, "/source/file", b"source").unwrap();
            seed_directory(&lower, "/out").unwrap();
            let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
            let source = resolve_fuse_publication_target(&fs, b"/source/file", &Default::default()).unwrap();
            let target = resolve_fuse_publication_target(&fs, b"/out/file", &Default::default()).unwrap();
            let mut ancestors = source.ancestors[..source.ancestors.len() - 1].to_vec();
            ancestors.extend_from_slice(&target.ancestors);
            if change == "absent" {
                run_fuse_future(remove_fuse_path(&fs, b"/source/file", &Default::default())).unwrap();
            }
            let entries = [FuseEntryBinding {
                parent: source.parent, name: source.name.clone(),
                expected: if change == "absent" { None } else { source.expected_revision().unwrap() },
            }];
            let error = run_fuse_future(fs.publish(target.parent, &target.name,
                Box::new(StagedMetadata { bytes: Some(b"published"), close: Some(|| {
                    match change {
                        "lower" => seed_file(&lower, "/source/file", b"changed"),
                        "upper" => seed_file(&upper, "/source/file", b"changed"),
                        "whiteout" => run_fuse_future(remove_fuse_path(&fs, b"/source/file", &Default::default())),
                        "absent" => run_fuse_future(write_fuse_file(&fs, b"/source/file", b"changed", &Default::default())),
                        _ => unreachable!(),
                    }
                }) }),
                &FusePublicationOptions {
                    mutation: FuseMutationOptions { entries: &entries, ancestors: &ancestors, ..Default::default() },
                    ..Default::default()
                })).err().unwrap();
            assert!(error.starts_with("EAGAIN:"), "{change}: {error}");
            assert!(stat_fuse_path(&upper.fuse(), b"/out", &Default::default()).is_err(), "{change}");
            assert_eq!(contents(&lower, "/source/file").unwrap(), if change == "lower" { b"changed".as_slice() } else { b"source".as_slice() });
        }
    }

    #[test]
    fn publication_removes_guarded_upper_and_lower_companions_together() {
        for change_source in [false, true] {
            let lower = MemoryVfs::new();
            let upper = MemoryVfs::new();
            seed_file(&lower, "/src/lower", b"lower").unwrap();
            seed_file(&lower, "/src/upper", b"under").unwrap();
            seed_file(&upper, "/src/upper", b"upper").unwrap();
            seed_file(&lower, "/out/result", b"old").unwrap();
            let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
            let source = resolve_fuse_publication_target(&fs, b"/src/lower", &Default::default()).unwrap();
            let other = resolve_fuse_publication_target(&fs, b"/src/upper", &Default::default()).unwrap();
            let dest = resolve_fuse_publication_target(&fs, b"/out/result", &Default::default()).unwrap();
            let remove = [source.entry_binding().unwrap(), other.entry_binding().unwrap()];
            let mut ancestors = dest.ancestors.clone();
            ancestors.extend_from_slice(&source.ancestors);
            ancestors.extend_from_slice(&other.ancestors);
            let result = run_fuse_future(fs.publish(dest.parent, &dest.name,
                Box::new(StagedMetadata { bytes: Some(b"new"), close: Some(|| {
                    if change_source { seed_file(&lower, "/src/lower", b"changed")?; }
                    Ok(())
                }) }),
                &FusePublicationOptions {
                    mutation: FuseMutationOptions { ancestors: &ancestors, ..Default::default() },
                    expected: dest.expected_revision().unwrap(), remove: &remove, ..Default::default()
                },
            ));
            let read = |name: &[u8]| run_fuse_future(read_fuse_file(&fs, name, &Default::default()));
            if change_source {
                assert!(result.err().unwrap().starts_with("EAGAIN:"));
                assert_eq!(read(b"/src/lower").unwrap(), b"changed");
                assert_eq!(read(b"/src/upper").unwrap(), b"upper");
                assert_eq!(read(b"/out/result").unwrap(), b"old");
                assert!(stat_fuse_path(&upper.fuse(), b"/out", &Default::default()).is_err());
            } else {
                fs.forget(result.unwrap().entry.ino, 1).unwrap();
                assert_eq!(read(b"/out/result").unwrap(), b"new");
                assert!(read(b"/src/lower").unwrap_err().starts_with("ENOENT:"));
                assert!(read(b"/src/upper").unwrap_err().starts_with("ENOENT:"));
                assert_eq!(contents(&lower, "/src/lower").unwrap(), b"lower");
                assert_eq!(contents(&lower, "/src/upper").unwrap(), b"under");
                assert!(stat_fuse_path(&upper.fuse(), b"/src/upper", &Default::default()).is_err());
            }
        }
    }

    struct StagedMetadata<'a, F> {
        bytes: Option<&'a [u8]>,
        close: Option<F>,
    }

    impl<F: FnOnce() -> Result<(), String>> FuseByteSource for StagedMetadata<'_, F> {
        fn poll_next(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Option<Result<Vec<u8>, String>>> {
            std::task::Poll::Ready(self.bytes.take().map(|bytes| Ok(bytes.to_vec())))
        }

        fn poll_close(
            &mut self,
            _: &mut std::task::Context<'_>,
        ) -> std::task::Poll<Result<(), String>> {
            std::task::Poll::Ready(self.close.take().map_or(Ok(()), |close| close()))
        }
    }

    #[test]
    fn replacing_a_lower_file_checks_logical_upper_bytes_after_the_source_closes() {
        let lower = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_file(&lower, "/d/f", b"ab").unwrap();
        upper.set_max_total_bytes(2);
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let mut target = resolve_fuse_publication_target(&fs, b"/d/f", &Default::default()).unwrap();
        let result = run_fuse_future(fs.publish(
            target.parent, &target.name,
            Box::new(StagedMetadata { bytes: Some(b"ab"), close: Some(|| seed_file(&upper, "/other", b"x")) }),
            &FusePublicationOptions {
                expected: target.expected_revision().unwrap(),
                mutation: FuseMutationOptions { ancestors: &target.ancestors, ..Default::default() },
                ..Default::default()
            },
        ));
        assert!(result.err().unwrap().starts_with("ENOSPC:"));
        target.forget().unwrap();
        assert_eq!(contents(&upper, "/other").unwrap(), b"x");
        assert_eq!(contents(&lower, "/d/f").unwrap(), b"ab");
        assert!(stat_fuse_path(&upper.fuse(), b"/d/f", &Default::default()).is_err());
    }

    #[test]
    fn overlay_metadata_publication_charges_staged_bytes_and_releases_on_refusal() {
        let lower = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_file(&lower, "/d/f", b"ab").unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let target = resolve_fuse_publication_target(&fs, b"/d/f", &Default::default()).unwrap();
        let original = target.entry.as_ref().unwrap().stat.metadata.clone();
        let options = FusePublicationOptions {
            mutation: FuseMutationOptions {
                ancestors: &target.ancestors,
                ..Default::default()
            },
            expected: target.expected_revision().unwrap(),
            mode: Some(0o700),
            preserve_identity: true,
            ..Default::default()
        };
        for (bytes, file_bytes, code) in [(1, 2, "ENOSPC"), (2, 1, "EFBIG")] {
            upper.set_max_total_bytes(bytes);
            upper.set_max_file_bytes(file_bytes);
            let error = run_fuse_future(fs.publish(
                target.parent,
                &target.name,
                Box::new(FuseBytesSource::new(b"ab")),
                &options,
            ))
            .err()
            .unwrap();
            assert!(error.starts_with(code), "{error}");
        }
        upper.set_max_file_bytes(2);
        let error = run_fuse_future(fs.publish(
            target.parent,
            &target.name,
            Box::new(StagedMetadata {
                bytes: Some(b"ab"),
                close: Some(|| {
                    assert!(
                        seed_file(&upper, "/other", b"x")
                            .unwrap_err()
                            .starts_with("ENOSPC")
                    );
                    Err("refused".into())
                }),
            }),
            &options,
        ))
        .err()
        .unwrap();
        assert_eq!(error, "refused");
        assert_eq!(
            stat_fuse_path(&fs, b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .identity,
            original.identity
        );
        seed_file(&upper, "/other", b"ok").unwrap();
    }

    #[test]
    fn overlay_metadata_publication_reserves_an_entry_and_discards_stages_after_snapshot_restore() {
        let lower = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_file(&lower, "/d/f", b"ab").unwrap();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        upper.set_max_entries(3); // root, copied directory, staged file
        upper.set_max_total_bytes(2);
        let target = resolve_fuse_publication_target(&fs, b"/d/f", &Default::default()).unwrap();
        let error = run_fuse_future(fs.publish(
            target.parent,
            &target.name,
            Box::new(StagedMetadata {
                bytes: Some(b"ab"),
                close: Some(|| {
                    assert!(
                        run_fuse_future(write_fuse_file(
                            &upper.fuse(),
                            b"/other",
                            b"",
                            &OpenFuseOutputOptions {
                                flag: FuseCreateFlag::WriteExclusive,
                                mode: Some(0o600),
                                ..Default::default()
                            }
                        ))
                        .unwrap_err()
                        .starts_with("ENOSPC")
                    );
                    upper.replace_entries(&[])
                }),
            }),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &target.ancestors,
                    ..Default::default()
                },
                expected: target.expected_revision().unwrap(),
                mode: Some(0o700),
                preserve_identity: true,
                ..Default::default()
            },
        ))
        .err()
        .unwrap();
        assert!(error.starts_with("EAGAIN"), "{error}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/d/f", &Default::default())).unwrap(),
            b"ab"
        );
        seed_file(&upper, "/other", b"ok").unwrap();
        seed_directory(&upper, "/last").unwrap();
    }

    #[test]
    fn overlay_metadata_publication_replaces_only_the_upper_file_and_checks_both_layers() {
        let lower = MemoryVfs::new();
        let upper = MemoryVfs::new();
        seed_file(&lower, "/d/f", b"lower").unwrap();
        run_fuse_future(setattr_fuse_path(
            &lower.fuse(),
            b"/d/f",
            &FuseAttributes {
                mode: Some(0o644),
                ..Default::default()
            },
            &Default::default(),
        ))
        .unwrap();
        let lower_core = lower.fuse();
        let upper_core = upper.fuse();
        let fs = OverlayFuse::new(Arc::new(lower.fuse()), Arc::new(upper.fuse())).unwrap();
        let first = resolve_fuse_publication_target(&fs, b"/d/f", &Default::default()).unwrap();
        let published = run_fuse_future(fs.publish(
            first.parent,
            &first.name,
            Box::new(FuseBytesSource::new(b"lower")),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &first.ancestors,
                    ..Default::default()
                },
                expected: first.expected_revision().unwrap(),
                mode: Some(0o600),
                ..Default::default()
            },
        ))
        .unwrap();
        fs.forget(published.entry.ino, 1).unwrap();
        assert_eq!(
            stat_fuse_path(&lower_core, b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .mode,
            0o100644
        );
        assert_eq!(contents(&upper, "/d/f").unwrap(), b"lower");
        let mut old = run_fuse_future(open_fuse_file(
            &upper_core,
            b"/d/f",
            &FuseOpenOptions {
                access: FuseAccess::Read,
                synchronization: None,
                write_operation: None,
                special: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let second = resolve_fuse_publication_target(&fs, b"/d/f", &Default::default()).unwrap();
        let published = run_fuse_future(fs.publish(
            second.parent,
            &second.name,
            Box::new(FuseBytesSource::new(b"lower")),
            &FusePublicationOptions {
                mutation: FuseMutationOptions {
                    ancestors: &second.ancestors,
                    ..Default::default()
                },
                expected: second.expected_revision().unwrap(),
                mode: Some(0o640),
                ..Default::default()
            },
        ))
        .unwrap();
        fs.forget(published.entry.ino, 1).unwrap();
        let old_stat = upper_core
            .getattr(old.path.entry.ino, Some(old.fh), &Default::default())
            .unwrap();
        assert_eq!(old_stat.metadata.mode, 0o100600);
        assert_ne!(
            stat_fuse_path(&upper_core, b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .identity,
            old_stat.metadata.identity
        );
        let lower_entry = resolve_fuse_path(&lower_core, b"/d/f", &Default::default()).unwrap();
        let observations = [lower_core
            .observe(FuseAtomicCondition::Revision {
                ino: lower_entry.entry.ino,
                expected: lower_entry.entry.stat.revision.as_ref().unwrap(),
            })
            .unwrap()];
        let third = resolve_fuse_publication_target(&fs, b"/d/f", &Default::default()).unwrap();
        assert!(
            run_fuse_future(fs.publish(
                third.parent,
                &third.name,
                Box::new(StagedMetadata {
                    bytes: Some(b"lower"),
                    close: Some(|| seed_file(&lower, "/d/f", b"other")),
                }),
                &FusePublicationOptions {
                    mutation: FuseMutationOptions {
                        ancestors: &third.ancestors,
                        observations: &observations,
                        ..Default::default()
                    },
                    expected: third.expected_revision().unwrap(),
                    mode: Some(0o777),
                    ..Default::default()
                }
            ))
            .err()
            .unwrap()
            .starts_with("EAGAIN:")
        );
        assert_eq!(
            stat_fuse_path(&upper_core, b"/d/f", &Default::default())
                .unwrap()
                .metadata
                .mode,
            0o100640
        );
        old.release(&Default::default()).unwrap();
    }
}
