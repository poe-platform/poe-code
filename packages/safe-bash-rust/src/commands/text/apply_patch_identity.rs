use super::cmd_apply_patch;
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::*;
use crate::{ExecutionBudget, MemoryVfs};
use std::sync::atomic::Ordering;

fn seed(fs: &dyn FuseFileSystem, count: usize) -> Vec<String> {
    (0..count)
        .map(|index| {
            let path = format!("/file{index:04}");
            run_fuse_future(write_fuse_file(
                fs,
                path.as_bytes(),
                b"old\n",
                &Default::default(),
            ))
            .unwrap();
            path
        })
        .collect()
}

fn delete(
    fs: &dyn FuseFileSystem,
    paths: &[String],
    budget: &ExecutionBudget,
) -> crate::shell::builtins::BuiltinOutcome {
    let body = paths
        .iter()
        .map(|path| format!("*** Delete File: {path}\n"))
        .collect::<String>();
    cmd_apply_patch(
        &[],
        &format!("*** Begin Patch\n{body}*** End Patch\n"),
        "/",
        fs,
        budget,
    )
}

#[test]
fn apply_patch_memory_identity_lookups_are_linear() {
    for count in [10, 100, 1] {
        for alias in [false, true] {
            let fs = MemoryVfs::new().fuse();
            let mut paths = seed(&fs, count);
            if alias {
                run_fuse_future(link_fuse_path(
                    &fs,
                    paths[0].as_bytes(),
                    b"/zalias",
                    false,
                    &Default::default(),
                ))
                .unwrap();
                paths.push("/zalias".into());
            }
            fs.storage_identity_lookups.store(0, Ordering::Relaxed);
            let budget = ExecutionBudget::default();
            let result = delete(&fs, &paths, &budget);
            let lookups = fs.storage_identity_lookups.load(Ordering::Relaxed);
            assert_eq!(result.exit_code, i32::from(alias), "{}", result.stderr);
            if alias {
                assert_eq!(
                    result.stderr,
                    "apply_patch: patch operations refer to the same backing entry\n"
                );
                assert_eq!(result.stdout, "");
                for path in &paths {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs, path.as_bytes(), &Default::default()))
                            .unwrap(),
                        b"old\n"
                    );
                }
            } else {
                assert_eq!(result.stderr, "");
                let summary = paths
                    .iter()
                    .map(|path| format!("D {path}\n"))
                    .collect::<String>();
                assert_eq!(
                    result.stdout,
                    format!("Success. Updated the following files:\n{summary}")
                );
                for path in &paths {
                    assert!(
                        resolve_fuse_path(&fs, path.as_bytes(), &Default::default())
                            .err()
                            .unwrap()
                            .starts_with("ENOENT:")
                    );
                }
            }
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(lookups, paths.len(), "count={count}, alias={alias}");
        }
    }
}

#[derive(Clone, Copy)]
enum Action {
    None,
    Fail,
    Cancel,
    Destroy,
}

struct Probe {
    storage: MemoryVfs,
    inner: crate::MemoryFuse,
    proofs: bool,
    hidden: Option<FuseInode>,
    identity_action: Action,
    compare_action: Action,
    cancel_after_proof: bool,
    mutate_after_proof: bool,
    answer: Option<Option<bool>>,
    comparisons: std::sync::atomic::AtomicUsize,
}

