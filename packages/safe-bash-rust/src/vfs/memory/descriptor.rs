use super::*;

// Only directories opened for reading track their location. Rename moves
// that location; unlink leaves final metadata without retaining the pathname.
#[derive(Debug)]
pub(super) struct DirectoryReadState {
    pub(super) _inode_charge: Arc<Reservation>,
    pub(super) generation: u64,
    pub(super) path: Option<String>,
    pub(super) stat: FileStat,
}

pub(super) struct RetainedDirectory {
    pub(super) _handle_charge: Option<Reservation>,
    pub(super) fs: MemoryVfs,
    pub(super) location: Arc<std::sync::Mutex<DirectoryReadState>>,
}

impl crate::vfs::FileReadHandle for RetainedDirectory {
    fn stat(&self) -> Result<FileStat, String> {
        let fs = self.fs.state.read().map_err(|e| e.to_string())?;
        let handle = self.location.lock().map_err(|e| e.to_string())?;
        match &handle.path {
            Some(p) => self
                .fs
                .resolved_metadata(&fs, p)
                .ok_or_else(|| "ESTALE: directory entry changed".into()),
            None => Ok(handle.stat.clone()),
        }
    }
    // Memory directories use the same end offset as the production ext4 directory model.
    fn seek_end(&self) -> Result<u64, String> {
        Ok(i64::MAX as u64)
    }
    fn read(&self, _: u64, _: usize) -> Result<Vec<u8>, String> {
        Err("EISDIR".into())
    }
}

pub(super) struct NullRead {
    pub(super) stat: FileStat,
    pub(super) _handle_charge: Reservation,
}

impl crate::vfs::FileReadHandle for NullRead {
    fn stat(&self) -> Result<FileStat, String> {
        Ok(self.stat.clone())
    }
    fn seek_end(&self) -> Result<u64, String> {
        Ok(0)
    }
    fn read(&self, _: u64, _: usize) -> Result<Vec<u8>, String> {
        Ok(Vec::new())
    }
}

#[derive(Debug)]
pub(super) struct DeviceInput {
    pub(super) _handle_charge: Reservation,
    pub(super) random: bool,
    pub(super) writable: bool,
}

impl crate::vfs::OpenRedirectFile for DeviceInput {
    fn is_stream(&self) -> bool {
        true
    }

    fn read_at(&self, _: usize, limit: usize) -> Result<Vec<u8>, String> {
        let mut bytes = vec![0; limit.min(65536)];
        if self.random {
            fill_random(&mut bytes)?;
        }
        Ok(bytes)
    }

    fn write_at(&self, _: Option<usize>, _: &[u8]) -> Result<(), String> {
        if self.writable {
            Ok(())
        } else {
            Err("EBADF: bad file descriptor".into())
        }
    }
}

/// Keeps the inode and its bytes charged to the filesystem after its last name disappears.
pub(crate) struct RetainedFile {
    pub(super) _handle_charge: Option<Reservation>,
    pub(super) fs: MemoryVfs,
    pub(super) ino: u64,
    pub(super) access: crate::vfs::RedirectAccess,
}

impl std::fmt::Debug for RetainedFile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_tuple("RetainedFile").field(&self.ino).finish()
    }
}

impl crate::vfs::OpenRedirectFile for RetainedFile {
    fn revision(&self) -> Option<u64> {
        Some(self.fs.generation())
    }

    fn stat(&self) -> Result<FileStat, String> {
        Ok(self.stat())
    }

    fn truncate_to(&self, len: usize) -> Result<(), String> {
        if self.access == crate::vfs::RedirectAccess::Read {
            return Err("EBADF: bad file descriptor".into());
        }
        self.truncate(len as u64)
    }

    fn read_at(&self, offset: usize, limit: usize) -> Result<Vec<u8>, String> {
        if !matches!(
            self.access,
            crate::vfs::RedirectAccess::Read | crate::vfs::RedirectAccess::ReadWrite
        ) {
            return Err("EBADF: bad file descriptor".into());
        }
        Ok(self.read(offset as u64, limit))
    }

