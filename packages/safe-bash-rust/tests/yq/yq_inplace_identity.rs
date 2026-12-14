use safe_bash_rust::vfs::MemoryVfs;
use safe_bash_rust::vfs::fuse::FuseFileSystem;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::vfs::mount::{FuseMount, MountFuse};
use safe_bash_rust::vfs::overlay::OverlayFuse;
use safe_bash_rust::{Shell, ShellOptions};
use std::sync::Arc;

#[path = "../support/fresh_fuse.rs"]
mod fresh_fuse;

fn filesystem(profile: &str, hardlink: bool) -> Arc<dyn FuseFileSystem> {
    let memory = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &memory.fuse(),
        b"/input.yml",
        b"count: 1\n",
        &OpenFuseOutputOptions {
            mode: Some(0o640),
            ..Default::default()
        },
    ))
    .unwrap();
    if hardlink {
        run_fuse_future(link_fuse_path(
            &memory.fuse(),
            b"/input.yml",
            b"/alias.yml",
            false,
            &Default::default(),
        ))
        .unwrap();
    }
    match profile {
        "memory" => Arc::new(memory.fuse()),
        "mount" | "read-only" => Arc::new(
            MountFuse::new(vec![FuseMount {
                path: "/".into(),
                core: Arc::new(memory.fuse()),
                read_only: profile == "read-only",
            }])
            .unwrap(),
        ),
        "overlay" => Arc::new(
            OverlayFuse::new(Arc::new(memory.fuse()), Arc::new(MemoryVfs::new().fuse())).unwrap(),
        ),
        _ => unreachable!(),
    }
}

#[test]
fn inplace_replaces_the_named_document_and_preserves_open_readers_and_modes() {
    for profile in ["memory", "mount", "overlay"] {
        for (flags, expected) in [
            ("", "count: 2\n"),
            ("-o=json -I=0", "{\"count\":2}\n"),
            ("-o=json -I=0 -r", "{\"count\":2}\n"),
        ] {
            for umask in ["022", "077"] {
                let fs = filesystem(profile, false);
                let mut shell = Shell::new(fs.clone(), ShellOptions::default());
                let result = shell.exec(&format!(
                    "umask {umask}; exec 3</input.yml; yq -i {flags} '.count += 1' /input.yml && cat <&3"
                )).unwrap();
                assert_eq!(
                    (
                        result.exit_code,
                        result.stdout.as_str(),
                        result.stderr.as_str()
                    ),
                    (0, "count: 1\n", ""),
                    "{profile}, {flags}, umask {umask}"
                );
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    run_fuse_future(read_fuse_file(&*fs, b"/input.yml", &Default::default()))
                        .unwrap(),
                    expected.as_bytes()
                );
                assert_eq!(
                    stat_fuse_path(&*fs, b"/input.yml", &Default::default())
                        .unwrap()
                        .metadata
                        .mode
                        & 0o7777,
                    0o640
                );
            }
        }
    }
}

#[test]
fn inplace_rejects_hardlinks_without_changing_the_target_alias_or_reader() {
    for profile in ["memory", "mount", "overlay"] {
        for flags in ["", "-o=json -I=0 -r"] {
            let fs = filesystem(profile, true);
            let mut shell = Shell::new(fs.clone(), ShellOptions::default());
            let result = shell
                .exec(&format!("exec 3</input.yml; yq -i {flags} '.count += 1' /input.yml; code=$?; cat /input.yml /alias.yml; cat <&3; exit $code"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{profile}, {flags}: {result:?}");
            assert!(
                result.stderr.contains("singly linked regular file"),
                "{result:?}"
            );
            assert_eq!(result.stdout, "count: 1\n".repeat(3));
        }
    }
}

#[test]
fn ordinary_overwrite_still_updates_aliases_and_open_readers() {
    let (mut shell, _) = Shell::with_memory_fs();
    let result = shell.exec(
        "printf 'count: 1\\n' >/input.yml; ln /input.yml /alias.yml; exec 3</input.yml; printf 'count: 2\\n' >/input.yml; cat /alias.yml; cat <&3"
    ).unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "count: 2\ncount: 2\n", "")
    );
}

#[test]
fn inplace_rejects_filesystems_without_atomic_publication() {
    for flags in ["", "-o=json -I=0 -r"] {
        let fs = filesystem("read-only", false);
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        let result = shell
            .exec(&format!("yq -i {flags} '.count += 1' /input.yml"))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(
            result.stderr.contains("requires atomic FUSE publication"),
            "{result:?}"
        );
        assert!(result.stdout.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/input.yml", &Default::default())).unwrap(),
            b"count: 1\n"
        );
    }
}

#[test]
fn inplace_requires_revisions_and_rejects_changes_during_read_or_publication() {
    for fault in ["receiptless", "read", "publish"] {
        for flags in ["", "-o=json -I=0 -r"] {
            let memory = MemoryVfs::new();
            let inner = memory.fuse();
            run_fuse_future(write_fuse_file(
                &inner,
                b"/input.yml",
                b"count: 1\n",
                &Default::default(),
            ))
            .unwrap();
            let input = inner
                .lookup(inner.root(), b"input.yml", &Default::default())
                .unwrap();
            let mut fs = fresh_fuse::FreshFs::new(inner, input.ino);
            fs.receiptless = fault == "receiptless";
            if fault == "read" {
                *fs.mutate_on_read.lock().unwrap() = Some(b"count: 9\n".to_vec());
            } else if fault == "publish" {
                *fs.mutate_on_publish.lock().unwrap() = Some(b"count: 9\n".to_vec());
            }
            let fs = Arc::new(fs);
            let mut shell = Shell::new(fs.clone(), ShellOptions::default());
            shell.use_provided_devices();
            let result = shell
                .exec(&format!("yq -i {flags} '.count += 1' /input.yml"))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{fault}, {flags}: {result:?}");
            assert!(result.stdout.is_empty());
            assert!(!result.stderr.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.inner,
                    b"/input.yml",
                    &Default::default()
                ))
                .unwrap(),
                if fault == "receiptless" {
                    b"count: 1\n"
                } else {
                    b"count: 9\n"
                }
            );
            fs.inner.forget(input.ino, 1).unwrap();
        }
    }
}

#[test]
fn failed_publication_reports_an_error_and_preserves_the_original_document() {
    for flags in ["", "-o=json -I=0 -r"] {
        let memory = MemoryVfs::with_limits(safe_bash_rust::vfs::MemoryVfsLimits {
            max_file_bytes: 16,
            ..Default::default()
        })
        .unwrap();
        let fs = Arc::new(memory.fuse());
        run_fuse_future(write_fuse_file(
            &*fs,
            b"/input.yml",
            b"count: 1\n",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        let result = shell
            .exec(&format!(
                "yq -i {flags} '.count = \"too large to publish\"' /input.yml"
            ))
            .unwrap();
        assert_ne!(result.exit_code, 0, "{flags}: {result:?}");
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
        assert_eq!(
            run_fuse_future(read_fuse_file(&*fs, b"/input.yml", &Default::default())).unwrap(),
            b"count: 1\n"
        );
    }
}
