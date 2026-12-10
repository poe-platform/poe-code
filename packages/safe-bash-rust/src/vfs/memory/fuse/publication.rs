use super::*;
use std::future::{Future, poll_fn};
use std::pin::pin;
use std::task::Poll;

struct Publication<'a> {
    fs: &'a MemoryFuse,
    id: u64,
    pins: Vec<u64>,
    charge: Option<Reservation>,
    reserved_entries: usize,
    reserved_bytes: usize,
    replaceable_bytes: usize,
}

impl Publication<'_> {
    fn release_capacity(&mut self, storage: &mut MemoryState) {
        storage.anonymous_entries -= std::mem::take(&mut self.reserved_entries);
        storage.total_bytes -= std::mem::take(&mut self.reserved_bytes);
    }

    fn reserve_bytes(&mut self, storage: &mut MemoryState, bytes: usize) -> Result<(), String> {
        let replaced = self.replaceable_bytes.min(bytes);
        let additional = bytes - replaced;
        if additional > storage.limits.max_total_bytes.saturating_sub(storage.total_bytes) {
            return Err("ENOSPC: publication byte limit exceeded".into());
        }
        self.replaceable_bytes -= replaced;
        storage.total_bytes += additional;
        self.reserved_bytes += additional;
        Ok(())
    }
}

impl Drop for Publication<'_> {
    fn drop(&mut self) {
        self.charge.take();
        let done = {
            let fs = self.fs;
            let mut session = fs.session.lock().unwrap();
            if self.reserved_entries != 0 || self.reserved_bytes != 0 {
                let mut storage = fs.storage.state.write().unwrap();
                self.release_capacity(&mut storage);
            }
            for id in &self.pins {
                session.inodes.get_mut(id).unwrap().handles -= 1;
                session.collect(*id);
            }
            session.publications.remove(&self.id).unwrap()
        };
        done.cancel();
    }
}

fn replaceable_file_bytes(storage: &MemoryState, path: &str, preserve: bool, backup: bool) -> usize {
    match storage.nodes.get(path) {
        Some(MemoryNode::File { ino })
            if preserve || (!backup && storage.files[ino].opens == 0 && !storage.extra_links.contains_key(ino)) =>
        {
            storage.files[ino].data.len()
        }
        _ => 0,
    }
}

fn replaceable_batch_bytes(storage: &MemoryState, paths: &[String]) -> usize {
    let mut replaced_links = std::collections::HashMap::new();
    for path in paths {
        if let Some(MemoryNode::File { ino }) = storage.nodes.get(path) {
            *replaced_links.entry(*ino).or_insert(0usize) += 1;
        }
    }
    replaced_links.into_iter().filter_map(|(ino, count)| {
        let file = &storage.files[&ino];
        let links = 1 + storage.extra_links.get(&ino).map_or(0, |links| links.extra);
        (file.opens == 0 && links == count).then_some(file.data.len())
    }).sum()
}

pub(super) struct Locations {
    pub(super) target: String,
    pub(super) backup: Option<String>,
    remove: Vec<String>,
}

enum Backup {
    Rename,
    File(Allocation, u32, f64, f64),
    Symlink(Arc<str>, Arc<SymlinkStatus>, u32, f64, f64),
}

