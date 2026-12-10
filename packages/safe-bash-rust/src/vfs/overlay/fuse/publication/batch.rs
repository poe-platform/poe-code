use super::*;

struct Target<'a> {
    parent: FuseInode,
    name: Vec<u8>,
    existing: Option<Lookup<'a>>,
    lower_visible: Option<bool>,
}

impl OverlayFuse {
    pub(in crate::vfs::overlay::fuse) async fn publish_files<'a>(
        &'a self,
        files: Vec<FuseBatchFile<'a>>,
        options: &'a FuseMutationOptions<'a>,
    ) -> Result<Vec<FuseEntry>, String> {
        let _operation = {
            let mut state = self.live()?;
            let mut pins: Vec<_> = files.iter().map(|file| file.parent).collect();
            pins.extend(options.entries.iter().map(|binding| binding.parent));
            for ancestor in options.ancestors {
                pins.extend([ancestor.parent, ancestor.ino]);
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
        let preparing = self.mutation(&controls).await?;
        let mut observations = self.observations(&FuseMutationOptions {
            operation: controls.clone(),
            ..*options
        })?;
        let upper = &self.shared.layers[0];
        let mut targets = Vec::with_capacity(files.len());
        let mut mapped = Vec::with_capacity(files.len());
        let mut seen = std::collections::HashSet::new();
        for mut file in files {
            validate_name(&file.name)?;
            std::str::from_utf8(&file.name).map_err(|_| "ENOTSUP: overlay names require UTF-8")?;
            if !seen.insert((file.parent, file.name.clone())) {
                return Err("EINVAL: duplicate batch publication destination".into());
            }
            let parent = self.shared.state.lock().unwrap().nodes[&file.parent.id].clone();
            // Materializing an upper ancestor would change the namespace outside this batch.
            let destination = parent
                .upper
                .ok_or("ENOTSUP: batch parent is absent from the upper layer")?;
            self.check_access(
                file.parent.id,
                &parent,
                3,
                &FuseAccessOptions {
                    operation: controls.clone(),
                    ..Default::default()
                },
            )?;
            let existing = match self.lookup_pinned(file.parent, &file.name, &controls) {
                Ok(entry) => Some((
                    Lookup {
                        fs: self,
                        ino: entry.ino,
                    },
                    entry,
                )),
                Err(error) if error.starts_with("ENOENT:") => None,
                Err(error) => return Err(error),
            };
            match (file.expected.as_ref(), &existing) {
                (None, Some(_)) => return Err("EEXIST: publication requires absence".into()),
                (Some(expected), current) => {
                    let entry = &current.as_ref().ok_or("EAGAIN: overlay publication target changed")?.1;
                    self.getattr(entry.ino, None, &FuseGetattrOptions {
                        operation: controls.clone(), expected: Some(expected.clone()),
                    })?;
                }
                _ => (),
            }
            if existing
                .as_ref()
                .is_some_and(|(_, e)| e.stat.metadata.kind != VfsEntryKind::File)
            {
                return Err("EINVAL: batch target must be a regular file".into());
            }
            let has_upper = existing.as_ref().is_some_and(|(_, e)| {
                self.shared.state.lock().unwrap().nodes[&e.ino.id]
                    .upper
                    .is_some()
            });
            let visible = (!has_upper).then(|| self.lower_visible(file.parent.id, &file.name));
            if let (Some(true), Some(lower)) = (visible, parent.lower) {
                observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Entry(
                    &FuseEntryBinding {
                        parent: lower,
                        name: file.name.clone(),
                        expected: file.expected.clone(),
                    },
                ))?);
            }
            targets.push(Target {
                parent: file.parent,
                name: file.name.clone(),
                existing: existing.map(|(held, _)| held),
                lower_visible: visible,
            });
            file.parent = destination;
            if !has_upper {
                file.expected = None;
            }
            mapped.push(file);
        }
        let guards = FuseMutationOptions {
            operation: controls.clone(),
            observations: &observations,
            ..Default::default()
        };
        if !observations.is_empty() {
            upper.check_entries(&guards)?;
        }
        // Keep the overlay available to producer callbacks until every source has closed.
        let remaining = Cell::new(mapped.len());
        let committing = RefCell::new(None);
        let validate = || async {
            let mutation = self.mutation(&controls).await?;
            self.observations(options)?;
            for target in &targets {
                if target
                    .lower_visible
                    .is_some_and(|v| self.lower_visible(target.parent.id, &target.name) != v)
                    || target.existing.as_ref().is_some_and(|held| {
                        self.shared.state.lock().unwrap().nodes[&target.parent.id]
                            .children
                            .get(&target.name)
                            != Some(&held.ino.id)
                    })
                {
                    return Err("EAGAIN: overlay batch binding changed".into());
                }
            }
            Ok(mutation)
        };
        let files = mapped
            .into_iter()
            .map(|file| FuseBatchFile {
                source: Box::new(CommitSource {
                    source: Some(file.source),
                    remaining: &remaining,
                    final_source: false,
                    acquire: Box::pin(validate()),
                    held: &committing,
                    eof: false,
                    closed: false,
                }),
                ..file
            })
            .collect();
        drop(preparing);
        let published = upper.publish_batch(files, &guards).await?;
        if published.len() != targets.len() {
            for entry in published {
                self.record(upper.forget(entry.ino, 1));
            }
            return Err("EIO: incorrect batch publication result count".into());
        }
        let mut acquired = Vec::<FuseEntry>::with_capacity(published.len());
        let mut published = published.into_iter();
        for target in &targets {
            let entry = published.next().unwrap();
            let ino = entry.ino;
            match self.adopt_upper(target.parent, &target.name, entry) {
                Ok(entry) => acquired.push(entry),
                Err(reason) => {
                    self.record(upper.forget(ino, 1));
                    for entry in published {
                        self.record(upper.forget(entry.ino, 1));
                    }
                    for entry in acquired {
                        drop(Lookup {
                            fs: self,
                            ino: entry.ino,
                        });
                    }
                    return Err(reason);
                }
            }
        }
        Ok(acquired)
    }
}
