use super::*;

impl OverlayFuse {
    pub(super) async fn make_link(
        &self,
        ino: FuseInode,
        parent: FuseInode,
        name: &[u8],
        options: &FuseLinkOptions<'_>,
    ) -> Result<FuseEntry, String> {
        let result = async {
            if options.backup.is_some() {
                return Err("ENOTSUP: overlay hardlink backup unavailable".into());
            }
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![ino, parent];
                pins.extend(options.mutation.entries.iter().map(|binding| binding.parent));
                for binding in options.mutation.ancestors {
                    pins.extend([binding.parent, binding.ino]);
                }
                self.operation(&mut state, pins, None)?
            };
            let cancel = CancellationToken::linked(
                [Some(&self.shared.abort), options.mutation.operation.cancel].into_iter().flatten(),
            );
            let controls = FuseOptions { cancel: Some(&cancel), check: options.mutation.operation.check, removal: options.mutation.operation.removal.clone() };
            let _mutation = self.mutation(&controls).await?;
            let guards = FuseMutationOptions { operation: controls.clone(), ..options.mutation };
            self.observations(&guards)?;
            let (source, destination) = {
                let state = self.shared.state.lock().unwrap();
                (state.nodes[&ino.id].clone(), state.nodes[&parent.id].clone())
            };
            let (layer, backing) = source.selected();
            let before = self.shared.layers[layer].getattr(backing, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
            match before.metadata.kind {
                VfsEntryKind::Directory => return Err("EPERM: directory hardlinks are forbidden".into()),
                VfsEntryKind::File | VfsEntryKind::Symlink => (),
                _ => return Err("ENOTSUP: special-file hardlinks unavailable".into()),
            }
            if source.boundary != destination.boundary {
                return Err("EXDEV: hardlink crosses overlay boundary".into());
            }
            let existing = match self.lookup_pinned(parent, name, &controls) {
                Ok(entry) => Some((Lookup { fs: self, ino: entry.ino }, entry)),
                Err(reason) if reason.starts_with("ENOENT:") => None,
                Err(reason) => return Err(reason),
            };
            match &options.expected {
                FuseExpected::Any | FuseExpected::Absent if existing.is_some() => return Err("EEXIST: hardlink destination exists".into()),
                FuseExpected::Revision(expected) => {
                    let entry = &existing.as_ref().ok_or("EAGAIN: overlay hardlink destination changed")?.1;
                    self.getattr(entry.ino, None, &FuseGetattrOptions {
                        operation: controls.clone(), expected: Some(expected.clone()),
                    })?;
                }
                _ => (),
            }
            if existing.as_ref().is_some_and(|(_, entry)| entry.stat.metadata.kind == VfsEntryKind::Directory) {
                return Err("EISDIR: hardlink destination is a directory".into());
            }
            self.check_access(parent.id, &destination, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
            let mut observations = guards.observations.to_vec();
            if layer == 1 {
                if before.metadata.nlink.is_some_and(|count| count > 1) {
                    return Err("ENOTSUP: overlay copy-up cannot split a lower hardlink group".into());
                }
                let source_parent = source.parent.ok_or("ENOENT: overlay source has no name")?;
                let owner = self.shared.state.lock().unwrap().nodes[&source_parent].clone();
                if owner.children.get(&source.name) != Some(&ino.id) {
                    return Err("ENOENT: overlay source name replaced".into());
                }
                self.check_access(source_parent, &owner, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
                let revision = before.revision.clone().ok_or("ENOTSUP: overlay source revisions unavailable")?;
                observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding {
                    parent: owner.lower.ok_or("ENOENT: overlay source parent missing")?, name: source.name.clone(), expected: Some(revision),
                }))?);
            }
            let original_upper = existing.as_ref().and_then(|(_, entry)| self.shared.state.lock().unwrap().nodes[&entry.ino.id].upper);
            if original_upper.is_none() && self.lower_visible(parent.id, name) {
                if let Some(lower) = destination.lower {
                    let expected = match &options.expected {
                        FuseExpected::Revision(expected) => Some(expected.clone()),
                        _ => existing.as_ref().map(|(_, entry)| entry.stat.revision.clone().ok_or("ENOTSUP: overlay destination revisions unavailable")).transpose()?,
                    };
                    observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding { parent: lower, name: name.to_vec(), expected }))?);
                }
            }
            let guards = FuseMutationOptions { observations: &observations, ..guards };
            self.observations(&guards)?;
            let mut origin = if before.metadata.kind == VfsEntryKind::Symlink && (layer == 1 || self.shared.state.lock().unwrap().origins.contains_key(&ino.id)) {
                Some(self.prepare_origin(ino.id, &controls)?)
            } else { None };
            if let Some(origin) = &origin {
                let destination = {
                    let state = self.shared.state.lock().unwrap();
                    [b"/".as_slice(), Self::child_path(&state, parent.id, name).join(&b'/').as_slice()].concat()
                };
                self.origin_destination(origin, &destination)?;
            }
            let (upper_source, copied) = self.copy_up(ino.id, &controls, &guards, None).await?;
            let (upper_parent, _) = self.copy_up(parent.id, &controls, &guards, None).await?;
            let expected = match &options.expected {
                FuseExpected::Revision(revision) if original_upper.is_some() => FuseExpected::Revision(revision.clone()),
                FuseExpected::Revision(_) if existing.as_ref().is_some_and(|(_, entry)| entry.ino == ino) => FuseExpected::Revision(copied.ok_or("ENOTSUP: overlay copied revision unavailable")?),
                _ => FuseExpected::Absent,
            };
            let observations = self.observations(&guards)?;
            let linked = self.shared.layers[0].link(upper_source, upper_parent, name, &FuseLinkOptions {
                mutation: FuseMutationOptions { operation: controls, observations: &observations, ..Default::default() }, expected, backup: None,
            }).await?;
            let backing = linked.ino;
            match self.adopt_upper(parent, name, linked) {
                Ok(entry) => {
                    if let Some(origin) = &mut origin { self.attach_origin(entry.ino.id, origin); }
                    Ok(entry)
                },
                Err(reason) => { self.record(self.shared.layers[0].forget(backing, 1)); Err(reason) }
            }
        }.await;
        result.map_err(|reason: String| {
            if self.shared.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") { "EBADF: overlay destroyed".into() } else { reason }
        })
    }
}