pub(super) struct PreparedBackup {
    path: String,
    content: Backup,
    charge: Option<Reservation>,
    inode: Option<Reservation>,
}
impl PreparedBackup {
    pub(super) fn new(storage: &MemoryState, target: &str, path: Option<&str>, rename: bool) -> Result<Option<Self>, String> {
        let content = if let Some(path) = path {
            if !storage.nodes.contains_key(path) && storage.entry_count() >= storage.limits.max_entries {
                return Err("ENOSPC: backup inode limit exceeded".into());
            }
            if rename { Some(Backup::Rename) } else { match &storage.nodes[target] {
                MemoryNode::File { ino } => {
                    let original = &storage.files[ino];
                    storage.admit_new_file(original.data.len())?;
                    let copy = Allocation::copy(&storage.ledger, &original.data, original.data.len())?;
                    Some(Backup::File(
                        copy,
                        original.mode,
                        original.atime_ms,
                        original.mtime_ms,
                    ))
                }
                MemoryNode::Symlink { target, status, .. } => Some(Backup::Symlink(
                    target.clone(),
                    SymlinkStatus::new(status.mode.load(Ordering::Relaxed), super::super::super::now_ms(), target, &storage.ledger)?,
                    status.mode.load(Ordering::Relaxed),
                    f64::from_bits(status.atime_bits.load(Ordering::Relaxed)),
                    f64::from_bits(status.mtime_bits.load(Ordering::Relaxed)),
                )),
                _ => return Err("EINVAL: invalid backup target kind".into()),
            } }
        } else {
            None
        };
        content.map(|content| {
            let path = path.unwrap();
            let charge = storage.reserve_name(path)?;
            let inode = if matches!(content, Backup::File(..)) { Some(storage.ledger.reserve(0, 0, 1)?) } else { None };
            Ok(Self { path: path.to_owned(), content, charge, inode })
        }).transpose()
    }

    // All checks and allocations precede this commit; moving a name never unlinks
    // the displaced inode, so existing handles and hardlinks keep their ownership.
    pub(super) fn commit(self, storage: &mut MemoryState, target: &str) -> Option<Reservation> {
        let path = self.path;
        let charge = self.charge.or_else(|| MemoryVfs::unlink_locked(storage, &path)).unwrap();
        match self.content {
            Backup::Rename => {
                let (mut node, target_charge) = storage.take_node(target).unwrap();
                let now = crate::vfs::now_ms();
                storage.parent_changed(target, now);
                storage.parent_changed(&path, now);
                node.status_changed(&mut storage.files, now);
                storage.insert_node(path, node, charge);
                return Some(target_charge);
            }
            Backup::File(data, mode, atime, mtime) => {
                storage.total_bytes += data.len();
                let ino = storage.insert_new_file(path, data, mode, charge, self.inode.unwrap());
                storage.files.get_mut(&ino).unwrap().set_times((Some(atime), Some(mtime)));
            }
            Backup::Symlink(target, status, mode, atime, mtime) => {
                storage.insert_symlink(path.clone(), &target, status, charge);
                let MemoryNode::Symlink { status, .. } = &storage.nodes[&path] else { unreachable!() };
                status.mode.store(mode, Ordering::Relaxed);
                status.atime_bits.store(atime.to_bits(), Ordering::Relaxed);
                status.mtime_bits.store(mtime.to_bits(), Ordering::Relaxed);
            }
        }
        None
    }
}

fn joined_chunks(
    chunks: &mut Vec<Allocation>,
    ledger: &Arc<MemoryLedger>,
    length: usize,
) -> Result<Allocation, String> {
    if chunks.len() == 1 {
        return Ok(chunks.pop().unwrap());
    }
    let mut data = Allocation::copy(ledger, &[], length)?;
    let mut offset = 0;
    for chunk in chunks.drain(..) {
        data[offset..offset + chunk.len()].copy_from_slice(&chunk);
        offset += chunk.len();
    }
    Ok(data)
}

struct BatchTarget<'a> {
    parent: FuseInode,
    name: Vec<u8>,
    options: FusePublicationOptions<'a>,
}

