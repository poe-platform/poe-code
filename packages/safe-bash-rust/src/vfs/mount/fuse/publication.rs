use super::*;

impl MountFuse {
    pub(super) async fn publish_file<'a>(
        &'a self,
        parent: FuseInode,
        name: &'a [u8],
        source: Box<dyn FuseByteSource + 'a>,
        options: &'a FusePublicationOptions<'a>,
    ) -> Result<FusePublishedEntry, String> {
        if options.preserve_identity && options.backup.as_ref().is_some_and(|b| b.rename) {
            return Err("EINVAL: backup cannot preserve target identity".into());
        }
        let (node, entries, ancestors, remove, backup, publication) = {
            let mut state = self.live()?;
            options.mutation.operation.check()?;
            let node = self.mutation_parent(&state, parent, name)?;
            let (entries, ancestors) = self.guards(&state, node.mount, &options.mutation)?;
            let (remove, _) = self.guards(
                &state,
                node.mount,
                &FuseMutationOptions {
                    operation: options.mutation.operation.clone(),
                    entries: options.remove,
                    ancestors: &[],
                    observations: options.mutation.observations,
                },
            )?;
            let backup = if let Some(backup) = &options.backup {
                let destination = self.mutation_parent(&state, backup.parent, &backup.name)?;
                if node.mount != destination.mount {
                    return Err(error("EXDEV", "publication backup spans mounts"));
                }
                let (entries, ancestors) = self.guards(&state, node.mount, &backup.mutation)?;
                Some((destination.backing.unwrap(), entries, ancestors))
            } else {
                None
            };
            let mut pins = vec![parent];
            Self::mutation_pins(&mut pins, &options.mutation);
            pins.extend(options.remove.iter().map(|binding| binding.parent));
            if let Some(backup) = &options.backup {
                pins.push(backup.parent);
                Self::mutation_pins(&mut pins, &backup.mutation);
            }
            let publication = self.operation(&mut state, pins, None)?;
            (node, entries, ancestors, remove, backup, publication)
        };
        let combined = crate::CancellationToken::linked(
            [Some(&self.abort), options.mutation.operation.cancel, options.backup.as_ref().and_then(|b| b.mutation.operation.cancel)]
                .into_iter()
                .flatten(),
        );
        let mapped = FusePublicationOptions {
            mutation: FuseMutationOptions {
                operation: FuseOptions {
                    cancel: Some(&combined),
                    check: options.mutation.operation.check,
                    removal: options.mutation.operation.removal.clone(),
                },
                entries: &entries,
                ancestors: &ancestors,
                observations: options.mutation.observations,
            },
            expected: options.expected.clone(),
            max_bytes: options.max_bytes,
            mode: options.mode,
            atime_ns: options.atime_ns,
            mtime_ns: options.mtime_ns,
            own_cleanup: options.own_cleanup,
            preserve_identity: options.preserve_identity,
            reserve_copy_up_capacity: options.reserve_copy_up_capacity,
            remove: &remove,
            backup: options.backup.as_ref().zip(backup.as_ref()).map(
                |(original, (parent, entries, ancestors))| FusePublicationBackup {
                    rename: original.rename,
                    mutation: FuseMutationOptions {
                        operation: original.mutation.operation.clone(),
                        entries,
                        ancestors,
                        observations: original.mutation.observations,
                    },
                    parent: *parent,
                    name: original.name.clone(),
                    expected: original.expected.clone(),
                },
            ),
        };
        let core = &self.mounts[node.mount].core;
        let published = publication
            .await_backing(core.publish(node.backing.unwrap(), name, source, &mapped))
            .await?;
        let backing = published.entry.ino;
        let acquired = {
            let mut state = self
                .state
                .lock()
                .map_err(|_| error("EIO", "mount state poisoned"))?;
            self.acquired(&mut state, &node, published.entry)
        };
        match acquired {
            Ok(entry) => Ok(FusePublishedEntry {
                entry,
                cleanup: published.cleanup,
            }),
            Err(reason) => {
                let cleanup = published
                    .cleanup
                    .map(|lease| self.remove_failed_cleanup(lease));
                self.record_cleanup(core.forget(backing, 1));
                if let Some(cleanup) = cleanup {
                    cleanup.await;
                }
                Err(reason)
            }
        }
    }

    pub(super) async fn publish_files<'a>(
        &'a self,
        mut files: Vec<FuseBatchFile<'a>>,
        options: &'a FuseMutationOptions<'a>,
    ) -> Result<Vec<FuseEntry>, String> {
        let (parents, mount, entries, ancestors, operation) = {
            let mut state = self.live()?;
            options.operation.check()?;
            let parents = files
                .iter()
                .map(|file| self.mutation_parent(&state, file.parent, &file.name))
                .collect::<Result<Vec<_>, _>>()?;
            let mount = parents.first().unwrap_or(&state.nodes[&self.root]).mount;
            if parents.iter().any(|p| p.mount != mount) {
                return Err(error("ENOTSUP", "atomic publication spans mount routes"));
            }
            let (entries, ancestors) = self.guards(&state, mount, options)?;
            let mut pins = files.iter().map(|file| file.parent).collect();
            Self::mutation_pins(&mut pins, options);
            let operation = self.operation(&mut state, pins, None)?;
            (parents, mount, entries, ancestors, operation)
        };
        for (file, node) in files.iter_mut().zip(&parents) {
            file.parent = node.backing.unwrap();
        }
        let cancel = crate::CancellationToken::linked(
            [Some(&self.abort), options.operation.cancel]
                .into_iter()
                .flatten(),
        );
        let mapped = FuseMutationOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                check: options.operation.check,
                removal: options.operation.removal.clone(),
            },
            entries: &entries,
            ancestors: &ancestors,
            observations: options.observations,
        };
        let core = &self.mounts[mount].core;
        let published = operation
            .await_backing(core.publish_batch(files, &mapped))
            .await?;
        if published.len() != parents.len() {
            for entry in published {
                self.record_cleanup(core.forget(entry.ino, 1));
            }
            return Err(error("EIO", "incorrect batch publication result count"));
        }
        let mut acquired = Vec::<FuseEntry>::with_capacity(published.len());
        let mut published = published.into_iter();
        for parent in parents {
            let entry = published.next().unwrap();
            let ino = entry.ino;
            let result = self.acquired(&mut self.state.lock().unwrap(), &parent, entry);
            match result {
                Ok(entry) => acquired.push(entry),
                Err(reason) => {
                    self.record_cleanup(core.forget(ino, 1));
                    for remaining in published {
                        self.record_cleanup(core.forget(remaining.ino, 1));
                    }
                    for entry in acquired {
                        self.record_cleanup(self.forget(entry.ino, 1));
                    }
                    return Err(reason);
                }
            }
        }
        Ok(acquired)
    }
}
