use safe_bash_rust::vfs::dirname_posix_path;
use safe_bash_rust::vfs::fuse::*;
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, Shell, ShellOptions};
use std::sync::{Arc, Mutex};
struct Trash {
    inner: safe_bash_rust::vfs::memory::MemoryFuse,
    calls: Mutex<Vec<String>>,
    plain: bool,
}
impl FuseFileSystem for Trash {
    fn lookup(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let mut entry = self.inner.lookup(parent, name, options)?;
        entry.stat.recursive_removal &= self.plain;
        entry.stat.tree_removal &= self.plain;
        Ok(entry)
    }
    fn getattr(
        &self,
        ino: FuseInode,
        fh: Option<FuseFileHandle>,
        options: &safe_bash_rust::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        let mut stat = self.inner.getattr(ino, fh, options)?;
        stat.recursive_removal &= self.plain;
        stat.tree_removal &= self.plain;
        Ok(stat)
    }
    fn trash_put<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            let mut path = self.inner.getpath(parent, options)?;
            if !path.ends_with(b"/") {
                path.push(b'/');
            }
            path.extend_from_slice(name);
            if path == b"/denied" {
                return Err("EACCES: denied".into());
            }
            self.calls
                .lock()
                .unwrap()
                .push(String::from_utf8(path).unwrap());
            let resolution = ResolveFusePathOptions {
                operation: options.clone(),
                ..Default::default()
            };
            mkdir_fuse_path(
                &self.inner,
                b"/.trash/files",
                &FuseMkdirPathOptions {
                    resolution: resolution.clone(),
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            let target = resolve_fuse_path(&self.inner, b"/.trash/files", &resolution)?;
            self.inner
                .rename(
                    parent,
                    name,
                    target.entry.ino,
                    b"item",
                    &FuseRenameOptions {
                        mutation: FuseMutationOptions {
                            operation: options.clone(),
                            ..Default::default()
                        },
                        no_replace: true,
                    },
                )
                .await
        })
    }
    fn trash_list<'a>(
        &'a self,
        _directory: FuseInode,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseTrashItem>> {
        Box::pin(async move {
            options.check()?;
            if stat_fuse_path(&self.inner, b"/.trash/files/item", &Default::default()).is_err() {
                return Ok(vec![]);
            }
            Ok(vec![FuseTrashItem {
                item: "item".into(),
                path: "/a".into(),
                deletion_date: "2026-11-25T00:00:00".into(),
            }])
        })
    }
    fn trash_restore<'a>(
        &'a self,
        _directory: FuseInode,
        _item: &'a str,
        options: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            rename_fuse_path(
                &self.inner,
                b"/.trash/files/item",
                b"/a",
                true,
                &ResolveFusePathOptions {
                    operation: options.clone(),
                    ..Default::default()
                },
            )
            .await
        })
    }
    fn storage_identity(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<Option<FuseStorageIdentity>, String> {
        self.inner.storage_identity(ino, options)
    }
    fn root(&self) -> FuseInode {
        self.inner.root()
    }
    fn supports_atomic_observations(&self) -> bool {
        self.inner.supports_atomic_observations()
    }
    fn observe(&self, condition: FuseAtomicCondition<'_>) -> Result<FuseAtomicObservation, String> {
        self.inner.observe(condition)
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        self.inner.destroy()
    }
    fn forget(&self, ino: FuseInode, count: u64) -> Result<(), String> {
        self.inner.forget(ino, count)
    }
    fn access(
        &self,
        ino: FuseInode,
        mask: u32,
        options: &FuseAccessOptions<'_>,
    ) -> Result<(), String> {
        self.inner.access(ino, mask, options)
    }
    fn getpath(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.getpath(ino, options)
    }
    fn open<'a>(
        &'a self,
        ino: FuseInode,
        open: &'a FuseOpenOptions,
        options: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        self.inner.open(ino, open, options)
    }
    fn file_info(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        self.inner.file_info(ino, fh, options)
    }
    fn seek_end(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        self.inner.seek_end(ino, fh, options)
    }
    fn probe_read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        self.inner.probe_read(ino, fh, options)
    }
    fn read(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        size: usize,
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        self.inner.read(ino, fh, offset, size, options)
    }
    fn write(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        offset: u64,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        self.inner.write(ino, fh, offset, bytes, options)
    }
    fn append(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        bytes: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        self.inner.append(ino, fh, bytes, options)
    }
    fn check_entries(&self, options: &FuseMutationOptions<'_>) -> Result<(), String> {
        self.inner.check_entries(options)
    }
    fn create<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        self.inner.create(parent, name, options)
    }
    fn mkdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        mode: Option<u32>,
        options: &'a FuseMkdirOptions<'a>,
    ) -> FuseFuture<'a, FuseDirectoryCreation> {
        self.inner.mkdir(parent, name, mode, options)
    }
    fn unlink<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.inner.unlink(parent, name, options)
    }
    fn rmdir<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.inner.rmdir(parent, name, options)
    }
    fn remove_tree<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        options: &'a FuseTreeRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        self.inner.remove_tree(parent, name, options)
    }
    fn rename<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        destination: FuseInode,
        new_name: &'a [u8],
        options: &'a FuseRenameOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        self.inner
            .rename(parent, name, destination, new_name, options)
    }
    fn setattr<'a>(
        &'a self,
        ino: FuseInode,
        changes: &'a FuseAttributes,
        fh: Option<FuseFileHandle>,
        options: &'a FuseSetattrOptions<'a>,
    ) -> FuseFuture<'a, FuseStat> {
        self.inner.setattr(ino, changes, fh, options)
    }
    fn release(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        options: &FuseReleaseOptions,
    ) -> Result<(), String> {
        self.inner.release(ino, fh, options)
    }
    fn readlink(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        self.inner.readlink(ino, options)
    }
    fn opendir(
        &self,
        ino: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryHandle, String> {
        self.inner.opendir(ino, options)
    }
    fn readdir(
        &self,
        ino: FuseInode,
        dh: FuseDirectoryHandle,
        offset: u64,
        max_entries: usize,
        options: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        self.inner.readdir(ino, dh, offset, max_entries, options)
    }
    fn releasedir(&self, ino: FuseInode, dh: FuseDirectoryHandle) -> Result<(), String> {
        self.inner.releasedir(ino, dh)
    }
}
#[test]
fn ordinary_removal_is_separate_from_explicit_trash() {
    for plain in [false, true] {
        let memory = MemoryVfs::new();
        let fs = Arc::new(Trash {
            inner: memory.fuse(),
            calls: Mutex::new(vec![]),
            plain,
        });
        run_fuse_future(mkdir_fuse_path(
            &fs.inner,
            b"/a/sub",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = &fs.inner;
            let fixture_path = "/a/sub/file";
            mkdir_fuse_path(
                fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                fixture_fs,
                fixture_path.as_bytes(),
                b"saved",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.inner,
            b"/file",
            b"saved",
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.inner,
            b"/denied",
            b"saved",
            &Default::default(),
        ))
        .unwrap();
        let held = run_fuse_future(open_fuse_file(
            &fs.inner,
            b"/a/sub/file",
            &FuseOpenOptions {
                access: FuseAccess::Read,
                special: None,
                write_operation: None,
                synchronization: None,
            },
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        assert_ne!(shell.exec("rm /a").unwrap().exit_code, 0);
        assert_eq!(shell.exec("rm -f /missing").unwrap().exit_code, 0);
        let result = shell.exec("rm /file").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(fs.calls.lock().unwrap().is_empty());
        let result = shell.exec("rm -rf /a && trash-list").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(fs.calls.lock().unwrap().is_empty());
        assert!(result.stdout.is_empty());
        assert!(stat_fuse_path(&fs.inner, b"/file", &Default::default()).is_err());
        assert!(stat_fuse_path(&fs.inner, b"/a", &Default::default()).is_err());
        assert_eq!(
            fs.inner
                .read(held.path.entry.ino, held.fh, 0, 5, &Default::default())
                .unwrap(),
            b"saved"
        );
        run_fuse_future(mkdir_fuse_path(
            &fs.inner,
            b"/a/sub",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = &fs.inner;
            let fixture_path = "/a/sub/file";
            mkdir_fuse_path(
                fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                fixture_fs,
                fixture_path.as_bytes(),
                b"saved",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        let declined = shell.exec("printf 'n\\n' | rm -ri /a").unwrap();
        assert_eq!(declined.exit_code, 0, "{}", declined.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.inner,
                b"/a/sub/file",
                &Default::default()
            ))
            .unwrap(),
            b"saved"
        );
        let interactive = shell
            .exec("printf 'y\\ny\\ny\\ny\\ny\\n' | rm -ri /a")
            .unwrap();
        assert_eq!(interactive.exit_code, 0, "{}", interactive.stderr);
        assert!(interactive.stderr.contains("descend into directory"));
        assert!(interactive.stderr.contains("remove regular file"));
        assert!(fs.calls.lock().unwrap().is_empty());
        assert!(stat_fuse_path(&fs.inner, b"/a", &Default::default()).is_err());
        run_fuse_future(mkdir_fuse_path(
            &fs.inner,
            b"/a/sub",
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        run_fuse_future(async {
            let fixture_fs = &fs.inner;
            let fixture_path = "/a/sub/file";
            mkdir_fuse_path(
                fixture_fs,
                dirname_posix_path(fixture_path).as_bytes(),
                &FuseMkdirPathOptions {
                    recursive: true,
                    ..Default::default()
                },
            )
            .await?;
            write_fuse_file(
                fixture_fs,
                fixture_path.as_bytes(),
                b"saved",
                &Default::default(),
            )
            .await
        })
        .unwrap();
        let result = shell.exec("trash-put /a && trash-list").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(*fs.calls.lock().unwrap(), ["/a"]);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.inner,
                b"/.trash/files/item/sub/file",
                &Default::default()
            ))
            .unwrap(),
            b"saved"
        );
        assert_eq!(result.stdout, "2026-11-25 00:00:00 /a\n");
        assert_eq!(shell.exec("trash-restore item").unwrap().exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.inner,
                b"/a/sub/file",
                &Default::default()
            ))
            .unwrap(),
            b"saved"
        );
        assert_eq!(shell.exec("trash-put /a").unwrap().exit_code, 0);
        assert_eq!(fs.calls.lock().unwrap().len(), 2);
        assert_ne!(shell.exec("trash-put /denied").unwrap().exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.inner, b"/denied", &Default::default())).unwrap(),
            b"saved"
        );
        let result = shell.exec("rm /denied && trash-list").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "2026-11-25 00:00:00 /a\n");
        assert_eq!(fs.calls.lock().unwrap().len(), 2);
        assert_eq!(shell.exec("trash-restore item").unwrap().exit_code, 0);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.inner,
                b"/a/sub/file",
                &Default::default()
            ))
            .unwrap(),
            b"saved"
        );
    }
}