impl MemoryFuse {
    pub(super) fn publication_locations(
        &self,
        session: &Session,
        storage: &MemoryState,
        parent: FuseInode,
        name: &[u8],
        options: &FusePublicationOptions<'_>,
        commit: bool,
    ) -> Result<Locations, String> {
        let (target, current) =
            self.mutation_location(session, storage, parent, name, &options.mutation, false)?;
        if options.mode.is_some_and(|mode| mode > 0o7777) {
            return Err("EINVAL: invalid publication mode".into());
        }
        options.atime_ns.map(timestamp_ms).transpose()?;
        options.mtime_ns.map(timestamp_ms).transpose()?;
        if !commit
            && options.preserve_identity
            && (options.expected.is_none()
                || current
                    .as_ref()
                    .is_none_or(|stat| stat.kind != VfsEntryKind::File))
        {
            return Err("EINVAL: identity preservation requires an existing file".into());
        }
        if options.backup.is_some() && !options.remove.is_empty() {
            return Err("ENOTSUP: backup with companion removal unavailable".into());
        }
        if options
            .expected
            .as_ref()
            .is_some_and(|receipt| receipt.scope != self.scope)
        {
            return Err("EAGAIN: foreign publication receipt".into());
        }
        // As in the shared contract, compare the observed target after the
        // producer completes. Its read failure owns the error before that point.
        if commit {
            match (&options.expected, &current) {
                (None, Some(_)) => return Err("EEXIST: publication entry exists".into()),
                (Some(expected), current)
                    if current
                        .as_ref()
                        .is_none_or(|stat| !expected.matches(self.scope, stat)) =>
                {
                    return Err("EAGAIN: publication entry changed".into());
                }
                _ => (),
            }
            if current
                .as_ref()
                .is_some_and(|stat| stat.kind == VfsEntryKind::Directory)
            {
                return Err("EINVAL: cannot publish over a directory".into());
            }
            if options.preserve_identity && current.as_ref().unwrap().mode & 0o200 == 0 {
                return Err("EACCES: publication write denied".into());
            }
        }
        if options.preserve_identity && options.backup.is_some() {
            return Err("EINVAL: backup cannot preserve target identity".into());
        }
        let backup = self.backup_location(session, storage, parent, &target, options.expected.is_some(), options.backup.as_ref())?;
        self.check_guards(
            session,
            storage,
            &FuseMutationOptions {
                operation: options.mutation.operation.clone(),
                entries: options.remove,
                ancestors: &[],
                observations: options.mutation.observations,
            },
        )?;
        let mut remove = Vec::new();
        for binding in options.remove {
            let (path, existing) = self.mutation_location(
                session,
                storage,
                binding.parent,
                &binding.name,
                &options.mutation,
                false,
            )?;
            if path == target
                || remove.contains(&path)
                || existing
                    .as_ref()
                    .is_some_and(|stat| stat.kind == VfsEntryKind::Directory)
            {
                return Err("EINVAL: invalid publication companion".into());
            }
            remove.push(path);
        }
        Ok(Locations {
            target,
            backup,
            remove,
        })
    }

    pub(super) fn backup_location(
        &self, session: &Session, storage: &MemoryState, parent: FuseInode,
        target: &str, replacing: bool, backup: Option<&FusePublicationBackup<'_>>,
    ) -> Result<Option<String>, String> {
        if let Some(backup) = backup {
            if !replacing {
                return Err("EINVAL: backup requires replacement".into());
            }
            if !backup.rename && backup.parent != parent {
                return Err("ENOTSUP: backup must be a sibling".into());
            }
            let (path, existing) = self.mutation_location(
                session,
                storage,
                backup.parent,
                &backup.name,
                &backup.mutation,
                false,
            )?;
            if path == target {
                return Err("EINVAL: backup must be distinct".into());
            }
            match (&backup.expected, &existing) {
                (None, Some(_)) => return Err("EEXIST: backup exists".into()),
                (Some(expected), existing)
                    if existing
                        .as_ref()
                        .is_none_or(|stat| !expected.matches(self.scope, stat)) =>
                {
                    return Err("EAGAIN: backup changed".into());
                }
                _ => (),
            }
            if existing
                .as_ref()
                .is_some_and(|stat| stat.kind == VfsEntryKind::Directory)
            {
                return Err("EISDIR: backup is a directory".into());
            }
            Ok(Some(path))
        } else {
            Ok(None)
        }
    }

