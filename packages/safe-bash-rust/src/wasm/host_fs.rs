use crate::vfs::fuse::*;
use crate::vfs::fuse_wire::wire::{Input, Output, kind_from_byte};
use std::collections::BTreeMap;
use std::future::Future;
use std::sync::{Arc, Mutex};

#[repr(C)]
struct Field {
    ptr: *const u8,
    len: usize,
}
impl From<&[u8]> for Field {
    fn from(b: &[u8]) -> Self {
        Self {
            ptr: b.as_ptr(),
            len: b.len(),
        }
    }
}
#[repr(C)]
pub struct Request {
    operation: Field,
    path: Field,
    data: Field,
    flags: u32,
    mode: u32,
}
#[repr(C)]
pub struct Reply {
    pub(super) ptr: *mut u8,
    pub(super) len: usize,
}
type Callback = unsafe extern "C" fn(*const Request, *mut Reply, u32) -> i32;
impl Reply {
    pub(super) fn empty() -> Self {
        Self {
            ptr: std::ptr::null_mut(),
            len: 0,
        }
    }
    pub(super) unsafe fn take(self, status: i32) -> Result<Vec<u8>, String> {
        let value = if self.len == 0 {
            Vec::new()
        } else if !super::valid_span(self.ptr as usize, self.len) {
            return Err("EIO: invalid host reply buffer".into());
        } else {
            unsafe { Vec::from_raw_parts(self.ptr, self.len, self.len) }
        };
        if status == 0 {
            Ok(value)
        } else {
            Err(String::from_utf8(value).unwrap_or_else(|_| "EIO: invalid host diagnostic".into()))
        }
    }
}

