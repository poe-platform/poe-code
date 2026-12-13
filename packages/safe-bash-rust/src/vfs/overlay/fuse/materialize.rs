use super::*;

#[derive(Clone)]
pub(super) struct Copy {
    pub node: u64,
    pub ino: FuseInode,
    pub parent: FuseInode,
    pub name: Vec<u8>,
    pub revision: Option<FuseRevision>,
    pub directory: bool,
}

// The journal lives in the filesystem so dropping a suspended rename or its
// rollback cannot strand copies. The next mutation or destruction drains it.
pub(super) struct Copying<'a>(pub &'a OverlayFuse);
impl Drop for Copying<'_> {
    fn drop(&mut self) {
        self.0.shared.state.lock().unwrap().copying = false;
    }
}

impl OverlayFuse {
    pub(super) fn settle_copy(&self, copied: &Copy, remove: bool) {
        let mut state = self.shared.state.lock().unwrap();
        let node = state.nodes.get_mut(&copied.node).unwrap();
        let detached = remove && node.upper == Some(copied.ino);
        if detached {
            node.upper = None;
        }
        node.pending -= 1;
        state.copies.pop();
        state.generation = state.generation.wrapping_add(1);
        let mut retired = Vec::new();
        self.collect(&mut state, copied.node, &mut retired);
        drop(state);
        if detached {
            self.record(self.shared.layers[0].forget(copied.ino, 1));
            self.release_origins(copied.node, false);
        }
        self.record(self.forget_backing(retired));
    }

    pub(super) async fn rollback_copies(&self) -> Result<(), String> {
        let mut failure = None;
        loop {
            let Some(copied) = self.shared.state.lock().unwrap().copies.last().cloned() else {
                break;
            };
            // A producer window may let another caller open this upper copy.
            // Keep its namespace binding even if that caller has not written yet.
            let open_copy = if copied.directory { false } else {
                let state = self.shared.state.lock().unwrap();
                let matches = |file: &File| file.layer == 0 && file.ino == copied.ino;
                state.files.values().any(matches) || state.borrowed.values().any(|borrowed| {
                    matches!(&borrowed.retired, Some(Held::File(file, _)) if matches(file))
                })
            };
            if open_copy {
                self.settle_copy(&copied, false);
                continue;
            }
            let result = async {
                let expected = if copied.directory {
                    // Only an empty directory may be rolled back. The inode
                    // guard refuses a replacement; rmdir preserves new children.
                    self.shared.layers[0]
                        .getattr(copied.ino, None, &Default::default())?
                        .revision
                } else {
                    copied.revision.clone()
                };
                let ancestors = [FuseAncestorBinding {
                    parent: copied.parent,
                    name: copied.name.clone(),
                    ino: copied.ino,
                }];
                let options = FuseRemoveOptions {
                    mutation: FuseMutationOptions {
                        ancestors: &ancestors,
                        ..Default::default()
                    },
                    expected: Some(expected.ok_or("ENOTSUP: copy rollback requires revisions")?),
                    ..Default::default()
                };
                if copied.directory {
                    self.shared.layers[0]
                        .rmdir(copied.parent, &copied.name, &options)
                        .await
                } else {
                    self.shared.layers[0]
                        .unlink(copied.parent, &copied.name, &options)
                        .await
                }
                .map(|_| ())
            }
            .await;
            // A writer owns its changed copy while it is still bound here. If
            // the namespace was replaced, retire this transaction's stale pin.
            let detached = match result {
                Ok(()) => true,
                Err(reason) if reason.starts_with("ENOENT:") => true,
                Err(reason) if reason.starts_with("EAGAIN:") => {
                    let upper = &self.shared.layers[0];
                    match upper.lookup(copied.parent, &copied.name, &Default::default()) {
                        Ok(entry) => {
                            self.record(upper.forget(entry.ino, 1));
                            entry.ino != copied.ino
                        }
                        Err(reason) if reason.starts_with("ENOENT:") => true,
                        Err(reason) => { failure.get_or_insert(reason); false }
                    }
                }
                Err(reason) => {
                    if !reason.starts_with("ENOTEMPTY:") { failure.get_or_insert(reason); }
                    false
                }
            };
            self.settle_copy(&copied, detached);
        }
        failure.map_or(Ok(()), Err)
    }

    pub(super) fn keep_copies(&self) {
        loop {
            let Some(copied) = self.shared.state.lock().unwrap().copies.last().cloned() else {
                break;
            };
            self.settle_copy(&copied, false);
        }
    }

    pub(super) async fn materialize_tree(
        &self,
        root: FuseInode,
        controls: &FuseOptions<'_>,
        guards: &FuseMutationOptions<'_>,
        observations: &mut Vec<FuseAtomicObservation>,
    ) -> Result<(), String> {
        let mut pending = vec![(root, None)];
        let mut retained_bytes = 0usize;
        while let Some((ino, _lookup)) = pending.pop() {
            controls.check()?;
            let node = self.shared.state.lock().unwrap().nodes[&ino.id].clone();
            let (layer, backing) = node.selected();
            let stat = self.shared.layers[layer].getattr(backing, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
            if let Some(lower) = node
                .lower
                .filter(|_| node.upper.is_none() || stat.metadata.kind == VfsEntryKind::Directory)
            {
                let stat = self.shared.layers[1].getattr(lower, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
                let parent = self.shared.state.lock().unwrap().nodes[&node.parent.unwrap()]
                    .lower
                    .ok_or("EAGAIN: materialization lower parent detached")?;
                observations.push(self.shared.layers[1].observe(
                    FuseAtomicCondition::Entry(
                        &FuseEntryBinding {
                            parent,
                            name: node.name.clone(),
                            expected:
                                Some(
                                    stat.revision.ok_or(
                                        "ENOTSUP: materialization requires lower revisions",
                                    )?,
                                ),
                        },
                    ),
                )?);
            }
            let guarded = FuseMutationOptions {
                operation: guards.operation.clone(),
                observations,
                ..*guards
            };
            self.copy_up(ino.id, controls, &guarded, None).await?;
            if stat.metadata.kind != VfsEntryKind::Directory || node.lower.is_none() {
                continue;
            }
            let dh = self.opendir(ino, controls)?;
            let children = (|| {
                let mut names = Vec::new();
                let mut cookie = 0;
                loop {
                    let page = self.readdir(ino, dh, cookie, 128, controls)?;
                    for child in page.entries {
                        retained_bytes = retained_bytes
                            .checked_add(child.name.len() + 64)
                            .ok_or("EFBIG: overlay tree metadata limit")?;
                        if retained_bytes > 16 * 1024 * 1024 {
                            return Err("EFBIG: overlay tree metadata limit".into());
                        }
                        cookie = child.cookie;
                        names.push(child.name);
                    }
                    if page.eof {
                        return Ok(names);
                    }
                }
            })();
            let cleanup = self.releasedir(ino, dh);
            let children: Vec<Vec<u8>> = match children {
                Ok(children) => {
                    cleanup?;
                    children
                }
                Err(reason) => {
                    self.record(cleanup);
                    return Err(reason);
                }
            };
            for name in children {
                let child = self.lookup_pinned(ino, &name, controls)?;
                if child.boundary
                    != self.shared.state.lock().unwrap().nodes[&root.id]
                        .boundary
                        .map(|id| self.inode(id))
                {
                    self.record(self.forget(child.ino, 1));
                    return Err("EXDEV: materialization crosses overlay boundary".into());
                }
                pending.push((
                    child.ino,
                    Some(Lookup {
                        fs: self,
                        ino: child.ino,
                    }),
                ));
            }
        }
        Ok(())
    }
}