impl Probe {
    fn new() -> Self {
        let storage = MemoryVfs::new();
        Self {
            inner: storage.fuse(),
            storage,
            proofs: false,
            hidden: None,
            identity_action: Action::None,
            compare_action: Action::None,
            cancel_after_proof: false,
            mutate_after_proof: false,
            answer: None,
            comparisons: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

impl FuseFileSystem for Probe {
    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn lookup(&self, p: FuseInode, n: &[u8], o: &FuseOptions<'_>) -> Result<FuseEntry, String> {
        self.inner.lookup(p, n, o)
    }

    fn forget(&self, i: FuseInode, n: u64) -> Result<(), String> {
        self.inner.forget(i, n)
    }
    fn access(&self, i: FuseInode, m: u32, o: &FuseAccessOptions<'_>) -> Result<(), String> {
        self.inner.access(i, m, o)
    }
    fn getattr(
        &self,
        i: FuseInode,
        h: Option<FuseFileHandle>,
        o: &FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        self.inner.getattr(i, h, o)
    }

    fn open<'a>(
        &'a self,
        i: FuseInode,
        op: &'a FuseOpenOptions,
        o: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(i, op, o)
    }
    fn file_info(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        self.inner.file_info(i, h, o)
    }
    fn seek_end(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        self.inner.seek_end(i, h, o)
    }
    fn probe_read(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        self.inner.probe_read(i, h, o)
    }
    fn read(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        at: u64,
        n: usize,
        o: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.inner.read(i, h, at, n, o)
    }
    fn write(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        at: u64,
        b: &[u8],
        o: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        self.inner.write(i, h, at, b, o)
    }
    fn append(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        b: &[u8],
        o: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        self.inner.append(i, h, b, o)
    }
    fn release(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseReleaseOptions,
    ) -> Result<(), String> {
        self.inner.release(i, h, o)
    }
    fn readlink(&self, i: FuseInode, o: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.readlink(i, o)
    }
    fn opendir(&self, i: FuseInode, o: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String> {
        self.inner.opendir(i, o)
    }
    fn readdir(
        &self,
        i: FuseInode,
        h: FuseDirectoryHandle,
        at: u64,
        n: usize,
        o: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        self.inner.readdir(i, h, at, n, o)
    }
    fn releasedir(&self, i: FuseInode, h: FuseDirectoryHandle) -> Result<(), String> {
        self.inner.releasedir(i, h)
    }

    fn storage_identity(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<Option<FuseStorageIdentity>, String> {
        match self.identity_action {
            Action::Fail => return Err("EIO: identity failure".into()),
            Action::Cancel => options.cancel.unwrap().cancel(),
            Action::Destroy => {
                run_fuse_future(self.inner.destroy())?;
            }
            Action::None => (),
        }
        if self.proofs && self.hidden != Some(ino) {
            let proof = self.inner.storage_identity(ino, options)?;
            if self.cancel_after_proof {
                options.cancel.unwrap().cancel();
            }
            if self.mutate_after_proof {
                run_fuse_future(write_fuse_file(
                    &self.storage.fuse(),
                    b"/file0000",
                    b"changed\n",
                    &Default::default(),
                ))?;
            }
            Ok(proof)
        } else {
            self.inner.getattr(
                ino,
                None,
                &FuseGetattrOptions {
                    operation: options.clone(),
                    expected: None,
                },
            )?;
            Ok(None)
        }
    }
    fn same_inode(
        &self,
        ino: FuseInode,
        other: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<Option<bool>, String> {
        self.comparisons.fetch_add(1, Ordering::Relaxed);
        match self.compare_action {
            Action::Fail => return Err("EIO: comparison failure".into()),
            Action::Cancel => options.cancel.unwrap().cancel(),
            Action::Destroy => {
                run_fuse_future(self.inner.destroy())?;
            }
            Action::None => (),
        }
        if let Some(answer) = self.answer {
            return Ok(answer);
        }
        self.inner.same_inode(ino, other, options)
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.inner.unlink(parent, name, options)
    }
    fn check_entries(&self, options: &FuseMutationOptions<'_>) -> Result<(), String> {
        self.inner.check_entries(options)
    }
}

#[test]
fn apply_patch_keeps_custom_comparisons_without_private_proofs() {
    for answer in [None, Some(None), Some(Some(true))] {
        let mut fs = Probe::new();
        fs.answer = answer;
        let paths = seed(&fs.inner, 4);
        let result = delete(&fs, &paths, &ExecutionBudget::default());
        let alias = answer == Some(Some(true));
        assert_eq!(result.exit_code, i32::from(alias), "{}", result.stderr);
        assert_eq!(
            fs.comparisons.load(Ordering::Relaxed),
            if alias { 1 } else { 6 }
        );
        if alias {
            assert_eq!(
                result.stderr,
                "apply_patch: patch operations refer to the same backing entry\n"
            );
            for path in &paths {
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.inner,
                        path.as_bytes(),
                        &Default::default()
                    ))
                    .unwrap(),
                    b"old\n"
                );
            }
        }
    }
}

#[test]
fn apply_patch_compares_mixed_proofs_in_both_orders() {
    for hidden_path in ["/file0000", "/file0002"] {
        for alias in [false, true] {
            let mut fs = Probe::new();
            let paths = seed(&fs.inner, 3);
            let mut hidden =
                resolve_fuse_path(&fs.inner, hidden_path.as_bytes(), &Default::default()).unwrap();
            fs.proofs = true;
            fs.hidden = Some(hidden.entry.ino);
            if alias {
                fs.answer = Some(Some(true));
            }
            let result = delete(&fs, &paths, &ExecutionBudget::default());
            assert_eq!(result.exit_code, i32::from(alias), "{}", result.stderr);
            assert_eq!(
                fs.comparisons.load(Ordering::Relaxed),
                if alias { 1 } else { 2 }
            );
            if alias {
                assert_eq!(
                    result.stderr,
                    "apply_patch: patch operations refer to the same backing entry\n"
                );
                assert_eq!(result.stdout, "");
                for path in &paths {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.inner,
                            path.as_bytes(),
                            &Default::default()
                        ))
                        .unwrap(),
                        b"old\n"
                    );
                }
            }
            hidden.forget().unwrap();
        }
    }
}