    fn write_at(&self, offset: Option<usize>, bytes: &[u8]) -> Result<(), String> {
        if self.access == crate::vfs::RedirectAccess::Read {
            return Err("EBADF: bad file descriptor".into());
        }
        self.write(offset.map(|n| n as u64), bytes).map(|_| ())
    }
}

impl MemoryVfs {
    pub(crate) fn retain_file(&self, path: &str) -> Result<RetainedFile, String> {
        let mut state = self.state.write().map_err(|e| e.to_string())?;
        let path = Self::resolve_symlinks_locked(&state, path, true).map_err(|e| e.message)?;
        let ino = match state.nodes.get(&path) {
            Some(&MemoryNode::File { ino }) => ino,
            Some(MemoryNode::Directory { .. }) => {
                return Err("EISDIR: illegal operation on a directory".into());
            }
            _ => return Err("ENOENT: missing regular file".into()),
        };
        let handle_charge = state.ledger.reserve(0, 0, 1)?;
        state.files.get_mut(&ino).unwrap().opens += 1;
        Ok(RetainedFile {
            _handle_charge: Some(handle_charge),
            fs: self.clone(),
            ino,
            access: crate::vfs::RedirectAccess::ReadWrite,
        })
    }
}

impl crate::vfs::FileReadHandle for RetainedFile {
    fn stat(&self) -> Result<FileStat, String> {
        Ok(self.stat())
    }
    fn seek_end(&self) -> Result<u64, String> {
        Ok(self.stat().size as u64)
    }
    fn read(&self, offset: u64, maximum: usize) -> Result<Vec<u8>, String> {
        Ok(self.read(offset, maximum))
    }
}

impl RetainedFile {
    pub(crate) fn stat(&self) -> FileStat {
        let state = self.fs.state.read().unwrap();
        self.stat_locked(&state)
    }

    pub(super) fn stat_locked(&self, state: &MemoryState) -> FileStat {
        let file = &state.files[&self.ino];
        FileStat {
            revision: Some(file.revision),
            nlink: Some(
                usize::from(file.linked) + state.extra_links.get(&self.ino).map_or(0, |g| g.extra),
            ),
            uid: Some(0),
            gid: Some(0),
            io_block_size: Some(65536),
            preferred_io_block_size: Some(4096),
            filesystem_type: Some("memory".into()),
            identity: Some(EntryIdentity::Memory(self.fs.id, self.ino)),
            allocated_bytes: None,
            kind: VfsEntryKind::File,
            size: file.data.len() as u64,
            mode: file.mode,
            atime_ms: file.atime_ms,
            mtime_ms: file.mtime_ms,
            ctime_ms: Some(file.ctime_ms),
            birthtime_ms: Some(file.birthtime_ms),
        }
    }

    pub(crate) fn read(&self, offset: u64, size: usize) -> Vec<u8> {
        let mut state = self.fs.state.write().unwrap();
        let file = state.files.get_mut(&self.ino).unwrap();
        file.atime_ms = crate::vfs::now_ms();
        let data = &file.data;
        let start = offset.min(data.len() as u64) as usize;
        data[start..start.saturating_add(size).min(data.len())].to_vec()
    }

    pub(crate) fn write(&self, offset: Option<u64>, data: &[u8]) -> Result<usize, String> {
        let mut state = self.fs.state.write().unwrap();
        self.write_locked(&mut state, offset, data)
    }

    pub(super) fn write_locked(
        &self,
        state: &mut MemoryState,
        offset: Option<u64>,
        data: &[u8],
    ) -> Result<usize, String> {
        let size = state.files[&self.ino].data.len();
        let start = offset.unwrap_or(size as u64);
        let end = usize::try_from(start)
            .ok()
            .and_then(|n| n.checked_add(data.len()))
            .ok_or("EFBIG: file too large")?;
        self.resize_locked(state, size.max(end), false)?;
        Arc::get_mut(&mut state.files.get_mut(&self.ino).unwrap().data).unwrap()
            [end - data.len()..end]
            .copy_from_slice(data);
        Ok(end)
    }

    pub(crate) fn truncate(&self, size: u64) -> Result<(), String> {
        let mut state = self.fs.state.write().unwrap();
        self.resize_locked(
            &mut state,
            usize::try_from(size).map_err(|_| "EFBIG: file too large")?,
            true,
        )
    }

