use crate::vfs::fuse::*;
use crate::vfs::{EntryIdentity, VfsEntryKind};

type Result<T> = std::result::Result<T, String>;

fn invalid() -> String {
    "EINVAL: invalid FUSE message".into()
}

pub(crate) struct Input<'a>(pub &'a [u8]);

impl<'a> Input<'a> {
    pub fn take(&mut self, count: usize) -> Result<&'a [u8]> {
        let (value, rest) = self.0.split_at_checked(count).ok_or_else(invalid)?;
        self.0 = rest;
        Ok(value)
    }

    pub fn end(&self) -> Result<()> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(invalid())
        }
    }

    pub fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    pub fn flag(&mut self) -> Result<bool> {
        match self.byte()? {
            0 => Ok(false),
            1 => Ok(true),
            _ => Err(invalid()),
        }
    }
    pub fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }
    pub fn u64(&mut self) -> Result<u64> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
    pub fn i128(&mut self) -> Result<i128> {
        Ok(i128::from_le_bytes(self.take(16)?.try_into().unwrap()))
    }
    pub fn bytes(&mut self) -> Result<&'a [u8]> {
        let length = self.u32()? as usize;
        self.take(length)
    }
    pub fn text(&mut self) -> Result<&'a str> {
        std::str::from_utf8(self.bytes()?).map_err(|_| invalid())
    }
    pub fn optional<T>(&mut self, read: impl FnOnce(&mut Self) -> Result<T>) -> Result<Option<T>> {
        if self.flag()? {
            read(self).map(Some)
        } else {
            Ok(None)
        }
    }
    pub fn list<T>(&mut self, mut read: impl FnMut(&mut Self) -> Result<T>) -> Result<Vec<T>> {
        let count = self.u32()? as usize;
        if count > self.0.len() {
            return Err(invalid());
        }
        let mut items = Vec::new();
        for _ in 0..count {
            items.push(read(self)?);
        }
        Ok(items)
    }
    pub fn ino(&mut self) -> Result<FuseInode> {
        Ok(FuseInode {
            scope: self.u64()?,
            id: self.u64()?,
        })
    }
    pub fn fh(&mut self) -> Result<FuseFileHandle> {
        Ok(FuseFileHandle {
            scope: self.u64()?,
            id: self.u64()?,
        })
    }
    pub fn dh(&mut self) -> Result<FuseDirectoryHandle> {
        Ok(FuseDirectoryHandle {
            scope: self.u64()?,
            id: self.u64()?,
        })
    }
    pub fn access(&mut self) -> Result<FuseAccess> {
        match self.byte()? {
            0 => Ok(FuseAccess::Read),
            1 => Ok(FuseAccess::Write),
            2 => Ok(FuseAccess::ReadWrite),
            _ => Err(invalid()),
        }
    }
    pub fn special(&mut self) -> Result<Option<FuseSpecialType>> {
        match self.byte()? {
            0 => Ok(None),
            1 => Ok(Some(FuseSpecialType::Character)),
            2 => Ok(Some(FuseSpecialType::Fifo)),
            3 => Ok(Some(FuseSpecialType::Socket)),
            4 => Ok(Some(FuseSpecialType::Block)),
            _ => Err(invalid()),
        }
    }
    pub fn sync(&mut self) -> Result<Option<FuseSynchronization>> {
        match self.byte()? {
            0 => Ok(None),
            1 => Ok(Some(FuseSynchronization::Data)),
            2 => Ok(Some(FuseSynchronization::All)),
            _ => Err(invalid()),
        }
    }
    pub fn write_op(&mut self) -> Result<Option<FuseWriteOperation>> {
        match self.byte()? {
            0 => Ok(None),
            1 => Ok(Some(FuseWriteOperation::Write)),
            2 => Ok(Some(FuseWriteOperation::Append)),
            _ => Err(invalid()),
        }
    }
    pub fn revision(&mut self) -> Result<FuseRevision> {
        FuseRevision::from_wire_bytes(self.bytes()?)
    }
    pub fn expected(&mut self) -> Result<FuseExpected> {
        match self.byte()? {
            0 => Ok(FuseExpected::Any),
            1 => Ok(FuseExpected::Absent),
            2 => Ok(FuseExpected::Revision(self.revision()?)),
            _ => Err(invalid()),
        }
    }
    pub fn guards(&mut self) -> Result<Guards> {
        Ok(Guards {
            entries: self.list(|r| {
                Ok(FuseEntryBinding {
                    parent: r.ino()?,
                    name: r.bytes()?.to_vec(),
                    expected: r.optional(Self::revision)?,
                })
            })?,
            ancestors: self.list(|r| {
                Ok(FuseAncestorBinding {
                    parent: r.ino()?,
                    name: r.bytes()?.to_vec(),
                    ino: r.ino()?,
                })
            })?,
        })
    }
    pub fn attributes(&mut self) -> Result<FuseAttributes> {
        Ok(FuseAttributes {
            size: self.optional(Self::u64)?,
            mode: self.optional(Self::u32)?,
            uid: self.optional(Self::u32)?,
            gid: self.optional(Self::u32)?,
            atime_ns: self.optional(Self::i128)?,
            mtime_ns: self.optional(Self::i128)?,
        })
    }
}

