mod publication;
pub(crate) mod wire;
use crate::CancellationToken;
use crate::vfs::fuse::*;
use crate::vfs::fuse_runtime::{combine_cleanup, run_fuse_future};
use std::collections::{BTreeMap, HashMap};
use std::hash::Hash;
use std::sync::{Arc, Mutex};
use wire::kind_byte;
use wire::{Input, Output};

#[derive(Default)]
pub(crate) struct Resources {
    lookups: HashMap<FuseInode, u64>,
    files: HashMap<(FuseInode, FuseFileHandle), u64>,
    directories: HashMap<(FuseInode, FuseDirectoryHandle), u64>,
    cleanups: BTreeMap<u64, Arc<dyn FuseTreeCleanup>>,
    restores: BTreeMap<u64, Arc<dyn FuseModeRestore>>,
}

fn acquire<K: Eq + Hash>(table: &mut HashMap<K, u64>, key: K) -> Result<(), String> {
    let n = table.entry(key).or_default();
    *n = n
        .checked_add(1)
        .ok_or("ENOSPC: too many retained references")?;
    Ok(())
}

fn retire<K: Eq + Hash>(table: &mut HashMap<K, u64>, key: K, count: u64) -> Result<(), String> {
    let held = table
        .get_mut(&key)
        .ok_or("EBADF: reference does not belong to this invocation")?;
    *held = held
        .checked_sub(count)
        .ok_or("EINVAL: excess forget count")?;
    if *held == 0 {
        table.remove(&key);
    }
    Ok(())
}

fn entry(resources: &Mutex<Resources>, out: &mut Output, entry: &FuseEntry) -> Result<(), String> {
    acquire(&mut resources.lock().unwrap().lookups, entry.ino)?;
    out.entry(entry)
}

impl Resources {
    #[allow(deprecated, reason = "try_update requires Rust 1.95; MSRV is 1.88")]
    fn id() -> Result<u64, String> {
        use std::sync::atomic::{AtomicU64, Ordering};
        static NEXT: AtomicU64 = AtomicU64::new(1);
        NEXT.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |id| id.checked_add(1))
            .map_err(|_| "ENOSPC: FUSE lease IDs exhausted".into())
    }
    pub(crate) async fn destroy(self, fs: &dyn FuseFileSystem) -> Result<(), String> {
        let mut status = Ok(());
        for ((ino, fh), count) in self.files {
            for _ in 0..count {
                status = combine_cleanup(
                    status,
                    fs.release(ino, fh, &FuseReleaseOptions { discard: true }),
                );
            }
        }
        for ((ino, dh), count) in self.directories {
            for _ in 0..count {
                status = combine_cleanup(status, fs.releasedir(ino, dh));
            }
        }
        for (_, lease) in self.restores.into_iter().rev() {
            status = combine_cleanup(status, lease.restore().await);
        }
        for (_, lease) in self.cleanups.into_iter().rev() {
            status = combine_cleanup(status, lease.remove(&Default::default()).await);
        }
        for (ino, count) in self.lookups {
            status = combine_cleanup(status, fs.forget(ino, count));
        }
        status
    }
    fn cleanup(&mut self, lease: Option<Arc<dyn FuseTreeCleanup>>) -> Result<Option<u64>, String> {
        let Some(lease) = lease else { return Ok(None) };
        let id = Self::id()?;
        self.cleanups.insert(id, lease);
        Ok(Some(id))
    }
    fn restore(&mut self, lease: Option<Arc<dyn FuseModeRestore>>) -> Result<Option<u64>, String> {
        let Some(lease) = lease else { return Ok(None) };
        let id = Self::id()?;
        self.restores.insert(id, lease);
        Ok(Some(id))
    }
}

fn created(
    out: &mut Output,
    entry: FuseCreatedEntry,
    resources: &Mutex<Resources>,
) -> Result<(), String> {
    acquire(
        &mut resources.lock().unwrap().files,
        (entry.entry.ino, entry.fh),
    )?;
    self::entry(resources, out, &entry.entry)?;
    out.fh(entry.fh);
    out.byte(match entry.creation {
        FuseCreation::Created => 0,
        FuseCreation::Opened => 1,
        FuseCreation::Truncated => 2,
    });
    out.optional(
        resources.lock().unwrap().cleanup(entry.cleanup)?,
        Output::u64,
    );
    Ok(())
}