    pub(super) fn resize_locked(&self, state: &mut MemoryState, size: usize, exact: bool) -> Result<(), String> {
        if size > state.limits.max_file_bytes || size > isize::MAX as usize {
            return Err("EFBIG: file too large".into());
        }
        let file = state.files.get_mut(&self.ino).unwrap();
        let total = (state.total_bytes - file.data.len())
            .checked_add(size)
            .ok_or("ENOSPC: byte limit exceeded")?;
        if total > state.limits.max_total_bytes {
            return Err("ENOSPC: byte limit exceeded".into());
        }
        file.resize_data(size, &state.limits, state.total_bytes, exact)?;
        file.publication = None;
        file.mtime_ms = crate::vfs::now_ms();
        file.status_changed(file.mtime_ms);
        state.total_bytes = total;
        self.fs.bump_generation();
        Ok(())
    }
}

impl Drop for RetainedFile {
    fn drop(&mut self) {
        let mut state = self.fs.state.write().unwrap();
        let file = state.files.get_mut(&self.ino).unwrap();
        file.opens -= 1;
        if !file.linked && file.opens == 0 {
            if file.anonymous {
                state.anonymous_entries -= 1;
            }
            state.total_bytes -= state.files.remove(&self.ino).unwrap().data.len();
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::vfs::fuse::*;
    use crate::vfs::fuse_runtime::*;
    use crate::{MemoryVfs, MemoryVfsLimits};

    #[test]
    fn replacing_a_snapshot_does_not_retarget_a_retained_directory() {
        let storage = MemoryVfs::new();
        let fs = storage.fuse();
        let dir = run_fuse_future(fs.mkdir(fs.root(), b"dir", Some(0o750), &Default::default()))
            .unwrap()
            .entry;
        let handle = fs.opendir(dir.ino, &Default::default()).unwrap();
        let mut snapshot = storage.export_entries().unwrap();
        snapshot[0].mode = 0o40500;
        storage.replace_entries(&snapshot).unwrap();
        let current = fs.lookup(fs.root(), b"dir", &Default::default()).unwrap();
        let retained = fs
            .getattr(dir.ino, None, &Default::default())
            .unwrap()
            .metadata;
        assert_eq!(
            (retained.identity, retained.mode, retained.nlink),
            (dir.stat.metadata.identity, dir.stat.metadata.mode, Some(0))
        );
        assert_eq!(current.stat.metadata.mode & 0o7777, 0o500);
        assert_ne!(current.ino, dir.ino);
        fs.releasedir(dir.ino, handle).unwrap();
        fs.forget(dir.ino, 1).unwrap();
        fs.forget(current.ino, 1).unwrap();
    }

    #[test]
    fn snapshot_replacement_counts_open_file_bytes_before_installing_names() {
        for limit in [7, 8] {
            let storage = MemoryVfs::with_limits(MemoryVfsLimits {
                max_total_bytes: limit,
                ..Default::default()
            })
            .unwrap();
            let fs = storage.fuse();
            run_fuse_future(write_fuse_file(&fs, b"/old", b"four", &Default::default())).unwrap();
            let mut reader = run_fuse_future(open_fuse_file(
                &fs,
                b"/old",
                &FuseOpenOptions {
                    access: FuseAccess::Read,
                    synchronization: None,
                    special: None,
                    write_operation: None,
                },
                &Default::default(),
            ))
            .unwrap();
            let mut snapshot = storage.export_entries().unwrap();
            snapshot[0].path = "/new".into();
            let result = storage.replace_entries(&snapshot);
            if limit == 7 {
                assert!(result.unwrap_err().starts_with("ENOSPC:"));
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs, b"/old", &Default::default())).unwrap(),
                    b"four"
                );
                assert!(
                    fs.lookup(fs.root(), b"new", &Default::default())
                        .unwrap_err()
                        .starts_with("ENOENT:")
                );
            } else {
                result.unwrap();
                run_fuse_future(write_fuse_file(&fs, b"/new", b"five", &Default::default()))
                    .unwrap();
                assert!(
                    fs.lookup(fs.root(), b"old", &Default::default())
                        .unwrap_err()
                        .starts_with("ENOENT:")
                );
                assert!(
                    run_fuse_future(write_fuse_file(&fs, b"/another", b"x", &Default::default()))
                        .unwrap_err()
                        .starts_with("ENOSPC:")
                );
            }
            assert_eq!(
                fs.read(reader.path.entry.ino, reader.fh, 0, 4, &Default::default())
                    .unwrap(),
                b"four"
            );
            reader.release(&Default::default()).unwrap();
            if limit == 8 {
                run_fuse_future(write_fuse_file(
                    &fs,
                    b"/another",
                    b"four",
                    &Default::default(),
                ))
                .unwrap();
            }
        }
    }

    #[test]
    fn exclusive_output_acquisition_cannot_truncate_another_openers_file() {
        let fs = MemoryVfs::new().fuse();
        let options = OpenFuseOutputOptions {
            flag: FuseCreateFlag::WriteExclusive,
            mode: 0o600,
            ..Default::default()
        };
        let start = std::sync::Barrier::new(4);
        let winner = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..4u8)
                .map(|index| {
                    let (fs, options, start) = (&fs, &options, &start);
                    scope.spawn(move || {
                        start.wait();
                        (
                            index,
                            run_fuse_future(write_fuse_file(fs, b"/output", &[index], options)),
                        )
                    })
                })
                .collect();
            let mut winners = Vec::new();
            for job in jobs {
                let (index, result) = job.join().unwrap();
                match result {
                    Ok(()) => winners.push(index),
                    Err(reason) => assert!(reason.starts_with("EEXIST:"), "{reason}"),
                }
            }
            assert_eq!(winners.len(), 1);
            winners[0]
        });
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs, b"/output", &Default::default())).unwrap(),
            [winner]
        );
        assert_eq!(
            stat_fuse_path(&fs, b"/output", &Default::default())
                .unwrap()
                .metadata
                .mode
                & 0o777,
            0o600
        );
        run_fuse_future(symlink_fuse_path(
            &fs,
            b"/missing",
            b"/link",
            &Default::default(),
        ))
        .unwrap();
        assert!(
            run_fuse_future(write_fuse_file(&fs, b"/link", b"bad", &options))
                .unwrap_err()
                .starts_with("EEXIST:")
        );
        assert!(
            fs.lookup(fs.root(), b"missing", &Default::default())
                .unwrap_err()
                .starts_with("ENOENT:")
        );
    }

    #[test]
    fn unlinked_file_remains_charged_until_last_handle_closes() {
        let fs = MemoryVfs::with_limits(MemoryVfsLimits {
            max_total_bytes: 7,
            ..Default::default()
        })
        .unwrap()
        .fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/entry",
            b"abcd",
            &Default::default(),
        ))
        .unwrap();
        let entry = fs.lookup(fs.root(), b"entry", &Default::default()).unwrap();
        let options = FuseOpenOptions {
            access: FuseAccess::ReadWrite,
            synchronization: None,
            special: None,
            write_operation: None,
        };
        let a = run_fuse_future(fs.open(entry.ino, &options, &Default::default())).unwrap();
        let b = run_fuse_future(fs.open(entry.ino, &options, &Default::default())).unwrap();
        run_fuse_future(fs.unlink(fs.root(), b"entry", &Default::default())).unwrap();
        fs.forget(entry.ino, 1).unwrap();
        run_fuse_future(write_fuse_file(&fs, b"/entry", b"new", &Default::default())).unwrap();
        assert!(
            fs.append(entry.ino, a, b"!", &Default::default())
                .unwrap_err()
                .starts_with("ENOSPC:")
        );
        fs.release(entry.ino, a, &Default::default()).unwrap();
        assert!(
            run_fuse_future(write_fuse_file(&fs, b"/other", b"x", &Default::default()))
                .unwrap_err()
                .starts_with("ENOSPC:")
        );
        assert_eq!(
            fs.read(entry.ino, b, 0, 4, &Default::default()).unwrap(),
            b"abcd"
        );
        fs.release(entry.ino, b, &Default::default()).unwrap();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/other",
            b"1234",
            &Default::default(),
        ))
        .unwrap();
    }
}