#[test]
fn trash_put_verbose_reports_success_on_stderr() {
    let fs = Arc::new(Trash {
        inner: MemoryVfs::new().fuse(),
        calls: Mutex::new(vec![]),
        plain: true,
    });
    run_fuse_future(write_fuse_file(
        &fs.inner,
        b"/a",
        b"saved",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(fs.clone(), ShellOptions::default());
    let result = shell.exec("trash-put -fv /a").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.is_empty());
    assert_eq!(result.stderr, "trash-put: trashed '/a'\n");
    assert_eq!(*fs.calls.lock().unwrap(), ["/a"]);
    assert!(stat_fuse_path(&fs.inner, b"/a", &Default::default()).is_err());
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.inner,
            b"/.trash/files/item",
            &Default::default(),
        ))
        .unwrap(),
        b"saved"
    );
}

#[test]
fn trash_put_dispatch_rejects_options_without_touching_the_provider() {
    let fs = Arc::new(Trash {
        inner: MemoryVfs::new().fuse(),
        calls: Mutex::new(vec![]),
        plain: true,
    });
    let mut shell = Shell::new(fs.clone(), ShellOptions::default());
    for script in [
        "trash-put --help",
        "trash-put file -h",
        "trash-put file -fh",
        "trash-put file --version",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
        assert!(!result.stdout.is_empty());
        assert!(fs.calls.lock().unwrap().is_empty());
    }
    for script in ["trash-put file --bad", "trash-put --help --bad", "trash-put -fv file --bad"] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 2, "{script}");
        assert_eq!(result.stderr, "trash-put: unrecognized option '--bad'\n");
        assert!(fs.calls.lock().unwrap().is_empty());
    }
    for script in [
        "trash-put",
        "trash-put --",
        "trash-put -f",
        "trash-put --force",
        "trash-put --for",
    ] {
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 2, "{script}");
        assert!(result.stdout.is_empty());
        assert!(!result.stderr.is_empty());
        assert!(fs.calls.lock().unwrap().is_empty());
    }
    let result = shell.exec("trash-put -- --help").unwrap();
    assert_eq!(result.exit_code, 74);
    assert_eq!(*fs.calls.lock().unwrap(), ["/--help"]);
}