#[test]
fn apply_patch_identity_failures_and_cancellation_publish_nothing() {
    for proofs in [false, true] {
        for action in [Action::Fail, Action::Cancel, Action::Destroy] {
            let mut fs = Probe::new();
            fs.proofs = proofs;
            let paths = seed(&fs.inner, 3);
            // A separate view remains readable after revoking the command's provider.
            if proofs {
                fs.identity_action = action;
            } else {
                fs.compare_action = action;
            }
            let result = delete(&fs, &paths, &ExecutionBudget::default());
            assert_eq!(result.exit_code, 1, "{}", result.stderr);
            assert_eq!(result.stdout, "");
            let expected = match action {
                Action::Fail => {
                    if proofs {
                        "EIO: identity failure"
                    } else {
                        "EIO: comparison failure"
                    }
                }
                Action::Cancel => "ECANCELED:",
                Action::Destroy => "EBADF:",
                Action::None => unreachable!(),
            };
            assert!(
                result
                    .stderr
                    .starts_with(&format!("apply_patch: {expected}")),
                "{}",
                result.stderr
            );
            let live = fs.storage.fuse();
            for path in &paths {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&live, path.as_bytes(), &Default::default()))
                        .unwrap(),
                    b"old\n"
                );
            }
        }
    }
}

#[test]
fn apply_patch_checks_cancellation_after_obtaining_a_proof() {
    let mut fs = Probe::new();
    fs.proofs = true;
    fs.cancel_after_proof = true;
    let paths = seed(&fs.inner, 2);
    let result = delete(&fs, &paths, &ExecutionBudget::default());
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("ECANCELED:"), "{}", result.stderr);
    for path in &paths {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.inner,
                path.as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            b"old\n"
        );
    }
}

#[test]
fn apply_patch_charges_and_releases_identity_state() {
    let fs = MemoryVfs::new().fuse();
    let paths = seed(&fs, 4);
    let budget = ExecutionBudget::new(
        crate::ShellLimits {
            max_memory_bytes: 1,
            ..Default::default()
        },
        None,
    );
    let result = delete(&fs, &paths, &budget);
    assert_eq!(result.exit_code, 1);
    assert!(
        result.stderr.contains("Memory budget exceeded"),
        "{}",
        result.stderr
    );
    assert_eq!(result.stdout, "");
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    for path in &paths {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, path.as_bytes(), &Default::default())).unwrap(),
            b"old\n"
        );
    }
}