pub(crate) struct Guards {
    pub entries: Vec<FuseEntryBinding>,
    pub ancestors: Vec<FuseAncestorBinding>,
}
impl Guards {
    pub fn options(&self) -> FuseMutationOptions<'_> {
        FuseMutationOptions {
            entries: &self.entries,
            ancestors: &self.ancestors,
            ..Default::default()
        }
    }
}

#[derive(Default)]
pub(crate) struct Output(pub Vec<u8>);
impl Output {
    pub fn byte(&mut self, v: u8) {
        self.0.push(v);
    }
    pub fn flag(&mut self, v: bool) {
        self.byte(u8::from(v));
    }
    pub fn u32(&mut self, v: u32) {
        self.0.extend(v.to_le_bytes());
    }
    pub fn u64(&mut self, v: u64) {
        self.0.extend(v.to_le_bytes());
    }
    pub fn i128(&mut self, v: i128) {
        self.0.extend(v.to_le_bytes());
    }
    pub fn bytes(&mut self, v: &[u8]) -> Result<()> {
        self.u32(v.len().try_into().map_err(|_| invalid())?);
        self.0.extend_from_slice(v);
        Ok(())
    }
    pub fn ino(&mut self, v: FuseInode) {
        self.u64(v.scope);
        self.u64(v.id);
    }
    pub fn fh(&mut self, v: FuseFileHandle) {
        self.u64(v.scope);
        self.u64(v.id);
    }
    pub fn dh(&mut self, v: FuseDirectoryHandle) {
        self.u64(v.scope);
        self.u64(v.id);
    }
    pub fn optional<T>(&mut self, value: Option<T>, f: impl FnOnce(&mut Self, T)) {
        self.flag(value.is_some());
        if let Some(v) = value {
            f(self, v)
        }
    }
    pub fn stat(&mut self, attr: &FuseStat) -> Result<()> {
        let st = &attr.metadata;
        self.byte(kind_byte(st.kind));
        self.u64(st.size);
        self.u32(st.mode);
        self.optional(st.uid, Self::u32);
        self.optional(st.gid, Self::u32);
        for v in [
            st.nlink.map(|n| n as u64),
            st.allocated_bytes,
            st.io_block_size,
            st.preferred_io_block_size,
            st.revision,
        ] {
            self.optional(v, Self::u64);
        }
        self.flag(st.filesystem_type.is_some());
        if let Some(t) = &st.filesystem_type {
            self.bytes(t.as_bytes())?;
        }
        self.flag(st.identity.is_some());
        if let Some(identity) = &st.identity {
            let (tag, scope, dev, ino) = match *identity {
                EntryIdentity::Memory(dev, ino) => (0, 0, dev, ino),
                EntryIdentity::Unix(dev, ino) => (1, 0, dev, ino),
                EntryIdentity::Host { scope, dev, ino } => (2, scope, dev, ino),
                EntryIdentity::OverlayDirectory { scope, dev, ino } => (3, scope, dev, ino),
            };
            self.byte(tag);
            self.u64(scope);
            self.u64(dev);
            self.u64(ino);
        }
        self.optional(attr.rdev_major, Self::u64);
        self.optional(attr.rdev_minor, Self::u64);
        for ns in [
            attr.atime_ns,
            attr.mtime_ns,
            attr.ctime_ns,
            attr.birthtime_ns,
        ] {
            self.optional(ns, Self::i128);
        }
        let mut flags = 0;
        for (i, enabled) in [
            attr.implicit_directory,
            attr.recursive_removal,
            attr.conditional_removal,
            attr.tree_removal,
            attr.tree_cleanup,
            attr.anonymous_files,
            attr.atomic_publication,
            attr.preserve_identity_publication,
            attr.permissions,
            attr.snapshot_rmdir,
        ]
        .into_iter()
        .enumerate()
        {
            flags |= u32::from(enabled) << i;
        }
        self.u32(flags);
        self.flag(attr.revision.is_some());
        if let Some(r) = &attr.revision {
            self.bytes(&r.to_wire_bytes()?)?;
        }
        Ok(())
    }
    pub fn entry(&mut self, e: &FuseEntry) -> Result<()> {
        self.ino(e.ino);
        self.stat(&e.stat)?;
        self.optional(e.boundary, Self::ino);
        Ok(())
    }
}
pub(crate) fn kind_byte(kind: VfsEntryKind) -> u8 {
    match kind {
        VfsEntryKind::File => 0,
        VfsEntryKind::Directory => 1,
        VfsEntryKind::Symlink => 2,
        VfsEntryKind::Character => 3,
        VfsEntryKind::Fifo => 4,
        VfsEntryKind::Socket => 5,
    }
}
pub(crate) fn kind_from_byte(value: u8) -> Result<VfsEntryKind> {
    match value {
        0 => Ok(VfsEntryKind::File),
        1 => Ok(VfsEntryKind::Directory),
        2 => Ok(VfsEntryKind::Symlink),
        3 => Ok(VfsEntryKind::Character),
        4 => Ok(VfsEntryKind::Fifo),
        5 => Ok(VfsEntryKind::Socket),
        _ => Err(invalid()),
    }
}
impl Input<'_> {
    pub fn host_revision(&mut self, ino: FuseInode) -> Result<FuseRevision> {
        let bytes = self.bytes()?;
        let id = u64::from_le_bytes(bytes.try_into().map_err(|_| invalid())?);
        Ok(FuseRevision::from_host_token(ino, id))
    }
    pub fn host_stat(&mut self, ino: FuseInode) -> Result<FuseStat> {
        let kind = kind_from_byte(self.byte()?)?;
        let size = self.u64()?;
        let mode = self.u32()?;
        let uid = self.optional(Self::u32)?;
        let gid = self.optional(Self::u32)?;
        let nlink = self
            .optional(Self::u64)?
            .map(usize::try_from)
            .transpose()
            .map_err(|_| "EOVERFLOW: link count")?;
        let allocated_bytes = self.optional(Self::u64)?;
        let io_block_size = self.optional(Self::u64)?;
        let preferred_io_block_size = self.optional(Self::u64)?;
        let change = self.optional(Self::u64)?;
        let filesystem_type =
            self.optional(|r| Ok(std::borrow::Cow::Owned(r.text()?.to_owned())))?;
        let identity = self.optional(|r| {
            if r.byte()? != 2 {
                return Err(invalid());
            }
            Ok(EntryIdentity::Host {
                scope: r.u64()?,
                dev: r.u64()?,
                ino: r.u64()?,
            })
        })?;
        let rdev_major = self.optional(Self::u64)?;
        let rdev_minor = self.optional(Self::u64)?;
        let atime_ns = self.optional(Self::i128)?;
        let mtime_ns = self.optional(Self::i128)?;
        let ctime_ns = self.optional(Self::i128)?;
        let birthtime_ns = self.optional(Self::i128)?;
        let flags = self.u32()?;
        if flags >> 10 != 0 {
            return Err(invalid());
        }
        let revision = self.optional(|r| r.host_revision(ino))?;
        let ms = |ns: i128| ns as f64 / 1_000_000.;
        let metadata = crate::vfs::FileStat {
            kind,
            size,
            mode,
            uid,
            gid,
            nlink,
            allocated_bytes,
            io_block_size,
            preferred_io_block_size,
            filesystem_type,
            identity,
            revision: change,
            atime_ms: atime_ns.map_or(f64::NAN, ms),
            mtime_ms: mtime_ns.map_or(f64::NAN, ms),
            ctime_ms: ctime_ns.map(ms),
            birthtime_ms: birthtime_ns.map(ms),
        };
        Ok(FuseStat {
            metadata,
            atime_ns,
            mtime_ns,
            ctime_ns,
            birthtime_ns,
            revision,
            implicit_directory: flags & 1 != 0,
            recursive_removal: flags & 2 != 0,
            conditional_removal: flags & 4 != 0,
            tree_removal: flags & 8 != 0,
            tree_cleanup: flags & 16 != 0,
            anonymous_files: flags & 32 != 0,
            atomic_publication: flags & 64 != 0,
            preserve_identity_publication: flags & 128 != 0,
            permissions: flags & 256 != 0,
            snapshot_rmdir: flags & 512 != 0,
            rdev_major,
            rdev_minor,
        })
    }
    pub fn host_entry(&mut self, scope: u64) -> Result<FuseEntry> {
        let ino = self.ino()?;
        if ino.scope != scope {
            return Err("EIO: foreign host inode".into());
        }
        let stat = self.host_stat(ino)?;
        let boundary = self.optional(Self::ino)?;
        if boundary.is_some_and(|n| n.scope != scope) {
            return Err("EIO: foreign host boundary".into());
        }
        Ok(FuseEntry {
            ino,
            stat,
            boundary,
        })
    }
}
impl Output {
    pub fn host_rev(&mut self, scope: u64, r: &FuseRevision) -> Result<()> {
        self.bytes(&r.host_token(scope)?.to_le_bytes())
    }
    pub fn opt_host_rev(&mut self, scope: u64, r: Option<&FuseRevision>) -> Result<()> {
        self.flag(r.is_some());
        if let Some(r) = r {
            self.host_rev(scope, r)?;
        }
        Ok(())
    }
    pub fn expected(&mut self, scope: u64, r: &FuseExpected) -> Result<()> {
        match r {
            FuseExpected::Any => self.byte(0),
            FuseExpected::Absent => self.byte(1),
            FuseExpected::Revision(r) => {
                self.byte(2);
                self.host_rev(scope, r)?;
            }
        }
        Ok(())
    }
    pub fn guards(&mut self, scope: u64, g: &FuseMutationOptions<'_>) -> Result<()> {
        g.operation.check()?;
        if !g.observations.is_empty() {
            return Err(
                "ENOTSUP: cross-storage observations cannot cross the host boundary".into(),
            );
        }
        self.u32(g.entries.len().try_into().map_err(|_| invalid())?);
        for e in g.entries {
            self.ino(e.parent);
            self.bytes(&e.name)?;
            self.opt_host_rev(scope, e.expected.as_ref())?;
        }
        self.u32(g.ancestors.len().try_into().map_err(|_| invalid())?);
        for a in g.ancestors {
            self.ino(a.parent);
            self.bytes(&a.name)?;
            self.ino(a.ino);
        }
        Ok(())
    }
    pub fn access(&mut self, a: FuseAccess) {
        self.byte(match a {
            FuseAccess::Read => 0,
            FuseAccess::Write => 1,
            FuseAccess::ReadWrite => 2,
        })
    }
    pub fn sync(&mut self, v: Option<FuseSynchronization>) {
        self.byte(match v {
            None => 0,
            Some(FuseSynchronization::Data) => 1,
            Some(FuseSynchronization::All) => 2,
        })
    }
    pub fn write_op(&mut self, v: Option<FuseWriteOperation>) {
        self.byte(match v {
            None => 0,
            Some(FuseWriteOperation::Write) => 1,
            Some(FuseWriteOperation::Append) => 2,
        })
    }
    pub fn attrs(&mut self, a: &FuseAttributes) {
        self.optional(a.size, Self::u64);
        self.optional(a.mode, Self::u32);
        self.optional(a.uid, Self::u32);
        self.optional(a.gid, Self::u32);
        self.optional(a.atime_ns, Self::i128);
        self.optional(a.mtime_ns, Self::i128);
    }
}
