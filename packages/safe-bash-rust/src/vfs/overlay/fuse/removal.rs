use super::*;

struct Removing<'a>(&'a OverlayFuse);
impl Drop for Removing<'_> {
    fn drop(&mut self) {
        let mut state = self.0.state.lock().unwrap();
        state.removing = None;
        state.generation = state.generation.wrapping_add(1);
    }
}

impl OverlayFuse {
    pub(super) fn child_path(state: &State, parent: u64, name: &[u8]) -> Vec<Vec<u8>> {
        let mut path = vec![name.to_vec()];
        let mut current = parent;
        while let Some(parent) = state.nodes[&current].parent {
            let node = &state.nodes[&current];
            if !node.name.is_empty() { path.push(node.name.clone()); }
            current = parent;
        }
        path.reverse();
        path
    }
    pub(super) fn lower_visible(&self, parent: u64, name: &[u8]) -> bool {
        let state = self.state.lock().unwrap();
        let path = Self::child_path(&state, parent, name);
        !state.whiteouts.iter().any(|hidden| path.starts_with(hidden))
    }
    fn hide_entry(&self, parent: FuseInode, name: &[u8], ino: FuseInode) {
        let mut state = self.state.lock().unwrap();
        let path = Self::child_path(&state, parent.id, name);
        state.whiteouts.insert(path);
        let owner = state.nodes.get_mut(&parent.id).unwrap();
        if owner.children.get(name) == Some(&ino.id) { owner.children.remove(name); }
    }
    pub(super) async fn remove_file(
        &self,
        parent: FuseInode,
        name: &[u8],
        options: &FuseRemoveOptions<'_>,
    ) -> Result<Option<FuseRemovalReceipt>, String> {
        let result = async {
            validate_name(name)?;
            std::str::from_utf8(name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            options.mutation.operation.check()?;
            let _operation = {
                let mut state = self.live()?;
                let mut pins = vec![parent];
                for binding in options.mutation.ancestors { pins.extend([binding.parent, binding.ino]); }
                self.operation(&mut state, pins, None)?
            };
            let cancel = CancellationToken::linked([Some(&self.abort), options.mutation.operation.cancel].into_iter().flatten());
            let controls = FuseOptions { cancel: Some(&cancel), removal: options.mutation.operation.removal.clone() };
            let _mutation = self.mutation(&controls).await?;
            let guards = FuseMutationOptions { operation: controls.clone(), ..options.mutation };
            self.observations(&guards)?;
            let entry = self.lookup_pinned(parent, name, &controls)?;
            let _lookup = Lookup { fs: self, ino: entry.ino };
            if entry.stat.metadata.kind == VfsEntryKind::Directory { return Err("EISDIR: unlink cannot remove a directory".into()); }
            if options.expected.as_ref().is_some_and(|expected| entry.stat.revision.as_ref() != Some(expected)) { return Err("EAGAIN: overlay removal target changed".into()); }
            let (owner, target) = {
                let state = self.state.lock().unwrap(); (state.nodes[&parent.id].clone(), state.nodes[&entry.ino.id].clone())
            };
            self.check_access(parent.id, &owner, 3, &FuseAccessOptions { operation: controls.clone(), ..Default::default() })?;
            let mut observed = guards.observations.to_vec();
            if target.upper.is_none() {
                let expected = entry.stat.revision.clone().ok_or("ENOTSUP: lower removal requires revisions")?;
                observed.push(self.layers[1].observe(FuseAtomicCondition::Entry(&FuseEntryBinding { parent: owner.lower.ok_or("ENOENT: overlay lower parent missing")?, name: name.to_vec(), expected: Some(expected) }))?);
            }
            let guards = FuseMutationOptions { observations: &observed, ..guards };
            self.observations(&guards)?;
            {
                let mut state = self.state.lock().unwrap();
                state.removing = Some(Self::child_path(&state, parent.id, name));
                state.generation = state.generation.wrapping_add(1);
            }
            let _removing = Removing(self);
            let (upper, _) = self.copy_up(parent.id, &controls, &guards).await?;
            let mut observations = self.observations(&guards)?;
            if target.upper.is_some() {
                let receipt = self.layers[0].unlink(upper, name, &FuseRemoveOptions {
                    mutation: FuseMutationOptions { operation: controls, observations: &observations, ..Default::default() },
                    expected: options.expected.clone(), return_receipt: options.return_receipt,
                }).await?;
                self.hide_entry(parent, name, entry.ino);
                Ok(receipt.map(|receipt| FuseRemovalReceipt { entry: self.qualify(entry.ino.id, receipt.entry), parent: self.qualify(parent.id, receipt.parent) }))
            } else {
                observations.push(self.layers[0].observe(FuseAtomicCondition::Entry(&FuseEntryBinding { parent: upper, name: name.to_vec(), expected: None }))?);
                let parent_stat = if options.return_receipt {
                    let stat = self.layers[0].getattr(upper, None, &controls)?;
                    observations.push(self.layers[0].observe(FuseAtomicCondition::Revision { ino: upper, expected: stat.revision.as_ref().ok_or("ENOTSUP: removal receipt requires parent revisions")? })?);
                    Some(stat)
                } else { None };
                FuseAtomicObservation::commit(&observations, &controls, || { self.hide_entry(parent, name, entry.ino); Ok(()) })?;
                Ok(parent_stat.map(|parent_stat| {
                    let mut stat = entry.stat; stat.metadata.nlink = Some(0);
                    FuseRemovalReceipt { entry: stat, parent: self.qualify(parent.id, parent_stat) }
                }))
            }
        }.await;
        result.map_err(|reason: String| {
            if self.closing.load(Ordering::Acquire) && reason.starts_with("ECANCELED:") { "EBADF: overlay destroyed".into() } else { reason }
        })
    }
}