#[test]
fn apply_patch_mount_proofs_distinguish_storage_and_find_cross_view_aliases() {
    use crate::vfs::mount::{FuseMount, MountFuse};
    use std::sync::Arc;
    for alias in [false, true] {
        let storage = MemoryVfs::new();
        let first = Arc::new(storage.fuse());
        seed(first.as_ref(), 1);
        let second = Arc::new(if alias {
            storage.fuse()
        } else {
            MemoryVfs::new().fuse()
        });
        if !alias {
            seed(second.as_ref(), 1);
        }
        let root = Arc::new(MemoryVfs::new().fuse());
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: root.clone(),
                read_only: false,
            },
            FuseMount {
                path: "/first".into(),
                core: first.clone(),
                read_only: false,
            },
            FuseMount {
                path: "/second".into(),
                core: second.clone(),
                read_only: false,
            },
        ])
        .unwrap();
        let paths = vec!["/first/file0000".into(), "/second/file0000".into()];
        let result = delete(&fs, &paths, &ExecutionBudget::default());
        assert_eq!(result.exit_code, 1, "{}", result.stderr);
        assert_eq!(result.stdout, "");
        assert_eq!(
            result.stderr,
            if alias {
                "apply_patch: patch operations refer to the same backing entry\n"
            } else {
                // Distinct storage passes identity preflight; cross-route conditional
                // publication remains unsupported by this provider.
                "apply_patch: operation 1; prior changes may remain: ENOTSUP: conditional entry spans mount routes\n"
            }
        );
        for path in &paths {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs, path.as_bytes(), &Default::default())).unwrap(),
                b"old\n"
            );
        }
        run_fuse_future(fs.destroy()).unwrap();
        for core in [root, first, second] {
            run_fuse_future(core.destroy()).unwrap();
        }
    }
}

#[test]
fn apply_patch_cached_proofs_do_not_replace_publication_guards() {
    let mut fs = Probe::new();
    fs.proofs = true;
    fs.mutate_after_proof = true;
    let paths = seed(&fs.inner, 3);
    let result = delete(&fs, &paths, &ExecutionBudget::default());
    assert_eq!(result.exit_code, 1);
    assert!(result.stderr.contains("EAGAIN:"), "{}", result.stderr);
    assert_eq!(result.stdout, "");
    for (index, path) in paths.iter().enumerate() {
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.inner,
                path.as_bytes(),
                &Default::default()
            ))
            .unwrap(),
            if index == 0 {
                b"changed\n" as &[u8]
            } else {
                b"old\n"
            }
        );
    }
}

#[cfg(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
))]
#[test]
fn apply_patch_native_storage_proofs_preserve_hardlink_rejection() {
    use crate::vfs::real::RealFuse;
    let directory = std::env::current_dir()
        .unwrap()
        .join("out")
        .join(format!("apply-patch-identity-{}", std::process::id()));
    std::fs::create_dir_all(&directory).unwrap();
    let result = std::panic::catch_unwind(|| {
        for alias in [false, true] {
            let fs = RealFuse::open(&directory, &Default::default()).unwrap();
            let mut paths = seed(&fs, 10);
            if alias {
                std::fs::hard_link(directory.join("file0000"), directory.join("zalias")).unwrap();
                paths.push("/zalias".into());
            }
            let result = delete(&fs, &paths, &ExecutionBudget::default());
            assert_eq!(result.exit_code, 1, "{}", result.stderr);
            assert_eq!(result.stdout, "");
            assert_eq!(
                result.stderr,
                if alias {
                    "apply_patch: patch operations refer to the same backing entry\n"
                } else {
                    // Real storage proves distinctness but cannot atomically guard
                    // all the patch's retained namespace bindings at publication.
                    "apply_patch: operation 1; prior changes may remain: ENOTSUP: real filesystem cannot atomically guard namespace bindings\n"
                }
            );
            for path in &paths {
                assert_eq!(std::fs::read(directory.join(&path[1..])).unwrap(), b"old\n");
            }
            run_fuse_future(fs.destroy()).unwrap();
        }
    });
    std::fs::remove_dir_all(&directory).unwrap();
    if let Err(error) = result {
        std::panic::resume_unwind(error);
    }
}