#[derive(Clone, Debug)]
struct HostFs {
    call: Callback,
    root: FuseInode,
    fsync: bool,
    symlink_publication: bool,
    path_limits: Option<FusePathLimits>,
    cleanup_ids: Arc<Mutex<BTreeMap<usize, u64>>>,
}
mod publication;
impl HostFs {
    fn publication_backup(&self, w: &mut Output, backup: Option<&FusePublicationBackup<'_>>) -> Result<(), String> {
        w.flag(backup.is_some());
        if let Some(backup) = backup {
            w.ino(backup.parent);
            w.bytes(&backup.name)?;
            w.opt_host_rev(self.root.scope, backup.expected.as_ref())?;
            backup.mutation.operation.check()?;
            w.guards(self.root.scope, &backup.mutation)?;
            w.flag(backup.rename);
        }
        Ok(())
    }
    fn publication_options(
        &self,
        w: &mut Output,
        o: &FusePublicationOptions<'_>,
    ) -> Result<(), String> {
        if o.preserve_identity && o.backup.as_ref().is_some_and(|b| b.rename) {
            return Err("EINVAL: backup cannot preserve target identity".into());
        }
        w.opt_host_rev(self.root.scope, o.expected.as_ref())?;
        w.optional(o.max_bytes, Output::u64);
        w.optional(o.mode, Output::u32);
        w.optional(o.atime_ns, Output::i128);
        w.optional(o.mtime_ns, Output::i128);
        w.flag(o.own_cleanup);
        w.flag(o.preserve_identity);
        self.publication_backup(w, o.backup.as_ref())?;
        w.u32(
            o.remove
                .len()
                .try_into()
                .map_err(|_| "EOVERFLOW: publication removals")?,
        );
        for e in o.remove {
            w.ino(e.parent);
            w.bytes(&e.name)?;
            w.opt_host_rev(self.root.scope, e.expected.as_ref())?;
        }
        w.guards(self.root.scope, &o.mutation)
    }
    fn request<T>(
        &self,
        op: &str,
        build: impl FnOnce(&mut Output) -> Result<(), String>,
        decode: impl FnOnce(&mut Input<'_>) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut data = Output::default();
        data.bytes(op.as_bytes())?;
        build(&mut data)?;
        let req = Request {
            operation: b"fuse".as_slice().into(),
            path: b"".as_slice().into(),
            data: data.0.as_slice().into(),
            flags: 0,
            mode: 0,
        };
        let mut reply = Reply::empty();
        let status = unsafe { (self.call)(&req, &mut reply, 0) };
        let bytes = unsafe { reply.take(status) }?;
        let mut r = Input(&bytes);
        let v = decode(&mut r)?;
        r.end()?;
        Ok(v)
    }
    fn entry(&self, r: &mut Input<'_>) -> Result<FuseEntry, String> {
        r.host_entry(self.root.scope)
    }
    fn file_handle(&self, r: &mut Input<'_>) -> Result<FuseFileHandle, String> {
        let h = r.fh()?;
        if h.scope != self.root.scope {
            return Err("EIO: foreign host file handle".into());
        }
        Ok(h)
    }
    fn created(&self, r: &mut Input<'_>) -> Result<FuseCreatedEntry, String> {
        let entry = self.entry(r)?;
        let fh = self.file_handle(r)?;
        let creation = match r.byte()? {
            0 => FuseCreation::Created,
            1 => FuseCreation::Opened,
            2 => FuseCreation::Truncated,
            _ => return Err("EIO: invalid creation result".into()),
        };
        let cleanup = r.optional(Input::u64)?.map(|id| self.cleanup(id));
        Ok(FuseCreatedEntry {
            entry,
            fh,
            creation,
            cleanup,
        })
    }
    fn cleanup(&self, id: u64) -> Arc<dyn FuseTreeCleanup> {
        let lease = Arc::new(HostLease {
            fs: self.clone(),
            id,
        });
        self.cleanup_ids
            .lock()
            .unwrap()
            .insert(Arc::as_ptr(&lease) as usize, id);
        lease
    }
    fn remove<'a>(
        &'a self,
        op: &'static str,
        parent: FuseInode,
        name: &'a [u8],
        o: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        Box::pin(async move {
            self.request(
                op,
                |w| {
                    w.ino(parent);
                    w.bytes(name)?;
                    w.opt_host_rev(self.root.scope, o.expected.as_ref())?;
                    w.flag(o.return_receipt);
                    w.guards(self.root.scope, &o.mutation)
                },
                |r| {
                    r.optional(|r| {
                        Ok(FuseRemovalReceipt {
                            entry: r.host_stat(parent)?,
                            parent: r.host_stat(parent)?,
                        })
                    })
                },
            )
        })
    }
}
#[derive(Debug)]
struct HostLease {
    fs: HostFs,
    id: u64,
}
impl Drop for HostLease {
    fn drop(&mut self) {
        self.fs
            .cleanup_ids
            .lock()
            .unwrap()
            .remove(&(self as *const Self as usize));
    }
}
impl FuseTreeCleanup for HostLease {
    fn remove<'a>(&'a self, o: &'a FuseCleanupOptions<'a>) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            o.operation.check()?;
            if !o.observations.is_empty() {
                return Err("ENOTSUP: conditional cleanup unavailable across host boundary".into());
            }
            self.fs.request(
                "cleanupRemove",
                |w| {
                    w.u64(self.id);
                    Ok(())
                },
                |_| Ok(()),
            )
        })
    }
    fn close(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move {
            self.fs.request(
                "cleanupClose",
                |w| {
                    w.u64(self.id);
                    Ok(())
                },
                |_| Ok(()),
            )
        })
    }
}
impl FuseModeRestore for HostLease {
    fn restore(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move {
            self.fs.request(
                "restore",
                |w| {
                    w.u64(self.id);
                    Ok(())
                },
                |_| Ok(()),
            )
        })
    }
}
impl FuseFileSystem for HostFs {
    fn root(&self) -> FuseInode {
        self.root
    }
    fn destroy(&self) -> FuseFuture<'_, ()> {
        Box::pin(async move { self.request("destroy", |_| Ok(()), |_| Ok(())) })
    }
    fn lookup(&self, p: FuseInode, n: &[u8], o: &FuseOptions<'_>) -> Result<FuseEntry, String> {
        o.check()?;
        self.request(
            "lookup",
            |w| {
                w.ino(p);
                w.bytes(n)
            },
            |r| self.entry(r),
        )
    }
    fn forget(&self, i: FuseInode, c: u64) -> Result<(), String> {
        self.request(
            "forget",
            |w| {
                w.ino(i);
                w.u64(c);
                Ok(())
            },
            |_| Ok(()),
        )
    }
    fn access(&self, i: FuseInode, m: u32, o: &FuseAccessOptions<'_>) -> Result<(), String> {
        o.operation.check()?;
        self.request(
            "access",
            |w| {
                w.ino(i);
                w.u32(m);
                w.sync(o.synchronization);
                w.write_op(o.write_operation);
                if let Some(bytes) = o.append_bytes { w.u64(bytes); }
                Ok(())
            },
            |_| Ok(()),
        )
    }
    fn getattr(
        &self,
        i: FuseInode,
        h: Option<FuseFileHandle>,
        o: &crate::vfs::fuse::FuseGetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        o.operation.check()?;
        self.request(
            "getattr",
            |w| {
                w.ino(i);
                w.optional(h, Output::fh);
                w.opt_host_rev(self.root.scope, o.expected.as_ref())?;
                Ok(())
            },
            |r| r.host_stat(i),
        )
    }
    fn getpath(&self, i: FuseInode, o: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        o.check()?;
        self.request(
            "getpath",
            |w| {
                w.ino(i);
                Ok(())
            },
            rest,
        )
    }
    fn same_inode(
        &self,
        i: FuseInode,
        other: FuseInode,
        o: &FuseOptions<'_>,
    ) -> Result<Option<bool>, String> {
        o.check()?;
        self.request(
            "sameInode",
            |w| {
                w.ino(i);
                w.ino(other);
                Ok(())
            },
            |r| match r.byte()? {
                0 => Ok(None),
                1 => Ok(Some(true)),
                2 => Ok(Some(false)),
                _ => Err("EIO: invalid inode comparison".into()),
            },
        )
    }
    fn open<'a>(
        &'a self,
        i: FuseInode,
        o: &'a FuseOpenOptions,
        g: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            self.request(
                "open",
                |w| {
                    w.ino(i);
                    w.access(o.access);
                    w.byte(match o.special {
                        None => 0,
                        Some(FuseSpecialType::Character) => 1,
                        Some(FuseSpecialType::Fifo) => 2,
                        Some(FuseSpecialType::Socket) => 3,
                        Some(FuseSpecialType::Block) => 4,
                    });
                    w.sync(o.synchronization);
                    w.write_op(o.write_operation);
                    w.guards(self.root.scope, g)
                },
                |r| self.file_handle(r),
            )
        })
    }
    fn open_snapshot<'a>(
        &'a self,
        i: FuseInode,
        o: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            o.check()?;
            self.request(
                "openSnapshot",
                |w| {
                    w.ino(i);
                    Ok(())
                },
                |r| self.file_handle(r),
            )
        })
    }
    fn open_read_range<'a>(
        &'a self,
        i: FuseInode,
        start: u64,
        end_exclusive: Option<u64>,
        o: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseFileHandle> {
        Box::pin(async move {
            o.check()?;
            self.request(
                "openReadRange",
                |w| {
                    w.ino(i);
                    w.u64(start);
                    w.optional(end_exclusive, Output::u64);
                    Ok(())
                },
                |r| self.file_handle(r),
            )
        })
    }
    fn file_info(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<FuseFileInfo, String> {
        o.check()?;
        self.request(
            "fileInfo",
            |w| {
                w.ino(i);
                w.fh(h);
                Ok(())
            },
            |r| {
                Ok(FuseFileInfo {
                    publication: match r.byte()? {
                        0 => None,
                        1 => Some(FusePublicationMode::Conditional),
                        2 => Some(FusePublicationMode::Staged),
                        _ => return Err("EIO: invalid publication mode".into()),
                    },
                    seekable: r.flag()?,
                    append_position: r.flag()?,
                    whole_file: r.flag()?,
                })
            },
        )
    }
    fn seek_end(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<u64, String> {
        o.check()?;
        self.request(
            "seekEnd",
            |w| {
                w.ino(i);
                w.fh(h);
                Ok(())
            },
            |r| r.u64(),
        )
    }
    fn probe_read(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseOptions<'_>,
    ) -> Result<FuseReadiness, String> {
        o.check()?;
        self.request(
            "probeRead",
            |w| {
                w.ino(i);
                w.fh(h);
                Ok(())
            },
            |r| match r.byte()? {
                0 => Ok(FuseReadiness::Ready),
                1 => Ok(FuseReadiness::Blocked),
                2 => Ok(FuseReadiness::Unknown),
                _ => Err("EIO: invalid read readiness".into()),
            },
        )
    }
    fn read(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        off: u64,
        size: usize,
        o: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        o.check()?;
        self.request(
            "read",
            |w| {
                w.ino(i);
                w.fh(h);
                w.u64(off);
                w.u32(size.try_into().map_err(|_| "EOVERFLOW: read size")?);
                Ok(())
            },
            |r| {
                if r.0.len() > size {
                    return Err("EIO: oversized host read".into());
                }
                rest(r)
            },
        )
    }
    fn write(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        off: u64,
        b: &[u8],
        o: &FuseMutationOptions<'_>,
    ) -> Result<usize, String> {
        self.request(
            "write",
            |w| {
                w.ino(i);
                w.fh(h);
                w.u64(off);
                w.bytes(b)?;
                w.guards(self.root.scope, o)
            },
            |r| {
                let n = r.u32()? as usize;
                if n > b.len() {
                    return Err("EIO: invalid host write count".into());
                }
                Ok(n)
            },
        )
    }
    fn append(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        b: &[u8],
        o: &FuseMutationOptions<'_>,
    ) -> Result<FuseAppendResult, String> {
        self.request(
            "append",
            |w| {
                w.ino(i);
                w.fh(h);
                w.bytes(b)?;
                w.guards(self.root.scope, o)
            },
            |r| {
                let count = r.u32()? as usize;
                if count > b.len() {
                    return Err("EIO: invalid host append count".into());
                }
                Ok(FuseAppendResult {
                    count,
                    position: r.optional(Input::u64)?,
                })
            },
        )
    }
    fn check_entries(&self, o: &FuseMutationOptions<'_>) -> Result<(), String> {
        self.request("checkEntries", |w| w.guards(self.root.scope, o), |_| Ok(()))
    }
    fn flush(&self, i: FuseInode, h: FuseFileHandle, o: &FuseOptions<'_>) -> Result<(), String> {
        o.check()?;
        self.request(
            "flush",
            |w| {
                w.ino(i);
                w.fh(h);
                Ok(())
            },
            |_| Ok(()),
        )
    }
    fn fsync(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        data_only: bool,
        o: &FuseOptions<'_>,
    ) -> Result<(), String> {
        o.check()?;
        self.request(
            "fsync",
            |w| {
                w.ino(i);
                w.fh(h);
                w.flag(data_only);
                Ok(())
            },
            |_| Ok(()),
        )
    }
    fn release(
        &self,
        i: FuseInode,
        h: FuseFileHandle,
        o: &FuseReleaseOptions,
    ) -> Result<(), String> {
        self.request(
            "release",
            |w| {
                w.ino(i);
                w.fh(h);
                w.flag(o.discard);
                Ok(())
            },
            |_| Ok(()),
        )
    }
    fn getxattr(
        &self,
        ino: FuseInode,
        name: &str,
        options: &FuseOptions<'_>,
    ) -> Result<Option<Vec<u8>>, String> {
        options.check()?;
        self.request(
            "getxattr",
            |w| {
                w.ino(ino);
                w.bytes(name.as_bytes())
            },
            |r| r.optional(|r| Ok(r.bytes()?.to_vec())),
        )
    }
    fn listxattr(&self, ino: FuseInode, options: &FuseOptions<'_>) -> Result<Vec<String>, String> {
        options.check()?;
        self.request(
            "listxattr",
            |w| {
                w.ino(ino);
                Ok(())
            },
            |r| r.list(|r| Ok(r.text()?.to_owned())),
        )
    }
    fn ioctl(
        &self,
        ino: FuseInode,
        fh: FuseFileHandle,
        operation: &str,
        input: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<Vec<u8>, String> {
        options.check()?;
        self.request(
            "ioctl",
            |w| {
                w.ino(ino);
                w.fh(fh);
                w.bytes(operation.as_bytes())?;
                w.bytes(input)
            },
            rest,
        )
    }
    fn confirm_follow(&self, proof: &FuseFollowConfirmation, controls: &FuseOptions<'_>) -> Result<(), String> {
        controls.check()?;
        if [proof.root, proof.link.parent, proof.link.ino].iter().any(|ino| ino.scope != self.root.scope) {
            return Err("EBADF: foreign symlink confirmation inode".into());
        }
        self.request("confirmFollow", |w| {
            w.ino(proof.root);
            w.ino(proof.link.parent);
            w.bytes(&proof.link.name)?;
            w.ino(proof.link.ino);
            w.bytes(&proof.operand)?;
            w.bytes(&proof.canonical)?;
            w.flag(proof.confined);
            w.flag(proof.follow_final);
            w.flag(proof.allow_missing);
            w.flag(proof.absolute_prefix.is_some());
            if let Some(prefix) = &proof.absolute_prefix { w.bytes(prefix)?; }
            Ok(())
        }, |_| Ok(()))
    }
    fn readlink(&self, i: FuseInode, o: &FuseOptions<'_>) -> Result<Vec<u8>, String> {
        o.check()?;
        self.request(
            "readlink",
            |w| {
                w.ino(i);
                Ok(())
            },
            rest,
        )
    }
    fn opendir(&self, i: FuseInode, o: &FuseOptions<'_>) -> Result<FuseDirectoryHandle, String> {
        o.check()?;
        self.request(
            "opendir",
            |w| {
                w.ino(i);
                Ok(())
            },
            |r| {
                let handle = r.dh()?;
                if handle.scope != self.root.scope {
                    return Err("EIO: foreign host directory handle".into());
                }
                Ok(handle)
            },
        )
    }
    fn fsyncdir(
        &self, ino: FuseInode, dh: FuseDirectoryHandle, data_only: bool, options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        self.request(
            "fsyncdir",
            |w| { w.ino(ino); w.dh(dh); w.flag(data_only); Ok(()) },
            |_| Ok(()),
        )
    }
    fn readdir(
        &self,
        i: FuseInode,
        h: FuseDirectoryHandle,
        offset: u64,
        max: usize,
        o: &FuseOptions<'_>,
    ) -> Result<FuseDirectoryPage, String> {
        o.check()?;
        self.request(
            "readdir",
            |w| {
                w.ino(i);
                w.dh(h);
                w.u64(offset);
                w.u32(
                    max.try_into()
                        .map_err(|_| "EOVERFLOW: directory page size")?,
                );
                Ok(())
            },
            |r| {
                let count = r.u32()? as usize;
                if count > max {
                    return Err("EIO: oversized directory page".into());
                }
                let mut entries = Vec::new();
                for _ in 0..count {
                    entries.push(FuseDirectoryEntry {
                        name: r.bytes()?.to_vec(),
                        kind: kind_from_byte(r.byte()?)?,
                        cookie: r.u64()?,
                    });
                }
                Ok(FuseDirectoryPage {
                    entries,
                    eof: r.flag()?,
                })
            },
        )
    }
    fn releasedir(&self, i: FuseInode, h: FuseDirectoryHandle) -> Result<(), String> {
        self.request(
            "releasedir",
            |w| {
                w.ino(i);
                w.dh(h);
                Ok(())
            },
            |_| Ok(()),
        )
    }
    fn create<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        o: &'a FuseCreateOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            self.request(
                "create",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.byte(match o.flag {
                        FuseCreateFlag::Write => 0,
                        FuseCreateFlag::WriteExclusive => 1,
                        FuseCreateFlag::Append => 2,
                        FuseCreateFlag::AppendExclusive => 3,
                    });
                    w.access(o.access);
                    w.sync(o.synchronization);
                    w.write_op(o.write_operation);
                    w.optional(o.mode, Output::u32);
                    w.flag(o.own_cleanup);
                    w.expected(self.root.scope, &o.expected)?;
                    w.guards(self.root.scope, &o.mutation)
                },
                |r| self.created(r),
            )
        })
    }
    fn create_anonymous<'a>(
        &'a self,
        p: FuseInode,
        m: u32,
        o: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, FuseCreatedEntry> {
        Box::pin(async move {
            o.check()?;
            self.request(
                "createAnonymous",
                |w| {
                    w.ino(p);
                    w.u32(m);
                    Ok(())
                },
                |r| self.created(r),
            )
        })
    }
    fn mkdir<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        m: Option<u32>,
        o: &'a FuseMkdirOptions<'a>,
    ) -> FuseFuture<'a, FuseDirectoryCreation> {
        Box::pin(async move {
            self.request(
                "mkdir",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.optional(m, Output::u32);
                    w.flag(o.materialize);
                    w.flag(o.own_cleanup);
                    w.optional(o.restore_mode, Output::u32);
                    w.expected(self.root.scope, &o.expected)?;
                    w.guards(self.root.scope, &o.mutation)
                },
                |r| {
                    Ok(FuseDirectoryCreation {
                        entry: self.entry(r)?,
                        cleanup: r.optional(Input::u64)?.map(|id| self.cleanup(id)),
                        mode_restore: r.optional(Input::u64)?.map(|id| {
                            let lease = Arc::new(HostLease {
                                fs: self.clone(),
                                id,
                            });
                            self.cleanup_ids
                                .lock()
                                .unwrap()
                                .insert(Arc::as_ptr(&lease) as usize, id);
                            lease as Arc<dyn FuseModeRestore>
                        }),
                    })
                },
            )
        })
    }
    fn setattr<'a>(
        &'a self,
        i: FuseInode,
        a: &'a FuseAttributes,
        h: Option<FuseFileHandle>,
        o: &'a FuseSetattrOptions<'a>,
    ) -> FuseFuture<'a, FuseStat> {
        Box::pin(async move {
            self.request(
                "setattr",
                |w| {
                    w.ino(i);
                    w.optional(h, Output::fh);
                    w.attrs(a);
                    w.opt_host_rev(self.root.scope, o.expected.as_ref())?;
                    w.guards(self.root.scope, &o.mutation)
                },
                |r| r.host_stat(i),
            )
        })
    }
    fn check_link(
        &self,
        source_parent: FuseInode,
        source_name: &[u8],
        target_parent: FuseInode,
        target_name: &[u8],
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        self.request("checkLink", |w| {
            w.ino(source_parent);
            w.bytes(source_name)?;
            w.ino(target_parent);
            w.bytes(target_name)
        }, |_| Ok(()))
    }
    fn link<'a>(
        &'a self,
        i: FuseInode,
        p: FuseInode,
        n: &'a [u8],
        o: &'a FuseLinkOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            self.request(
                "link",
                |w| {
                    w.ino(i);
                    w.ino(p);
                    w.bytes(n)?;
                    w.expected(self.root.scope, &o.expected)?;
                    w.guards(self.root.scope, &o.mutation)?;
                    self.publication_backup(w, o.backup.as_ref())
                },
                |r| self.entry(r),
            )
        })
    }
    fn symlink<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        t: &'a [u8],
        o: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            self.request(
                "symlink",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.bytes(t)?;
                    w.guards(self.root.scope, o)
                },
                |r| self.entry(r),
            )
        })
    }
    fn rename<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        d: FuseInode,
        new: &'a [u8],
        o: &'a FuseRenameOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            self.request(
                "rename",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.ino(d);
                    w.bytes(new)?;
                    w.flag(o.no_replace);
                    w.guards(self.root.scope, &o.mutation)
                },
                |_| Ok(()),
            )
        })
    }
    fn unlink<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        o: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.remove("unlink", p, n, o)
    }
    fn rmdir<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        o: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, Option<FuseRemovalReceipt>> {
        self.remove("rmdir", p, n, o)
    }
    fn remove_recursive<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        o: &'a FuseRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            self.request(
                "removeRecursive",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.opt_host_rev(self.root.scope, o.expected.as_ref())?;
                    w.flag(o.return_receipt);
                    w.guards(self.root.scope, &o.mutation)
                },
                |_| Ok(()),
            )
        })
    }
    fn remove_tree<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        o: &'a FuseTreeRemoveOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            self.request(
                "removeTree",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.host_rev(self.root.scope, &o.expected)?;
                    w.guards(self.root.scope, &o.mutation)
                },
                |_| Ok(()),
            )
        })
    }
    fn check_tree_cleanup(
        &self,
        lease: &Arc<dyn FuseTreeCleanup>,
        inode: FuseInode,
        options: &FuseOptions<'_>,
    ) -> Result<(), String> {
        options.check()?;
        let ptr = Arc::as_ptr(lease) as *const () as usize;
        let id = *self
            .cleanup_ids
            .lock()
            .unwrap()
            .get(&ptr)
            .ok_or("EBADF: unknown host cleanup lease")?;
        self.request(
            "checkTreeCleanup",
            |w| {
                w.u64(id);
                w.ino(inode);
                Ok(())
            },
            |_| Ok(()),
        )
    }
    fn path_limits(&self) -> Option<FusePathLimits> {
        self.path_limits
    }
    fn supports_fsync(&self) -> bool {
        self.fsync
    }
    fn prepare_tree_cleanup<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        i: FuseInode,
        o: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Arc<dyn FuseTreeCleanup>> {
        Box::pin(async move {
            self.request(
                "prepareTreeCleanup",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.ino(i);
                    w.guards(self.root.scope, o)
                },
                |r| Ok(self.cleanup(r.u64()?)),
            )
        })
    }
    fn publish<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FusePublishedEntry> {
        Box::pin(async move {
            if options.reserve_copy_up_capacity {
                return Err("ENOTSUP: host copy-up capacity reservation unavailable".into());
            }
            if options.preserve_identity && options.backup.as_ref().is_some_and(|b| b.rename) {
                return Err("EINVAL: backup cannot preserve target identity".into());
            }
            let cancel = crate::CancellationToken::linked([options.mutation.operation.cancel, options.backup.as_ref().and_then(|b| b.mutation.operation.cancel)].into_iter().flatten());
            let operation = FuseOptions { cancel: Some(&cancel), check: options.mutation.operation.check, removal: options.mutation.operation.removal.clone() };
            self.drive_publication(
                vec![source],
                &operation,
                false,
                |w| {
                    w.ino(parent);
                    w.bytes(name)?;
                    self.publication_options(w, options)
                },
                |r| {
                    Ok(FusePublishedEntry {
                        entry: self.entry(r)?,
                        cleanup: r.optional(Input::u64)?.map(|id| self.cleanup(id)),
                    })
                },
            )
            .await
        })
    }
    fn publish_batch<'a>(
        &'a self,
        files: Vec<FuseBatchFile<'a>>,
        mutation: &'a FuseMutationOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseEntry>> {
        Box::pin(async move {
            let count =
                u32::try_from(files.len()).map_err(|_| "EOVERFLOW: publication file count")?;
            let mut frame = Output::default();
            frame.u32(count);
            let mut sources = Vec::with_capacity(files.len());
            for (index, file) in files.into_iter().enumerate() {
                frame.ino(file.parent);
                frame.bytes(&file.name)?;
                frame.u32(index as u32);
                frame.opt_host_rev(self.root.scope, file.expected.as_ref())?;
                frame.optional(file.max_bytes, Output::u64);
                frame.optional(file.mode, Output::u32);
                frame.optional(file.atime_ns, Output::i128);
                frame.optional(file.mtime_ns, Output::i128);
                sources.push(file.source);
            }
            frame.guards(self.root.scope, mutation)?;
            self.drive_publication(
                sources,
                &mutation.operation,
                true,
                |w| {
                    w.0.append(&mut frame.0);
                    Ok(())
                },
                |r| {
                    let entries = r.list(|r| self.entry(r))?;
                    if entries.len() != count as usize {
                        return Err("EIO: incorrect batch publication result count".into());
                    }
                    Ok(entries)
                },
            )
            .await
        })
    }
    fn supports_symlink_publication(&self) -> bool {
        self.symlink_publication
    }
    fn publish_symlink<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        target: &'a [u8],
        o: &'a FusePublicationOptions<'a>,
    ) -> FuseFuture<'a, FuseEntry> {
        Box::pin(async move {
            if o.reserve_copy_up_capacity {
                return Err("ENOTSUP: host copy-up capacity reservation unavailable".into());
            }
            self.request(
                "publishSymlink",
                |w| {
                    w.ino(p);
                    w.bytes(n)?;
                    w.bytes(target)?;
                    self.publication_options(w, o)
                },
                |r| self.entry(r),
            )
        })
    }

    fn trash_put<'a>(
        &'a self,
        p: FuseInode,
        n: &'a [u8],
        o: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            o.check()?;
            self.request(
                "trashPut",
                |w| {
                    w.ino(p);
                    w.bytes(n)
                },
                |_| Ok(()),
            )
        })
    }
    fn trash_list<'a>(
        &'a self,
        i: FuseInode,
        o: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, Vec<FuseTrashItem>> {
        Box::pin(async move {
            o.check()?;
            self.request(
                "trashList",
                |w| {
                    w.ino(i);
                    Ok(())
                },
                |r| {
                    r.list(|r| {
                        Ok(FuseTrashItem {
                            item: r.text()?.to_owned(),
                            path: r.text()?.to_owned(),
                            deletion_date: r.text()?.to_owned(),
                        })
                    })
                },
            )
        })
    }
    fn trash_restore<'a>(
        &'a self,
        i: FuseInode,
        item: &'a str,
        o: &'a FuseOptions<'a>,
    ) -> FuseFuture<'a, ()> {
        Box::pin(async move {
            o.check()?;
            self.request(
                "trashRestore",
                |w| {
                    w.ino(i);
                    w.bytes(item.as_bytes())
                },
                |_| Ok(()),
            )
        })
    }
}
fn rest(r: &mut Input<'_>) -> Result<Vec<u8>, String> {
    Ok(std::mem::take(&mut r.0).to_vec())
}