    fn begin_publication<'a>(
        &'a self,
        parent: FuseInode,
        name: &[u8],
        options: &FusePublicationOptions<'_>,
    ) -> Result<Publication<'a>, String> {
        let mut session = self.admit()?;
        let mut storage = self.storage.mutation_storage(
            &options.mutation.operation,
            options.mutation.observations.iter().chain(options.backup.iter().flat_map(|backup| backup.mutation.observations))
        )?;
        let locations = self.publication_locations(&session, &storage, parent, name, options, false)?;
        let (entries, replaceable) = if options.reserve_copy_up_capacity {
            let entries = usize::from(!storage.nodes.contains_key(&locations.target))
                + usize::from(locations.backup.as_ref().is_some_and(|path| !storage.nodes.contains_key(path)));
            (entries, replaceable_file_bytes(&storage, &locations.target, options.preserve_identity, options.backup.is_some()))
        } else {
            (0, 0)
        };
        let mut pins = vec![parent];
        for mutation in std::iter::once(&options.mutation)
            .chain(options.backup.as_ref().map(|backup| &backup.mutation))
        {
            pins.extend(mutation.entries.iter().map(|binding| binding.parent));
            for binding in mutation.ancestors {
                pins.extend([binding.parent, binding.ino]);
            }
        }
        pins.extend(options.remove.iter().map(|binding| binding.parent));
        if let Some(backup) = &options.backup {
            pins.push(backup.parent);
        }
        self.register_publication(&mut session, &mut storage, pins, entries, replaceable)
    }

    fn register_publication<'a>(
        &'a self,
        session: &mut Session,
        storage: &mut MemoryState,
        mut pins: Vec<FuseInode>,
        entries: usize,
        replaceable: usize,
    ) -> Result<Publication<'a>, String> {
        pins.sort_unstable_by_key(|ino| ino.id);
        pins.dedup();
        for ino in &pins {
            self.inode(session, *ino)?;
        }
        if entries > storage.limits.max_entries.saturating_sub(storage.entry_count()) {
            return Err("ENOSPC: publication inode limit exceeded".into());
        }
        let charge = storage.ledger.reserve(0, 0, 1)?;
        storage.anonymous_entries += entries;
        let id = session.allocate();
        for ino in &pins {
            session.inodes.get_mut(&ino.id).unwrap().handles += 1;
        }
        session
            .publications
            .insert(id, crate::CancellationToken::new());
        Ok(Publication {
            fs: self,
            id,
            pins: pins.into_iter().map(|ino| ino.id).collect(),
            charge: Some(charge),
            reserved_entries: entries,
            reserved_bytes: 0,
            replaceable_bytes: replaceable,
        })
    }

    pub(super) async fn publish_file<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> Result<FusePublishedEntry, String> {
        let mut operation = self.begin_publication(parent, name, options)?;
        let mut chunks = self.collect_publication_source(source, options, &mut operation).await?;
        self.commit_publication(parent, name, options, &mut chunks, &mut operation)
    }

    async fn collect_publication_source(
        &self,
        mut source: Box<dyn FuseByteSource + '_>,
        options: &FusePublicationOptions<'_>,
        operation: &mut Publication<'_>,
    ) -> Result<Vec<Allocation>, String> {
        let mut chunks = Vec::new();
        let mut abort = pin!(self.publication_abort.cancelled());
        let cancellation = crate::CancellationToken::linked(
            [options.mutation.operation.cancel, options.backup.as_ref().and_then(|b| b.mutation.operation.cancel)].into_iter().flatten(),
        );
        let mut cancel = Some(Box::pin(cancellation.cancelled()));
        let result: Result<(), String> = async {
            let mut length = 0usize;
            loop {
                let chunk = poll_fn(|cx| {
                    if abort.as_mut().poll(cx).is_ready() {
                        return Poll::Ready(Err(String::from("EBADF: filesystem destroyed")));
                    }
                    if cancel
                        .as_mut()
                        .is_some_and(|future| future.as_mut().poll(cx).is_ready())
                    {
                        return Poll::Ready(Err(String::from(
                            "ECANCELED: filesystem operation cancelled",
                        )));
                    }
                    if let Err(error) = options.mutation.operation.check() {
                        return Poll::Ready(Err(error));
                    }
                    source.poll_next(cx).map(Ok)
                })
                .await?;
                let Some(chunk) = chunk else { break };
                let chunk = chunk?;
                options.mutation.operation.check()?;
                if options.max_bytes.is_some_and(|limit| {
                    chunk.len() as u64 > limit.saturating_sub(length as u64)
                })
                {
                    return Err("EFBIG: publication size limit exceeded".into());
                }
                let ledger = {
                    let storage = self.storage.state.read().map_err(|_| "EIO: storage lock poisoned")?;
                    if chunk.len() > storage.limits.max_file_bytes.saturating_sub(length) {
                        return Err("EFBIG: file too large".into());
                    }
                    storage.ledger.clone()
                };
                if options.reserve_copy_up_capacity {
                    let mut storage = self.storage.state.write().map_err(|_| "EIO: storage lock poisoned")?;
                    operation.reserve_bytes(&mut storage, chunk.len())?;
                }
                chunks.push(Allocation::copy(&ledger, &chunk, chunk.len())?);
                length += chunk.len();
            }
            Ok(())
        }
        .await;
        let cleanup = poll_fn(|cx| {
            let closing = source.poll_close(cx);
            // A cancelled producer cannot hold its session open by leaving
            // close pending. Drop synchronously retires its native resources.
            if abort.as_mut().poll(cx).is_ready() {
                return Poll::Ready(Err("EBADF: filesystem destroyed".into()));
            }
            if cancel
                .as_mut()
                .is_some_and(|future| future.as_mut().poll(cx).is_ready())
            {
                return Poll::Ready(Err("ECANCELED: filesystem operation cancelled".into()));
            }
            if closing.is_pending()
                && let Err(error) = options.mutation.operation.check()
            {
                return Poll::Ready(Err(error));
            }
            closing
        })
        .await;
        // A producer failure remains primary; cleanup does not report it again
        // through session destruction. A close failure after EOF aborts commit.
        if result.is_ok() {
            cleanup?;
        }
        drop(source);
        result?;
        Ok(chunks)
    }

    fn batch_locations(
        &self,
        session: &Session,
        storage: &MemoryState,
        targets: &[BatchTarget<'_>],
        mutation: &FuseMutationOptions<'_>,
    ) -> Result<Vec<String>, String> {
        self.check_guards(session, storage, mutation)?;
        let mut seen = std::collections::HashSet::new();
        let mut paths = Vec::with_capacity(targets.len());
        for target in targets {
            let path = self
                .publication_locations(
                    session,
                    storage,
                    target.parent,
                    &target.name,
                    &target.options,
                    true,
                )?
                .target;
            if !seen.insert(path.clone()) {
                return Err("EINVAL: duplicate batch publication destination".into());
            }
            if storage
                .nodes
                .get(&path)
                .is_some_and(|node| !matches!(node, MemoryNode::File { .. }))
            {
                return Err("EINVAL: batch target must be a regular file".into());
            }
            paths.push(path);
        }
        Ok(paths)
    }

    pub(super) async fn publish_files<'a>(
        &'a self,
        files: Vec<FuseBatchFile<'a>>,
        mutation: &'a FuseMutationOptions<'a>,
    ) -> Result<Vec<FuseEntry>, String> {
        let (targets, sources): (Vec<_>, Vec<_>) = files
            .into_iter()
            .map(|file| {
                (
                    BatchTarget {
                        parent: file.parent,
                        name: file.name,
                        options: FusePublicationOptions {
                            mutation: FuseMutationOptions {
                                operation: mutation.operation.clone(),
                                ..Default::default()
                            },
                            expected: file.expected,
                            mode: file.mode,
                            max_bytes: file.max_bytes,
                            atime_ns: file.atime_ns,
                            mtime_ns: file.mtime_ns,
                            ..Default::default()
                        },
                    },
                    file.source,
                )
            })
            .unzip();
        let mut operation = {
            let mut session = self.admit()?;
            let mut storage = self
                .storage
                .mutation_storage(&mutation.operation, mutation.observations.iter())?;
            self.batch_locations(&session, &storage, &targets, mutation)?;
            if targets.is_empty() {
                return Ok(Vec::new());
            }
            let mut pins: Vec<_> = targets.iter().map(|target| target.parent).collect();
            pins.extend(mutation.entries.iter().map(|binding| binding.parent));
            for binding in mutation.ancestors {
                pins.extend([binding.parent, binding.ino]);
            }
            self.register_publication(&mut session, &mut storage, pins, 0, 0)?
        };
        // Source state and private allocations retire before the session operation.
        let mut data = Vec::with_capacity(targets.len());
        for (target, source) in targets.iter().zip(sources) {
            let mut chunks = self
                .collect_publication_source(source, &target.options, &mut operation)
                .await?;
            let length = chunks.iter().map(|chunk| chunk.len()).sum();
            let storage = self
                .storage
                .state
                .read()
                .map_err(|_| "EIO: storage lock poisoned")?;
            data.push(joined_chunks(&mut chunks, &storage.ledger, length)?);
        }
        let mut session = self.admit()?;
        let mut storage = self
            .storage
            .mutation_storage(&mutation.operation, mutation.observations.iter())?;
        operation.release_capacity(&mut storage);
        let paths = self.batch_locations(&session, &storage, &targets, mutation)?;
        let added_names = paths
            .iter()
            .filter(|path| !storage.nodes.contains_key(*path))
            .count();
        if added_names
            > storage
                .limits
                .max_entries
                .saturating_sub(storage.entry_count())
        {
            return Err("ENOSPC: batch inode limit exceeded".into());
        }
        let mut payload_bytes = 0usize;
        let mut prepared = Vec::with_capacity(paths.len());
        for ((path, target), bytes) in paths.iter().zip(targets).zip(data) {
            payload_bytes = payload_bytes
                .checked_add(bytes.len())
                .ok_or("ENOSPC: batch byte limit exceeded")?;
            if bytes.len() > storage.limits.max_file_bytes {
                return Err("EFBIG: file too large".into());
            }
            let times = (
                target.options.atime_ns.map(timestamp_ms).transpose()?,
                target.options.mtime_ns.map(timestamp_ms).transpose()?,
            );
            prepared.push((
                bytes,
                target.options.mode.unwrap_or(0o666),
                times,
                storage.reserve_name(path)?,
                storage.ledger.reserve(0, 0, 1)?,
            ));
        }
        let reclaimable = replaceable_batch_bytes(&storage, &paths);
        if payload_bytes
            > storage
                .limits
                .max_total_bytes
                .saturating_sub(storage.total_bytes - reclaimable)
        {
            return Err("ENOSPC: batch byte limit exceeded".into());
        }
        // All checks and reservations precede the first namespace change.
        mutation.operation.check()?;
        let mut entries = Vec::with_capacity(paths.len());
        for (path, (bytes, mode, times, name_charge, inode_charge)) in
            paths.into_iter().zip(prepared)
        {
            let name_charge = name_charge
                .or(MemoryVfs::unlink_locked(&mut storage, &path))
                .unwrap();
            storage.total_bytes += bytes.len();
            let ino = storage.insert_new_file(
                path.clone(),
                bytes,
                0o100000 | mode,
                name_charge,
                inode_charge,
            );
            storage.files.get_mut(&ino).unwrap().set_times(times);
            // Fresh regular inodes have neither a pre-existing lookup count nor a device identity.
            entries.push(
                self.retain(&mut session, &mut storage, &path)
                    .expect("retaining freshly installed batch file"),
            );
        }
        Ok(entries)
    }

    fn commit_publication(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FusePublicationOptions<'_>,
        chunks: &mut Vec<Allocation>,
        operation: &mut Publication<'_>,
    ) -> Result<FusePublishedEntry, String> {
        let mut session = self.admit()?;
        let mut storage = self.storage.mutation_storage(
            &options.mutation.operation,
            options.mutation.observations.iter().chain(options.backup.iter().flat_map(|backup| backup.mutation.observations))
        )?;
        operation.release_capacity(&mut storage);
        let locations =
            self.publication_locations(&session, &storage, parent, name, options, true)?;
        let length = chunks.iter().map(|chunk| chunk.len()).sum::<usize>();
        let times = (
            options.atime_ns.map(timestamp_ms).transpose()?,
            options.mtime_ns.map(timestamp_ms).transpose()?,
        );
        let mut registry = if options.own_cleanup {
            Some(
                self.cleanups
                    .lock()
                    .map_err(|_| "EIO: cleanup registry poisoned")?,
            )
        } else {
            None
        };
        let backup = PreparedBackup::new(&storage, &locations.target, locations.backup.as_deref(), options.backup.as_ref().is_some_and(|b| b.rename))?;
        let reclaimable = replaceable_file_bytes(&storage, &locations.target, options.preserve_identity, backup.is_some());
        let backup_bytes = match backup.as_ref().map(|b| &b.content) {
            Some(Backup::File(data, ..)) => data.len(),
            _ => 0,
        };
        let total = (storage.total_bytes - reclaimable)
            .checked_add(length)
            .and_then(|bytes| bytes.checked_add(backup_bytes))
            .ok_or("ENOSPC: byte limit exceeded")?;
        if total > storage.limits.max_total_bytes {
            return Err("ENOSPC: byte limit exceeded".into());
        }
        if length > storage.limits.max_file_bytes {
            return Err("EFBIG: file too large".into());
        }
        if !options.preserve_identity
            && !storage.nodes.contains_key(&locations.target)
            && storage.entry_count() >= storage.limits.max_entries
        {
            return Err("ENOSPC: inode limit exceeded".into());
        }
        let mut stage = joined_chunks(chunks, &storage.ledger, length)?;
        let target_charge = storage.reserve_name(&locations.target)?;
        let target_inode = if options.preserve_identity { None } else { Some(storage.ledger.reserve(0, 0, 1)?) };
        let displaced_charge = backup.and_then(|backup| backup.commit(&mut storage, &locations.target));
        let now = crate::vfs::now_ms();
        if options.preserve_identity {
            let MemoryNode::File { ino } = storage.nodes[&locations.target] else {
                return Err("EINVAL: identity preservation requires a regular file".into());
            };
            let data = Arc::new(stage.take());
            let old_size = storage.files[&ino].data.len();
            storage.total_bytes = storage.total_bytes - old_size + data.len();
            let file = storage.files.get_mut(&ino).unwrap();
            file.data = data;
            if let Some(mode) = options.mode {
                file.mode = 0o100000 | mode;
            }
            file.mtime_ms = now;
            file.status_changed(now);
            file.set_times(times);
            storage.parent_changed(&locations.target, now);
        } else {
            let charge = displaced_charge.or(target_charge).or_else(|| MemoryVfs::unlink_locked(&mut storage, &locations.target)).unwrap();
            storage.total_bytes += stage.len();
            let ino = storage.insert_new_file(
                locations.target.clone(),
                stage.take(),
                0o100000 | options.mode.unwrap_or(0o666), charge, target_inode.unwrap(),
            );
            storage.files.get_mut(&ino).unwrap().set_times(times);
        }
        for path in locations.remove {
            MemoryVfs::unlink_locked(&mut storage, &path);
        }
        let entry = self.retain(&mut session, &mut storage, &locations.target)?;
        let cleanup = if let Some(registry) = &mut registry {
            let Pin::Directory(parent) = &self.inode(&session, parent)?.pin else {
                unreachable!()
            };
            let Pin::File(file) = &session.inodes[&entry.ino.id].pin else {
                unreachable!()
            };
            let output = Arc::new(OutputOwnership {
                parent: parent.location.clone(),
                name: std::str::from_utf8(name).unwrap().to_owned(),
                file: file.clone(),
                revision: AtomicU64::new(storage.files[&file.ino].revision),
            });
            let id = session.allocate();
            let cleanup = Arc::new(MemoryTreeCleanup::new(
                id,
                self.storage.clone(),
                Arc::downgrade(&self.cleanups),
                output.parent.clone(),
                entry.stat.metadata.identity.clone().unwrap(),
                output.name.clone(),
                Some(output),
            ));
            registry.insert(id, cleanup.clone());
            Some(cleanup as Arc<dyn FuseTreeCleanup>)
        } else {
            None
        };
        Ok(FusePublishedEntry { entry, cleanup })
    }
}
