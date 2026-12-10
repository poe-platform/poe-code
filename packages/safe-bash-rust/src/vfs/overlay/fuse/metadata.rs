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
                removal: options.mutation.operation.removal.clone(),
            };
            let _mutation = self.mutation(&controls).await?;
            let node = self.shared.state.lock().unwrap().nodes[&ino.id].clone();
            let (layer, backing) = node.selected();
            let mut observations = options.mutation.observations.to_vec();
            let expected_backing = if let Some(expected) = &options.expected {
                let before = self.shared.layers[layer].getattr(backing, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
                if self.qualify(ino.id, layer, before.clone())?.revision.as_ref() != Some(expected) {
                    return Err("EAGAIN: overlay metadata changed".into());
                }
                if layer == 1 {
                    observations.push(self.shared.layers[1].observe(FuseAtomicCondition::Revision {
                        ino: backing,
                        expected: before.revision.as_ref().ok_or("ENOTSUP: overlay source revisions unavailable")?,
                    })?);
                }
                before.revision
            } else { None };
            let guards = FuseMutationOptions {
                operation: controls.clone(),
                observations: &observations,
                ..options.mutation
            };
            self.observations(&guards)?;
            let (upper, copied_revision) = self.copy_up(ino.id, &controls, &guards).await?;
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
            self.qualify(ino.id, 0, stat)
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
