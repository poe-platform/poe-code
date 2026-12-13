use super::*;

impl OverlayFuse {
    pub(super) async fn set_attributes(
        &self,
        ino: FuseInode,
        attributes: &FuseAttributes,
        fh: Option<FuseFileHandle>,
        options: &FuseSetattrOptions<'_>,
    ) -> Result<FuseStat, String> {
        let result = async {
            options.mutation.operation.check()?;
            if attributes.mode.is_some_and(|mode| mode > 0o7777) {
                return Err("EINVAL: invalid overlay mode".into());
            }
            let (file, _operation) = {
                let mut state = self.live()?;
                let file = match fh {
                    Some(fh) => Some(
                        *state
                            .files
                            .get(&fh.id)
                            .filter(|file| fh.scope == self.shared.scope && file.node == ino.id)
                            .ok_or("EBADF: invalid overlay file handle")?,
                    ),
                    None => None,
                };
                let mut pins = vec![ino];
                pins.extend(options.mutation.entries.iter().map(|binding| binding.parent));
                for binding in options.mutation.ancestors {
                    pins.extend([binding.parent, binding.ino]);
                }
                (file, self.operation(&mut state, pins, fh.map(|fh| fh.id))?)
            };
            if file.is_some_and(|file| file.layer == 1) && attributes.size.is_some() {
                return Err("EBADF: lower overlay handle is not writable".into());
            }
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
            let _mutation = self.mutation(&controls).await?;
            let node = self.shared.state.lock().unwrap().nodes[&ino.id].clone();
            let (layer, backing) = file.map_or_else(|| node.selected(), |file| (file.layer, file.ino));
            let mut observations = options.mutation.observations.to_vec();
            let expected_backing = if let Some(expected) = &options.expected {
                self.getattr(ino, fh, &FuseGetattrOptions {
                    operation: controls.clone(), expected: Some(expected.clone()),
                })?;
                let expected = if expected.scope == self.shared.scope {
                    expected.backing.as_deref().ok_or("EAGAIN: invalid overlay directory revision")?
                } else { expected };
                if layer == 1 {
                    observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Revision {
                        ino: backing, expected,
                    })?);
                }
                Some(expected.clone())
            } else { None };
            let guards = FuseMutationOptions {
                operation: controls.clone(),
                observations: &observations,
                ..options.mutation
            };
            self.observations(&guards)?;
            // Failed resize must not leave an old lower copy hiding newer data.
            self.shared.state.lock().unwrap().copying = attributes.size.is_some();
            let copying = materialize::Copying(self);
            let result = async {
                let (upper, copied_revision) = self.copy_up(ino.id, &controls, &guards, attributes.size).await?;
                let expected = if options.expected.is_some() && layer == 1 {
                    Some(copied_revision.ok_or("ENOTSUP: overlay upper revisions unavailable")?)
                } else {
                    expected_backing
                };
                let observations = self.observations(&guards)?;
                let stat = self.shared.layers[0]
                    .setattr(
                        upper,
                        attributes,
                        file.filter(|file| file.layer == 0).map(|file| file.fh),
                        &FuseSetattrOptions {
                            expected,
                            mutation: FuseMutationOptions {
                                operation: controls,
                                observations: &observations,
                                ..Default::default()
                            },
                        },
                    )
                    .await?;
                self.keep_copies();
                self.qualify(ino.id, 0, stat, &options.mutation.operation)
            }.await;
            drop(copying);
            let cleanup = self.rollback_copies().await;
            match result {
                Ok(stat) => cleanup.map(|()| stat),
                Err(reason) => { self.record(cleanup); Err(reason) }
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