fn bound_filesystem(
    call: Callback, scope: u64, root_id: u64, fsync: u32,
    max_path_bytes: u32, max_path_components: u32, symlink_publication: u32,
) -> Arc<dyn FuseFileSystem> {
    let limit = |n: u32| {
        if n == u32::MAX {
            usize::MAX
        } else {
            n as usize
        }
    };
    let path_limits =
        ([max_path_bytes, max_path_components] != [u32::MAX; 2]).then(|| FusePathLimits {
            max_path_bytes: limit(max_path_bytes),
            max_path_components: limit(max_path_components),
            max_symlinks: usize::MAX,
        });
    Arc::new(HostFs {
        path_limits,
        call,
        fsync: fsync != 0,
        symlink_publication: symlink_publication != 0,
        cleanup_ids: Default::default(),
        root: FuseInode { scope, id: root_id },
    })
}

pub(super) fn child_filesystem(
    call: u32, scope: u64, root_id: u64, fsync: u32,
    max_path_bytes: u32, max_path_components: u32, symlink_publication: u32,
) -> Result<Arc<dyn FuseFileSystem>, String> {
    #[cfg(target_arch = "wasm32")]
    {
        // The callback is a slot in the same Wasm table used by safe_bash_bind_fs.
        let call: Callback = unsafe { std::mem::transmute(call as usize) };
        Ok(bound_filesystem(call, scope, root_id, fsync, max_path_bytes, max_path_components, symlink_publication))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let _ = (call, scope, root_id, fsync, max_path_bytes, max_path_components, symlink_publication);
        Err("ENOTSUP: child filesystem callbacks require Wasm".into())
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn safe_bash_bind_fs(
    id: u32,
    call: Callback,
    scope: u64,
    root_id: u64,
    fsync: u32,
    max_path_bytes: u32,
    max_path_components: u32,
    symlink_publication: u32,
) -> i32 {
    let fs = bound_filesystem(call, scope, root_id, fsync, max_path_bytes, max_path_components, symlink_publication);
    let previous = super::sessions().lock().unwrap().replace_fs(id, fs, false);
    let Ok(views) = previous else { return -1 };
    crate::vfs::fuse_runtime::run_fuse_future(async {
        let mut status = Ok(());
        for view in views {
            let leader = view.begin_destroy();
            status = crate::vfs::fuse_runtime::combine_cleanup(
                status,
                view.finish_destroy(leader).await,
            );
        }
        status
    })
    .map_or(-1, |_| 0)
}

#[cfg(test)]
mod tests;
