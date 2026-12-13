use super::*;

impl OverlayFuse {
    pub(super) async fn create_file(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseCreateOptions<'_>,
    ) -> Result<FuseCreatedEntry, String> {
        let result = async {
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            if options.mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid creation mode".into());
            }
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent];
                pins.extend(options.mutation.entries.iter().map(|binding| binding.parent));
                for binding in options.mutation.ancestors {
                    pins.extend([binding.parent, binding.ino]);
                }
                self.operation(&mut state, pins, None)?
            };
            let cancel = CancellationToken::linked(
                [Some(&self.shared.abort), options.mutation.operation.cancel].into_iter().flatten(),
            );
            let controls = FuseOptions {
                cancel: Some(&cancel),
                check: options.mutation.operation.check,
                removal: options.mutation.operation.removal.clone(),
            };
            let _mutation = self.mutation(&controls).await?;
            let guards = FuseMutationOptions { operation: controls.clone(), ..options.mutation };
            self.observations(&guards)?;
            let existing = match self.lookup_pinned(parent, name, &controls) {
                Ok(entry) => Some((Lookup { fs: self, ino: entry.ino }, entry)),
                Err(reason) if reason.starts_with("ENOENT:") => None,
                Err(reason) => return Err(reason),
            };
            match &options.expected {
                FuseExpected::Absent if existing.is_some() => return Err("EEXIST: entry must be absent".into()),
                FuseExpected::Revision(expected) => {
                    let entry = &existing.as_ref().ok_or("EAGAIN: overlay entry changed")?.1;
                    self.getattr(entry.ino, None, &FuseGetattrOptions {
                        operation: controls.clone(), expected: Some(expected.clone()),
                    })?;
                }
                _ => (),
            }
            let exclusive = matches!(options.flag, FuseCreateFlag::WriteExclusive | FuseCreateFlag::AppendExclusive);
            if exclusive && existing.is_some() {
                return Err("EEXIST: overlay entry exists".into());
            }
            let parent_node = self.shared.state.lock().unwrap().nodes[&parent.id].clone();
            if existing.is_none() {
                self.check_access(parent.id, &parent_node, 3, &FuseAccessOptions {
                    operation: controls.clone(), synchronization: options.synchronization,
                    write_operation: options.write_operation, append_bytes: None,
                })?;
            }
            let original_upper = if let Some((_, entry)) = &existing {
                match entry.stat.metadata.kind {
                    VfsEntryKind::Symlink => return Err("ELOOP: create does not follow symlinks".into()),
                    VfsEntryKind::File => (),
                    _ => return Err("EISDIR: expected a regular file".into()),
                }
                let node = self.shared.state.lock().unwrap().nodes[&entry.ino.id].clone();
                let mask = match options.access { FuseAccess::Read => 4, FuseAccess::Write => 2, FuseAccess::ReadWrite => 6 }
                    | if matches!(options.flag, FuseCreateFlag::Write | FuseCreateFlag::WriteExclusive) { 2 } else { 0 };
                self.check_access(entry.ino.id, &node, mask, &FuseAccessOptions {
                    operation: controls.clone(), synchronization: options.synchronization,
                    write_operation: options.write_operation, append_bytes: None,
                })?;
                node.upper
            } else { None };
            let mut observations = guards.observations.to_vec();
            if original_upper.is_none() && self.lower_visible(parent.id, name) {
                if let Some(lower) = parent_node.lower {
                    let expected = match &options.expected {
                        FuseExpected::Revision(expected) => Some(expected.clone()),
                        _ => existing.as_ref().map(|(_, entry)| entry.stat.revision.clone().ok_or("ENOTSUP: overlay source revisions unavailable")).transpose()?,
                    };
                    observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                        parent: lower, name: name.to_vec(), expected,
                    }))?);
                }
            }
            let guards = FuseMutationOptions { observations: &observations, ..guards };
            self.observations(&guards)?;
            let copied_revision = if let Some((_, entry)) = &existing {
                self.copy_up(entry.ino.id, &controls, &guards, None).await?.1
            } else { None };
            let (upper, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
            let expected = match &options.expected {
                FuseExpected::Any => FuseExpected::Any,
                FuseExpected::Absent => FuseExpected::Absent,
                FuseExpected::Revision(revision) => FuseExpected::Revision(if original_upper.is_some() {
                    revision.clone()
                } else { copied_revision.ok_or("ENOTSUP: overlay upper revisions unavailable")? }),
            };
            let observations = self.observations(&guards)?;
            let created = self.shared.layers[0].create(upper, name, &FuseCreateOptions {
                mutation: FuseMutationOptions { operation: controls, observations: &observations, ..Default::default() },
                expected, synchronization: options.synchronization, write_operation: options.write_operation,
                flag: options.flag, access: options.access, mode: options.mode, own_cleanup: options.own_cleanup,
            }).await?;
            let backing = created.entry.ino;
            let entry = match self.adopt_upper(parent, name, created.entry) {
                Ok(entry) => entry,
                Err(reason) => {
                    self.record(self.shared.layers[0].release(backing, created.fh, &FuseReleaseOptions { discard: true }));
                    self.record(self.shared.layers[0].forget(backing, 1));
                    if let Some(cleanup) = created.cleanup { self.discard_cleanup(cleanup).await; }
                    return Err(reason);
                }
            };
            let retained = Lookup { fs: self, ino: entry.ino };
            let handle = {
                let mut state = self.shared.state.lock().unwrap();
                state.allocate().inspect(|&id| {
                    state.nodes.get_mut(&entry.ino.id).unwrap().opens += 1;
                    state.files.insert(id, File { node: entry.ino.id, layer: 0, ino: backing, fh: created.fh });
                })
            };
            let id = match handle {
                Ok(id) => id,
                Err(reason) => {
                    self.record(self.shared.layers[0].release(backing, created.fh, &FuseReleaseOptions { discard: true }));
                    if let Some(cleanup) = created.cleanup { self.discard_cleanup(cleanup).await; }
                    return Err(reason);
                }
            };
            let cleanup = created.cleanup.map(|cleanup| self.own_cleanup(id, parent, name, &entry, cleanup));
            std::mem::forget(retained);
            Ok(FuseCreatedEntry {
                entry, fh: FuseFileHandle { scope: self.shared.scope, id }, creation: created.creation, cleanup,
            })
        }.await;
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                "EBADF: overlay destroyed".into()
            } else { reason }
        })
    }
}