#[test]
fn trash_put_preserves_io_status_and_continues_after_missing_operands() {
    for (script, status, diagnostic) in [
        ("trash-put /missing /a", 74, true),
        ("trash-put -f /missing /a", 0, false),
        ("trash-put --force /missing /a", 0, false),
        ("trash-put -ff /missing /a", 0, false),
        ("trash-put -f /denied /a", 74, true),
    ] {
        let fs = Arc::new(Trash {
            inner: MemoryVfs::new().fuse(),
            calls: Mutex::new(vec![]),
            plain: true,
        });
        run_fuse_future(write_fuse_file(
            &fs.inner,
            b"/a",
            b"saved",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, status, "{script}: {}", result.stderr);
        assert!(result.stdout.is_empty());
        assert_eq!(!result.stderr.is_empty(), diagnostic, "{script}");
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.inner,
                b"/.trash/files/item",
                &Default::default()
            ))
            .unwrap(),
            b"saved"
        );
        assert!(stat_fuse_path(&fs.inner, b"/a", &Default::default()).is_err());
    }
}

#[test]
fn trash_put_interactive_uses_invocation_input_and_output() {
    for (script, moved) in [
        ("printf 'y\\n' | trash-put -i /a", true),
        ("printf 'n\\n' | trash-put --interactive /a", false),
        ("trash-put -i /a </dev/null", false),
        ("printf 'n\\ny\\n' | trash-put -i /b /a", true),
        ("trash-put -i /b /a <<EOF\nn\ny\nEOF", true),
    ] {
        let fs = Arc::new(Trash {
            inner: MemoryVfs::new().fuse(),
            calls: Mutex::new(vec![]),
            plain: true,
        });
        run_fuse_future(write_fuse_file(
            &fs.inner,
            b"/a",
            b"saved",
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(fs.clone(), ShellOptions::default());
        let result = shell.exec(script).unwrap();
        assert_eq!(result.exit_code, 0, "{script}: {}", result.stderr);
        assert!(result.stderr.is_empty());
        assert!(
            result.stdout.ends_with("trash-put: trash '/a'? "),
            "{}",
            result.stdout
        );
        assert_eq!(
            *fs.calls.lock().unwrap(),
            if moved { vec!["/a"] } else { vec![] }
        );
        assert_eq!(
            stat_fuse_path(&fs.inner, b"/a", &Default::default()).is_err(),
            moved
        );
    }
}

#[test]
fn trash_put_interactive_checks_options_and_retains_prompt_on_provider_error() {
    let mut shell = Shell::new(Arc::new(MemoryVfs::new().fuse()), ShellOptions::default());
    let result = shell.exec("printf 'y\\n' | trash-put -i /a --bad").unwrap();
    assert_eq!(result.exit_code, 2);
    assert!(result.stdout.is_empty());
    let result = shell.exec("printf 'y\\n' | trash-put -i /a").unwrap();
    assert_ne!(result.exit_code, 0);
    assert_eq!(result.stdout, "trash-put: trash '/a'? ");
}

#[test]
fn trash_put_writes_each_prompt_before_pulling_streamed_answers() {
    let fs = Arc::new(Trash {
        inner: MemoryVfs::new().fuse(),
        calls: Mutex::new(vec![]),
        plain: true,
    });
    run_fuse_future(write_fuse_file(
        &fs.inner,
        b"/a",
        b"saved",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(fs.clone(), ShellOptions::default());
    let observed = fs.clone();
    let mut read = 0;
    let input = std::iter::from_fn(move || {
        let prompts = run_fuse_future(read_fuse_file(
            &observed.inner,
            b"/prompts",
            &Default::default(),
        ))
        .unwrap();
        read += 1;
        match read {
            1 => {
                assert_eq!(prompts, b"trash-put: trash '/b'? ");
                Some(Ok(b"n\n".to_vec()))
            }
            2 => {
                assert_eq!(prompts, b"trash-put: trash '/b'? trash-put: trash '/a'? ");
                Some(Ok(b"y\n".to_vec()))
            }
            _ => panic!("read beyond the required answers"),
        }
    });
    let result = shell
        .exec_with_stream("trash-put -i /b /a >/prompts", input)
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stdout.is_empty());
    assert_eq!(*fs.calls.lock().unwrap(), ["/a"]);
}

#[test]
fn trash_put_prompt_output_limit_prevents_mutation() {
    let fs = Arc::new(Trash {
        inner: MemoryVfs::new().fuse(),
        calls: Mutex::new(vec![]),
        plain: true,
    });
    let mut shell = Shell::new(fs.clone(), ShellOptions::default());
    shell.set_limits(safe_bash_rust::ShellLimits {
        max_output_bytes: 1,
        ..Default::default()
    });
    let result = shell.exec_with_options(
        "trash-put -i /a",
        safe_bash_rust::shell::ExecOptions {
            stdin: Some("y\n".into()),
            ..Default::default()
        },
    );
    assert!(result.unwrap_err().contains("maxOutputBytes"));
    assert!(fs.calls.lock().unwrap().is_empty());
}