pub(crate) fn dispatch<'source>(
    fs: &dyn FuseFileSystem,
    resources: &Mutex<Resources>,
    frame: &[u8],
    cancel: &CancellationToken,
    source: impl FnMut(u32) -> Box<dyn FuseByteSource + 'source>,
) -> Result<Vec<u8>, String> {
    let mut r = Input(frame);
    let op = r.text()?;
    let controls = FuseOptions {
        cancel: Some(cancel),
        ..Default::default()
    };
    let mut out = Output::default();
    macro_rules! mutation {
        ($guards:expr) => {
            FuseMutationOptions {
                operation: controls.clone(),
                ..$guards.options()
            }
        };
    }
    match op {
        "pathLimits" => {
            r.end()?;
            let limits = fs.path_limits();
            for n in [
                limits.map(|l| l.max_path_bytes),
                limits.map(|l| l.max_path_components),
            ] {
                out.u32(n.and_then(|v| u32::try_from(v).ok()).unwrap_or(u32::MAX));
            }
        }
        "root" => {
            r.end()?;
            out.ino(fs.root());
        }
        "lookup" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            r.end()?;
            entry(resources, &mut out, &fs.lookup(parent, name, &controls)?)?;
        }
        "forget" => {
            let ino = r.ino()?;
            let count = r.u64()?;
            r.end()?;
            retire(&mut resources.lock().unwrap().lookups, ino, count)?;
            fs.forget(ino, count)?;
        }
        "getattr" => {
            let ino = r.ino()?;
            let fh = r.optional(Input::fh)?;
            if fh.is_some_and(|fh| !resources.lock().unwrap().files.contains_key(&(ino, fh))) {
                return Err("EBADF: unknown file handle".into());
            }
            let expected = r.optional(Input::revision)?;
            r.end()?;
            out.stat(&fs.getattr(ino, fh, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected })?)?;
        }
        "access" => {
            let ino = r.ino()?;
            let mask = r.u32()?;
            let synchronization = r.sync()?;
            let write_operation = r.write_op()?;
            let append_bytes = if r.0.is_empty() { None } else { Some(r.u64()?) };
            r.end()?;
            fs.access(
                ino,
                mask,
                &FuseAccessOptions {
                    operation: controls,
                    synchronization,
                    write_operation,
                    append_bytes,
                },
            )?;
        }
        "getpath" => {
            let ino = r.ino()?;
            r.end()?;
            return fs.getpath(ino, &controls);
        }
        "sameInode" => {
            let ino = r.ino()?;
            let other = r.ino()?;
            r.end()?;
            out.byte(match fs.same_inode(ino, other, &controls)? {
                None => 0,
                Some(true) => 1,
                Some(false) => 2,
            });
        }
        "open" => {
            let ino = r.ino()?;
            let open = FuseOpenOptions {
                access: r.access()?,
                special: r.special()?,
                synchronization: r.sync()?,
                write_operation: r.write_op()?,
            };
            let guards = r.guards()?;
            r.end()?;
            let fh = run_fuse_future(fs.open(ino, &open, &mutation!(guards)))?;
            acquire(&mut resources.lock().unwrap().files, (ino, fh))?;
            out.fh(fh);
        }
        "openSnapshot" => {
            let ino = r.ino()?;
            r.end()?;
            let fh = run_fuse_future(fs.open_snapshot(ino, &controls))?;
            acquire(&mut resources.lock().unwrap().files, (ino, fh))?;
            out.fh(fh);
        }
        "openReadRange" => {
            let ino = r.ino()?;
            let start = r.u64()?;
            let end_exclusive = r.optional(Input::u64)?;
            r.end()?;
            let fh = run_fuse_future(fs.open_read_range(ino, start, end_exclusive, &controls))?;
            acquire(&mut resources.lock().unwrap().files, (ino, fh))?;
            out.fh(fh);
        }
        "fileInfo" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            r.end()?;
            let info = fs.file_info(ino, fh, &controls)?;
            out.byte(match info.publication {
                None => 0,
                Some(FusePublicationMode::Conditional) => 1,
                Some(FusePublicationMode::Staged) => 2,
            });
            out.flag(info.seekable);
            out.flag(info.append_position);
            out.flag(info.whole_file);
        }
        "seekEnd" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            r.end()?;
            out.u64(fs.seek_end(ino, fh, &controls)?);
        }
        "probeRead" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            r.end()?;
            out.byte(match fs.probe_read(ino, fh, &controls)? {
                FuseReadiness::Ready => 0,
                FuseReadiness::Blocked => 1,
                FuseReadiness::Unknown => 2,
            });
        }
        "read" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            let offset = r.u64()?;
            let size = r.u32()? as usize;
            r.end()?;
            return fs.read(ino, fh, offset, size, &controls);
        }
        "write" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            let offset = r.u64()?;
            let bytes = r.bytes()?;
            let guards = r.guards()?;
            r.end()?;
            out.u32(
                fs.write(ino, fh, offset, bytes, &mutation!(guards))?
                    .try_into()
                    .map_err(|_| "EOVERFLOW: write count")?,
            );
        }
        "append" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            let bytes = r.bytes()?;
            let guards = r.guards()?;
            r.end()?;
            let result = fs.append(ino, fh, bytes, &mutation!(guards))?;
            out.u32(
                result
                    .count
                    .try_into()
                    .map_err(|_| "EOVERFLOW: append count")?,
            );
            out.optional(result.position, Output::u64);
        }
        "checkEntries" => {
            let guards = r.guards()?;
            r.end()?;
            fs.check_entries(&mutation!(guards))?;
        }
        "flush" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            r.end()?;
            fs.flush(ino, fh, &controls)?;
        }
        "fsync" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            let data_only = r.flag()?;
            r.end()?;
            fs.fsync(ino, fh, data_only, &controls)?;
        }
        "release" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            let discard = r.flag()?;
            r.end()?;
            retire(&mut resources.lock().unwrap().files, (ino, fh), 1)?;
            fs.release(ino, fh, &FuseReleaseOptions { discard })?;
        }
        "getxattr" => {
            let ino = r.ino()?;
            let name = r.text()?;
            r.end()?;
            let value = fs.getxattr(ino, name, &controls)?;
            out.flag(value.is_some());
            if let Some(bytes) = value {
                out.bytes(&bytes)?;
            }
        }
        "listxattr" => {
            let ino = r.ino()?;
            r.end()?;
            let names = fs.listxattr(ino, &controls)?;
            out.u32(
                names
                    .len()
                    .try_into()
                    .map_err(|_| "EOVERFLOW: too many extended attributes")?,
            );
            for name in names {
                out.bytes(name.as_bytes())?;
            }
        }
        "ioctl" => {
            let ino = r.ino()?;
            let fh = r.fh()?;
            let operation = r.text()?;
            let bytes = r.bytes()?;
            r.end()?;
            if !resources.lock().unwrap().files.contains_key(&(ino, fh)) {
                return Err("EBADF: unknown file handle".into());
            }
            return fs.ioctl(ino, fh, operation, bytes, &controls);
        }
        "confirmFollow" => {
            let proof = FuseFollowConfirmation {
                root: r.ino()?,
                link: FuseAncestorBinding { parent: r.ino()?, name: r.bytes()?.to_vec(), ino: r.ino()? },
                operand: r.bytes()?.to_vec(),
                canonical: r.bytes()?.to_vec(),
                confined: r.flag()?,
                follow_final: r.flag()?,
                allow_missing: r.flag()?,
                absolute_prefix: r.optional(|r| Ok(r.bytes()?.to_vec()))?,
            };
            r.end()?;
            let root = fs.root();
            let held = resources.lock().unwrap();
            for ino in [proof.root, proof.link.parent, proof.link.ino] {
                if ino != root && !held.lookups.contains_key(&ino) {
                    return Err("EBADF: symlink confirmation inode is not retained by this invocation".into());
                }
            }
            drop(held);
            fs.confirm_follow(&proof, &controls)?;
        }
        "readlink" => {
            let ino = r.ino()?;
            r.end()?;
            return fs.readlink(ino, &controls);
        }
        "opendir" => {
            let ino = r.ino()?;
            r.end()?;
            let dh = fs.opendir(ino, &controls)?;
            acquire(&mut resources.lock().unwrap().directories, (ino, dh))?;
            out.dh(dh);
        }
        "fsyncdir" => {
            let ino = r.ino()?;
            let dh = r.dh()?;
            if !resources.lock().unwrap().directories.contains_key(&(ino, dh)) {
                return Err("EBADF: unknown directory handle".into());
            }
            let data_only = r.flag()?;
            r.end()?;
            fs.fsyncdir(ino, dh, data_only, &controls)?;
        }
        "readdir" => {
            let ino = r.ino()?;
            let dh = r.dh()?;
            if !resources
                .lock()
                .unwrap()
                .directories
                .contains_key(&(ino, dh))
            {
                return Err("EBADF: unknown directory handle".into());
            }
            let offset = r.u64()?;
            let size = r.u32()? as usize;
            r.end()?;
            let page = fs.readdir(ino, dh, offset, size, &controls)?;
            if page.entries.len() > size {
                return Err("EIO: oversized directory page".into());
            }
            out.u32(page.entries.len() as u32);
            for e in page.entries {
                out.bytes(&e.name)?;
                out.byte(kind_byte(e.kind));
                out.u64(e.cookie);
            }
            out.flag(page.eof);
        }
        "releasedir" => {
            let ino = r.ino()?;
            let dh = r.dh()?;
            if !resources
                .lock()
                .unwrap()
                .directories
                .contains_key(&(ino, dh))
            {
                return Err("EBADF: unknown directory handle".into());
            }
            r.end()?;
            retire(&mut resources.lock().unwrap().directories, (ino, dh), 1)?;
            fs.releasedir(ino, dh)?;
        }
        "create" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            let flag = match r.byte()? {
                0 => FuseCreateFlag::Write,
                1 => FuseCreateFlag::WriteExclusive,
                2 => FuseCreateFlag::Append,
                3 => FuseCreateFlag::AppendExclusive,
                _ => return Err("EINVAL: create flag".into()),
            };
            let access = r.access()?;
            let synchronization = r.sync()?;
            let write_operation = r.write_op()?;
            let mode = r.optional(Input::u32)?;
            let own_cleanup = r.flag()?;
            let expected = r.expected()?;
            let guards = r.guards()?;
            r.end()?;
            let options = FuseCreateOptions {
                mutation: mutation!(guards),
                flag,
                access,
                synchronization,
                write_operation,
                mode,
                own_cleanup,
                expected,
            };
            created(
                &mut out,
                run_fuse_future(fs.create(parent, name, &options))?,
                resources,
            )?;
        }
        "createAnonymous" => {
            let parent = r.ino()?;
            let mode = r.u32()?;
            r.end()?;
            created(
                &mut out,
                run_fuse_future(fs.create_anonymous(parent, mode, &controls))?,
                resources,
            )?;
        }
        "mkdir" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            let mode = r.optional(Input::u32)?;
            let materialize = r.flag()?;
            let own_cleanup = r.flag()?;
            let restore_mode = r.optional(Input::u32)?;
            let expected = r.expected()?;
            let guards = r.guards()?;
            r.end()?;
            let options = FuseMkdirOptions {
                mutation: mutation!(guards),
                materialize,
                own_cleanup,
                restore_mode,
                expected,
            };
            let e = run_fuse_future(fs.mkdir(parent, name, mode, &options))?;
            entry(resources, &mut out, &e.entry)?;
            let mut leases = resources.lock().unwrap();
            out.optional(leases.cleanup(e.cleanup)?, Output::u64);
            out.optional(leases.restore(e.mode_restore)?, Output::u64);
        }
        "setattr" => {
            let ino = r.ino()?;
            let fh = r.optional(Input::fh)?;
            if fh.is_some_and(|fh| !resources.lock().unwrap().files.contains_key(&(ino, fh))) {
                return Err("EBADF: unknown file handle".into());
            }
            let attrs = r.attributes()?;
            let expected = r.optional(Input::revision)?;
            let guards = r.guards()?;
            r.end()?;
            out.stat(&run_fuse_future(fs.setattr(
                ino,
                &attrs,
                fh,
                &FuseSetattrOptions {
                    mutation: mutation!(guards),
                    expected,
                },
            ))?)?;
        }
        "checkLink" => {
            let source_parent = r.ino()?;
            let source_name = r.bytes()?;
            let target_parent = r.ino()?;
            let target_name = r.bytes()?;
            r.end()?;
            fs.check_link(source_parent, source_name, target_parent, target_name, &controls)?;
        }
        "link" => {
            let ino = r.ino()?;
            let parent = r.ino()?;
            let name = r.bytes()?;
            let expected = r.expected()?;
            let guards = r.guards()?;
            let backup = r.optional(|r| Ok((r.ino()?, r.bytes()?.to_vec(), r.optional(Input::revision)?, r.guards()?, r.flag()?)))?;
            r.end()?;
            entry(
                resources,
                &mut out,
                &run_fuse_future(fs.link(
                    ino,
                    parent,
                    name,
                    &FuseLinkOptions {
                        expected,
                        backup: backup.as_ref().map(|(parent, name, expected, guards, rename)| FusePublicationBackup {
                            parent: *parent, name: name.clone(), expected: expected.clone(), rename: *rename,
                            mutation: FuseMutationOptions { operation: controls.clone(), ..guards.options() },
                        }),
                        mutation: mutation!(guards),
                    },
                ))?,
            )?;
        }
        "symlink" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            let target = r.bytes()?;
            let guards = r.guards()?;
            r.end()?;
            entry(
                resources,
                &mut out,
                &run_fuse_future(fs.symlink(parent, name, target, &mutation!(guards)))?,
            )?;
        }
        "rename" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            let dest = r.ino()?;
            let new_name = r.bytes()?;
            let no_replace = r.flag()?;
            let guards = r.guards()?;
            r.end()?;
            run_fuse_future(fs.rename(
                parent,
                name,
                dest,
                new_name,
                &FuseRenameOptions {
                    no_replace,
                    mutation: mutation!(guards),
                },
            ))?;
        }
        "unlink" | "rmdir" | "removeRecursive" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            let expected = r.optional(Input::revision)?;
            let return_receipt = r.flag()?;
            let guards = r.guards()?;
            r.end()?;
            let opts = FuseRemoveOptions {
                expected,
                return_receipt,
                mutation: mutation!(guards),
            };
            if op == "removeRecursive" {
                run_fuse_future(fs.remove_recursive(parent, name, &opts))?;
            } else {
                let receipt = run_fuse_future(if op == "unlink" {
                    fs.unlink(parent, name, &opts)
                } else {
                    fs.rmdir(parent, name, &opts)
                })?;
                out.flag(receipt.is_some());
                if let Some(receipt) = receipt {
                    out.stat(&receipt.entry)?;
                    out.stat(&receipt.parent)?;
                }
            }
        }
        "removeTree" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            let expected = r.revision()?;
            let guards = r.guards()?;
            r.end()?;
            run_fuse_future(fs.remove_tree(
                parent,
                name,
                &FuseTreeRemoveOptions {
                    expected,
                    mutation: mutation!(guards),
                },
            ))?;
        }
        "prepareTreeCleanup" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            let ino = r.ino()?;
            let guards = r.guards()?;
            r.end()?;
            let lease =
                run_fuse_future(fs.prepare_tree_cleanup(parent, name, ino, &mutation!(guards)))?;
            out.u64(resources.lock().unwrap().cleanup(Some(lease))?.unwrap());
        }
        "checkTreeCleanup" => {
            let id = r.u64()?;
            let ino = r.ino()?;
            r.end()?;
            let lease = resources
                .lock()
                .unwrap()
                .cleanups
                .get(&id)
                .cloned()
                .ok_or("EBADF: unknown cleanup")?;
            fs.check_tree_cleanup(&lease, ino, &controls)?;
        }
        "cleanupRemove" | "cleanupClose" => {
            let id = r.u64()?;
            r.end()?;
            let lease = resources
                .lock()
                .unwrap()
                .cleanups
                .get(&id)
                .cloned()
                .ok_or("EBADF: unknown cleanup")?;
            let result = if op == "cleanupRemove" {
                run_fuse_future(lease.remove(&FuseCleanupOptions {
                    operation: controls,
                    ..Default::default()
                }))
            } else {
                run_fuse_future(lease.close())
            };
            resources.lock().unwrap().cleanups.remove(&id);
            result?;
        }
        "restore" => {
            let id = r.u64()?;
            r.end()?;
            let lease = resources
                .lock()
                .unwrap()
                .restores
                .get(&id)
                .cloned()
                .ok_or("EBADF: unknown mode restore")?;
            let result = run_fuse_future(lease.restore());
            resources.lock().unwrap().restores.remove(&id);
            result?;
        }
        "trashPut" => {
            let parent = r.ino()?;
            let name = r.bytes()?;
            r.end()?;
            run_fuse_future(fs.trash_put(parent, name, &controls))?;
        }
        "trashList" => {
            let ino = r.ino()?;
            r.end()?;
            let list = run_fuse_future(fs.trash_list(ino, &controls))?;
            out.u32(
                list.len()
                    .try_into()
                    .map_err(|_| "EOVERFLOW: trash item count")?,
            );
            for item in list {
                out.bytes(item.item.as_bytes())?;
                out.bytes(item.path.as_bytes())?;
                out.bytes(item.deletion_date.as_bytes())?;
            }
        }
        "trashRestore" => {
            let ino = r.ino()?;
            let item = r.text()?;
            r.end()?;
            run_fuse_future(fs.trash_restore(ino, item, &controls))?;
        }
        "publishBatch" => publication::batch(fs, resources, &mut r, controls, &mut out, source)?,
        "publish" | "publishSymlink" => {
            publication::dispatch(fs, resources, op, &mut r, controls, &mut out, source)?
        }
        _ => return Err(format!("ENOTSUP: unsupported FUSE operation {op}")),
    }
    Ok(out.0)
}

#[cfg(test)]
mod tests;
