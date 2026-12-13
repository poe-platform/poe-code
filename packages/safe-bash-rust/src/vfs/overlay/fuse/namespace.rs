use super::*;

impl OverlayFuse {
    // Retain each backing condition until the upper mutation checks it under
    // the shared storage locks. Refresh after copy-up changes upper bindings.
    pub(super) fn observations(
        &self,
        options: &FuseMutationOptions<'_>,
    ) -> Result<Vec<FuseAtomicObservation>, String> {
        options.operation.check()?;
        // The admitted operation pins these validated tokens even after forget.
        let bindings = {
            let state = self.shared.state.lock().unwrap();
            options
                .ancestors
                .iter()
                .map(|binding| {
                    validate_name(&binding.name)?;
                    if state.nodes[&binding.parent.id].children.get(&binding.name) != Some(&binding.ino.id) {
                        return Err("EAGAIN: overlay ancestor detached".into());
                    }
                    Ok((
                        binding,
                        state.nodes[&binding.parent.id].clone(),
                        state.nodes[&binding.ino.id].clone(),
                    ))
                })
                .collect::<Result<Vec<_>, String>>()?
        };
        let mut observations = options.observations.to_vec();
        for binding in options.entries {
            validate_name(&binding.name)?;
            let entry = match self.lookup_pinned(binding.parent, &binding.name, &options.operation) {
                Ok(entry) => Some((Lookup { fs: self, ino: entry.ino }, entry)),
                Err(reason) if reason.starts_with("ENOENT:") => None,
                Err(reason) => return Err(reason),
            };
            match (&entry, &binding.expected) {
                (Some((_, entry)), Some(expected)) => {
                    self.getattr(entry.ino, None, &FuseGetattrOptions {
                        operation: options.operation.clone(), expected: Some(expected.clone()),
                    })?;
                }
                (None, None) => {}
                _ => return Err("EAGAIN: overlay observed entry changed".into()),
            }
            let (parent, target) = {
                let state = self.shared.state.lock().unwrap();
                (state.nodes[&binding.parent.id].clone(), entry.as_ref().map(|(_, entry)| state.nodes[&entry.ino.id].clone()))
            };
            let selected = target.as_ref().map(Node::selected);
            if let Some(target) = &target
                && let Some(expected) = binding.expected.as_ref().filter(|expected| expected.scope == self.shared.scope)
            {
                if target.version != expected.version {
                    return Err("EAGAIN: overlay observed directory changed".into());
                }
                if target.upper.is_some() && let Some(lower) = target.lower {
                    observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Revision {
                        ino: lower,
                        expected: target.directory_layers[1].as_ref().ok_or("ENOTSUP: lower directory revisions unavailable")?,
                    })?);
                }
            }
            for (layer, parent) in [parent.upper, parent.lower].into_iter().enumerate() {
                let Some(parent) = parent else { continue; };
                // A visible upper entry shadows the lower entry. Whiteouts also
                // make lower changes irrelevant to this observed binding.
                if layer == 1 && (selected.is_some_and(|(layer, _)| layer == 0)
                    || !self.lower_visible(binding.parent.id, &binding.name))
                {
                    continue;
                }
                let expected = if selected.is_some_and(|(selected, _)| selected == layer) {
                    binding.expected.as_ref().map(|expected| {
                        if expected.scope == self.shared.scope {
                            expected.backing.as_deref().cloned().ok_or("EAGAIN: invalid overlay directory revision")
                        } else { Ok(expected.clone()) }
                    }).transpose()?
                } else { None };
                observations.push(self.shared.layers[layer].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                    parent, name: binding.name.clone(), expected,
                }))?);
            }
        }
        for (binding, parent, target) in bindings {
            if let (Some(parent), Some(ino)) = (parent.lower, target.lower) {
                observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Ancestor(
                    &FuseAncestorBinding {
                        parent,
                        name: binding.name.clone(),
                        ino,
                    },
                ))?);
            }
            if let Some(parent) = parent.upper {
                let condition = if let Some(ino) = target.upper {
                    self.shared.layers[0].observe(FuseAtomicCondition::Ancestor(&FuseAncestorBinding {
                        parent,
                        name: binding.name.clone(),
                        ino,
                    }))?
                } else {
                    if target.lower.is_none() {
                        return Err("EAGAIN: overlay ancestor changed".into());
                    }
                    self.shared.layers[0].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                        parent,
                        name: binding.name.clone(),
                        expected: None,
                    }))?
                };
                observations.push(condition);
            } else if parent.lower.is_none() || target.lower.is_none() {
                return Err("EAGAIN: overlay ancestor changed".into());
            }
        }
        if !observations.is_empty() {
            self.shared.layers[0].check_entries(&FuseMutationOptions {
                operation: options.operation.clone(),
                observations: &observations,
                ..Default::default()
            })?;
        }
        Ok(observations)
    }

    pub(super) fn adopt_upper(
        &self,
        parent: FuseInode,
        name: &[u8],
        entry: FuseEntry,
    ) -> Result<FuseEntry, String> {
        let mut state = self.shared.state.lock().unwrap();
        let prior = state.nodes[&parent.id].children.get(name).copied();
        let (id, boundary, reused) =
            if let Some(id) = prior.filter(|id| state.nodes[id].upper == Some(entry.ino)) {
                let node = state.nodes.get_mut(&id).unwrap();
                node.references = node
                    .references
                    .checked_add(1)
                    .ok_or("ENOSPC: overlay references exceeded")?;
                (id, node.boundary, true)
            } else {
                let id = state.allocate()?;
                let inherited = state.nodes[&parent.id].boundary;
                let boundary = if let Some(backing) = entry.boundary {
                    if backing == entry.ino {
                        Some(id)
                    } else {
                        let mut current = Some(parent.id);
                        let mut found = None;
                        while let Some(current_id) = current {
                            let node = &state.nodes[&current_id];
                            if node.upper == Some(backing) {
                                found = Some(current_id);
                                break;
                            }
                            current = node.parent;
                        }
                        let found = found.ok_or("ENOTSUP: unqualifiable overlay boundary")?;
                        let mut current = parent.id;
                        loop {
                            if Some(current) == inherited || current == found {
                                break Some(current);
                            }
                            current = state.nodes[&current].parent.unwrap();
                        }
                    }
                } else {
                    inherited
                };
                let owner = state.nodes.get_mut(&parent.id).unwrap();
                owner.children.insert(name.to_vec(), id);
                owner.dependents += 1;
                state.nodes.insert(
                    id,
                    Node {
                        parent: Some(parent.id),
                        name: name.to_vec(),
                        upper: Some(entry.ino),
                        lower: None,
                        boundary,
                        references: 1,
                        opens: 0,
                        closing: 0,
                        dependents: 0,
                        pending: 0,
                        children: HashMap::new(),
                        version: 0,
                        directory_layers: [None, None],
                    },
                );
                (id, boundary, false)
            };
        state.generation = state.generation.wrapping_add(1);
        drop(state);
        if let Some(prior) = prior.filter(|prior| *prior != id) { self.release_origins(prior, true); }
        if reused {
            self.record(self.shared.layers[0].forget(entry.ino, 1));
        }
        Ok(FuseEntry {
            ino: self.inode(id),
            stat: self.qualify(id, 0, entry.stat, &Default::default())?,
            boundary: boundary.map(|id| self.inode(id)),
        })
    }

    pub(super) async fn make_symlink(
        &self,
        parent: FuseInode,
        name: &[u8],
        target: &[u8],
        options: &FuseMutationOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let result = async {
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            if target.is_empty() || target.contains(&0) {
                return Err("EINVAL: invalid symlink target".into());
            }
            options.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent];
                pins.extend(options.entries.iter().map(|binding| binding.parent));
                for binding in options.ancestors {
                    pins.extend([binding.parent, binding.ino]);
                }
                self.operation(&mut state, pins, None)?
            };
            let cancel = CancellationToken::linked(
                [Some(&self.shared.abort), options.operation.cancel]
                    .into_iter()
                    .flatten(),
            );
            let controls = FuseOptions {
                cancel: Some(&cancel),
                check: options.operation.check,
                removal: options.operation.removal.clone(),
            };
            let guards = FuseMutationOptions {
                operation: controls.clone(),
                ..*options
            };
            let _mutation = self.mutation(&controls).await?;
            self.observations(&guards)?;
            match self.lookup_pinned(parent, name, &controls) {
                Ok(entry) => {
                    let retired = {
                        let mut state = self.shared.state.lock().unwrap();
                        state.nodes.get_mut(&entry.ino.id).unwrap().references -= 1;
                        let mut retired = Vec::new();
                        self.collect(&mut state, entry.ino.id, &mut retired);
                        retired
                    };
                    self.record(self.forget_backing(retired));
                    return Err("EEXIST: overlay entry exists".into());
                }
                Err(reason) if reason.starts_with("ENOENT:") => (),
                Err(reason) => return Err(reason),
            }
            let node = self.shared.state.lock().unwrap().nodes[&parent.id].clone();
            self.check_access(
                parent.id,
                &node,
                3,
                &FuseAccessOptions {
                    operation: controls.clone(),
                    ..Default::default()
                },
            )?;
            let mut observations = guards.observations.to_vec();
            if let Some(lower) = node.lower.filter(|_| self.lower_visible(parent.id, name)) {
                observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(
                    &FuseEntryBinding {
                        parent: lower,
                        name: name.to_vec(),
                        expected: None,
                    },
                ))?);
            }
            let guards = FuseMutationOptions {
                observations: &observations,
                ..guards
            };
            self.observations(&guards)?;
            let (upper, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
            let observations = self.observations(&guards)?;
            let created = self.shared.layers[0]
                .symlink(
                    upper,
                    name,
                    target,
                    &FuseMutationOptions {
                        operation: controls,
                        observations: &observations,
                        ..Default::default()
                    },
                )
                .await?;
            let backing = created.ino;
            match self.adopt_upper(parent, name, created) {
                Ok(entry) => Ok(entry),
                Err(reason) => {
                    self.record(self.shared.layers[0].forget(backing, 1));
                    Err(reason)
                }
            }
        }
        .await;
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                "EBADF: overlay destroyed".into()
            } else {
                reason
            }
        })
    }

    pub(super) async fn make_directory(
        &self,
        parent: FuseInode,
        name: &[u8],
        mode: Option<u32>,
        options: &FuseMkdirOptions<'_>,
    ) -> Result<FuseDirectoryCreation, String> {
        let result = async {
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            if mode.is_some_and(|bits| bits > 0o7777) || options.restore_mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid directory mode".into());
            }
            if matches!(options.expected, FuseExpected::Revision(_)) {
                return Err("EAGAIN: directory already observed".into());
            }
            if options.materialize && (options.own_cleanup || options.restore_mode.is_some() || !matches!(options.expected, FuseExpected::Any))
            {
                return Err("ENOTSUP: overlay directory leases unavailable".into());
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
                [Some(&self.shared.abort), options.mutation.operation.cancel]
                    .into_iter()
                    .flatten(),
            );
            let controls = FuseOptions {
                cancel: Some(&cancel),
                check: options.mutation.operation.check,
                removal: options.mutation.operation.removal.clone(),
            };
            let guards = FuseMutationOptions {
                operation: controls.clone(),
                ..options.mutation
            };
            let _mutation = self.mutation(&controls).await?;
            self.observations(&guards)?;
            match self.lookup_pinned(parent, name, &controls) {
                Ok(mut entry) => {
                    let retained = Lookup { fs: self, ino: entry.ino };
                    if !options.materialize || entry.stat.metadata.kind != VfsEntryKind::Directory {
                        return Err("EEXIST: overlay entry exists".into());
                    }
                    if entry.stat.implicit_directory {
                        let (owner, node) = {
                            let state = self.shared.state.lock().unwrap();
                            (state.nodes[&parent.id].clone(), state.nodes[&entry.ino.id].clone())
                        };
                        let mut observed = guards.observations.to_vec();
                        if node.upper.is_none() {
                            let expected = entry.stat.revision.as_ref().and_then(|revision| revision.backing.as_deref()).cloned().ok_or("ENOTSUP: directory materialization requires revisions")?;
                            observed.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                                parent: owner.lower.ok_or("ENOENT: lower parent missing")?, name: name.to_vec(), expected: Some(expected),
                            }))?);
                        }
                        let guards = FuseMutationOptions { observations: &observed, ..guards };
                        let (upper, _) = self.copy_up(entry.ino.id, &controls, &guards, None).await?;
                        let upper_stat = self.shared.layers[0].getattr(upper, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
                        if upper_stat.implicit_directory {
                            let (upper_parent, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
                            let observations = self.observations(&guards)?;
                            let ancestors = [FuseAncestorBinding { parent: upper_parent, name: name.to_vec(), ino: upper }];
                            let entries = [FuseEntryBinding { parent: upper_parent, name: name.to_vec(), expected: Some(upper_stat.revision.ok_or("ENOTSUP: implicit directory revisions unavailable")?) }];
                            let materialized = self.shared.layers[0].mkdir(upper_parent, name, Some(entry.stat.metadata.mode & 0o7777), &FuseMkdirOptions {
                                mutation: FuseMutationOptions { operation: controls.clone(), observations: &observations, ancestors: &ancestors, entries: &entries },
                                materialize: true, ..Default::default()
                            }).await?;
                            self.record(self.shared.layers[0].forget(materialized.entry.ino, 1));
                            if materialized.entry.ino != upper { return Err("EAGAIN: materialized directory identity changed".into()); }
                        }
                        {
                            let mut state = self.shared.state.lock().unwrap();
                            let node = state.nodes.get_mut(&entry.ino.id).unwrap();
                            node.version = node.version.wrapping_add(1);
                            state.generation = state.generation.wrapping_add(1);
                        }
                        entry.stat = self.qualify(entry.ino.id, 0, self.shared.layers[0].getattr(upper, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?, &controls)?;
                    }
                    // Transfer the retained lookup to the caller only on success.
                    std::mem::forget(retained);
                    return Ok(FuseDirectoryCreation { entry, cleanup: None, mode_restore: None });
                }
                Err(reason) if reason.starts_with("ENOENT:") => (),
                Err(reason) => return Err(reason),
            }
            let node = self.shared.state.lock().unwrap().nodes[&parent.id].clone();
            self.check_access(
                parent.id,
                &node,
                3,
                &FuseAccessOptions {
                    operation: controls.clone(),
                    ..Default::default()
                },
            )?;
            let mut observations = guards.observations.to_vec();
            // mkdir is always exclusive, including without an expected receipt.
            // Do not hide a lower entry created while upper mkdir is pending.
            if let Some(lower) = node.lower.filter(|_| self.lower_visible(parent.id, name)) {
                observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(
                    &FuseEntryBinding {
                        parent: lower,
                        name: name.to_vec(),
                        expected: None,
                    },
                ))?);
            }
            let guards = FuseMutationOptions {
                observations: &observations,
                ..guards
            };
            self.observations(&guards)?;
            if options.restore_mode.is_some() {
                let state = self.shared.state.lock().unwrap();
                for binding in guards.ancestors {
                    for ino in [binding.parent, binding.ino] {
                        if state.nodes[&ino.id].upper.is_some() { continue; }
                        // Only the parent chain gains upper authority below.
                        let mut ancestor = Some(parent.id);
                        while let Some(id) = ancestor {
                            if id == ino.id { break; }
                            ancestor = state.nodes[&id].parent;
                        }
                        if ancestor.is_none() {
                            return Err("ENOTSUP: restoration requires upper ancestor authority".into());
                        }
                    }
                }
            }
            let (upper, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
            let observations = self.observations(&guards)?;
            let restore_ancestors = if options.restore_mode.is_some() {
                let state = self.shared.state.lock().unwrap();
                guards.ancestors.iter().map(|binding| Ok(FuseAncestorBinding {
                    parent: state.nodes[&binding.parent.id].upper.ok_or("ENOTSUP: restoration requires upper ancestor authority")?,
                    name: binding.name.clone(),
                    ino: state.nodes[&binding.ino.id].upper.ok_or("ENOTSUP: restoration requires upper ancestor authority")?,
                })).collect::<Result<Vec<_>, String>>()?
            } else { Vec::new() };
            let created = self.shared.layers[0]
                .mkdir(
                    upper,
                    name,
                    mode,
                    &FuseMkdirOptions {
                        mutation: FuseMutationOptions {
                            operation: controls,
                            observations: &observations,
                            ancestors: &restore_ancestors,
                            ..Default::default()
                        },
                        expected: FuseExpected::Absent,
                        own_cleanup: options.own_cleanup,
                        restore_mode: options.restore_mode,
                        ..Default::default()
                    },
                )
                .await?;
            let backing = created.entry.ino;
            let mode_restore = created.mode_restore.map(|restore| self.own_restore(_operation.completion.id, restore));
            match self.adopt_upper(parent, name, created.entry) {
                Ok(entry) => {
                    let cleanup = created.cleanup.map(|cleanup| self.own_cleanup(_operation.completion.id, parent, name, &entry, cleanup));
                    Ok(FuseDirectoryCreation { entry, cleanup, mode_restore })
                },
                Err(reason) => {
                    self.record(self.shared.layers[0].forget(backing, 1));
                    let cleanup = created.cleanup.map(|cleanup| self.discard_cleanup(cleanup));
                    drop(_mutation);
                    if let Some(restore) = mode_restore { self.record(restore.restore().await); }
                    if let Some(cleanup) = cleanup { cleanup.await; }
                    Err(reason)
                }
            }
        }
        .await;
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") {
                "EBADF: overlay destroyed".into()
            } else {
                reason
            }
        })
    }
}
