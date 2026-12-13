use super::*;
use crate::vfs::fuse_runtime::{
    FuseDirectoryStream, FuseReadDirectoryOptions, ResolveFusePathOptions, iterate_fuse_directory,
    resolve_fuse_path,
};

impl OverlayFuse {
    pub(super) fn visible_link_count(
        &self,
        stat: &FuseStat,
        options: &FuseOptions<'_>,
    ) -> Result<Option<usize>, String> {
        let (Some(mut remaining), Some(identity)) = (stat.metadata.nlink, &stat.metadata.identity)
        else {
            return Ok(stat.metadata.nlink);
        };
        if remaining == 0 {
            return Ok(Some(0));
        }
        let whiteouts = self
            .shared
            .state
            .lock()
            .unwrap()
            .whiteouts
            .keys()
            .cloned()
            .collect::<Vec<_>>();
        if whiteouts.is_empty() {
            return Ok(Some(remaining));
        }
        let lower = self.shared.layers[1].as_ref();
        let cancel = CancellationToken::linked(
            [Some(&self.shared.abort), options.cancel]
                .into_iter()
                .flatten(),
        );
        let resolution = ResolveFusePathOptions {
            operation: FuseOptions {
                cancel: Some(&cancel),
                ..options.clone()
            },
            follow_final: false,
            ..Default::default()
        };
        // Re-read current bindings: the borrowed lower may rename or replace a
        // hidden alias. Directory markers subsume their descendants, including
        // hardlinks added after removal. Never follow a hidden symlink.
        for components in whiteouts {
            let mut path = vec![b'/'];
            path.extend(components.join(&b'/'));
            let mut directories: Vec<(Vec<u8>, FuseDirectoryStream<'_>)> = Vec::new();
            loop {
                resolution.operation.check()?;
                match resolve_fuse_path(lower, &path, &resolution) {
                    Ok(mut entry) => {
                        let mut directory =
                            entry.entry.stat.metadata.kind == VfsEntryKind::Directory;
                        if entry.entry.stat.metadata.identity.as_ref() == Some(identity) {
                            remaining -= 1;
                        }
                        if directory && let Some(expected) = &entry.entry.stat.revision {
                            let count = lower
                                .observe(FuseAtomicCondition::Revision {
                                    ino: entry.entry.ino,
                                    expected,
                                })
                                .and_then(|observation| {
                                    observation.count_file_links(
                                        identity,
                                        remaining,
                                        &resolution.operation,
                                    )
                                });
                            match count {
                                Ok(count) => {
                                    remaining -= count;
                                    directory = false;
                                }
                                Err(error) if error.starts_with("ENOTSUP:") => {}
                                Err(error) => return Err(error),
                            }
                        }
                        entry.forget()?;
                        if remaining == 0 {
                            for (_, mut stream) in directories {
                                stream.close()?;
                            }
                            return Ok(Some(0));
                        }
                        if directory {
                            let stream = iterate_fuse_directory(
                                lower,
                                &path,
                                &FuseReadDirectoryOptions {
                                    resolution: resolution.clone(),
                                    ..Default::default()
                                },
                            )?;
                            directories.push((path.clone(), stream));
                        }
                    }
                    Err(error) if error.starts_with("ENOENT:") || error.starts_with("ENOTDIR:") => {
                    }
                    Err(error) => return Err(error),
                }
                while let Some((parent, stream)) = directories.last_mut() {
                    if let Some(child) = stream.next() {
                        path = parent.clone();
                        path.push(b'/');
                        path.extend(child?.name);
                        break;
                    }
                    directories.pop();
                }
                if directories.is_empty() {
                    break;
                }
            }
        }
        Ok(Some(remaining))
    }
}