impl OverlayFuse {
    pub(super) async fn create_private_file(
        &self,
        parent: FuseInode,
        mode: u32,
        options: &FuseOptions<'_>,
    ) -> Result<FuseCreatedEntry, String> {
        let result = async {
            options.check()?;
            if mode > 0o7777 { return Err("EINVAL: invalid anonymous file mode".into()); }
            let (_, _operation) = self.admit(parent)?;
            let cancel = CancellationToken::linked([Some(&self.shared.abort), options.cancel].into_iter().flatten());
            let controls = FuseOptions { cancel: Some(&cancel), check: options.check, removal: options.removal.clone() };
            let _mutation = self.mutation(&controls).await?;
            let node = self.shared.state.lock().unwrap().nodes[&parent.id].clone();
            let (layer, backing) = node.selected();
            if self.shared.layers[layer].getattr(backing, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?.metadata.kind != VfsEntryKind::Directory {
                return Err("ENOTDIR: anonymous file parent must be a directory".into());
            }
            self.check_access(parent.id, &node, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
            let (id, handle) = {
                let mut state = self.shared.state.lock().unwrap();
                (state.allocate()?, state.allocate()?)
            };
            let (upper, _) = self.copy_up(parent.id, &controls, &Default::default(), None).await?;
            let created = self.shared.layers[0].create_anonymous(upper, mode, &controls).await?;
            if let Err(reason) = controls.check() {
                self.record(self.shared.layers[0].release(created.entry.ino, created.fh, &FuseReleaseOptions { discard: true }));
                self.record(self.shared.layers[0].forget(created.entry.ino, 1));
                return Err(reason);
            }
            {
                let mut state = self.shared.state.lock().unwrap();
                if let Some(boundary) = node.boundary { state.nodes.get_mut(&boundary).unwrap().dependents += 1; }
                state.nodes.insert(id, Node {
                    parent: node.boundary, name: Vec::new(), upper: Some(created.entry.ino), lower: None,
                    boundary: node.boundary, references: 1, opens: 1, closing: 0, dependents: 0, pending: 0,
                    children: HashMap::new(),
                    version: 0,
                    directory_layers: [None, None],
                });
                state.files.insert(handle, File { node: id, layer: 0, ino: created.entry.ino, fh: created.fh });
            }
            Ok(FuseCreatedEntry {
                entry: FuseEntry { ino: self.inode(id), stat: self.qualify(id, 0, created.entry.stat, options)?, boundary: node.boundary.map(|id| self.inode(id)) },
                fh: FuseFileHandle { scope: self.shared.scope, id: handle },
                creation: created.creation, cleanup: created.cleanup,
            })
        }.await;
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") { "EBADF: overlay destroyed".into() } else { reason }
        })
    }
}
