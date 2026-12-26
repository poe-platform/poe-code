use super::io::combine_cleanup;
use super::*;

pub struct ResolvedFuseParent<'a> {
    pub path: ResolvedFusePath<'a>,
    pub name: Vec<u8>,
    pub trailing_slash: bool,
}

fn split_path<'a>(
    fs: &dyn FuseFileSystem,
    path: &'a [u8],
    options: &ResolveFusePathOptions<'_>,
    special: bool,
) -> Result<(&'a [u8], &'a [u8], bool), String> {
    options.operation.check()?;
    if path.is_empty() {
        return Err("ENOENT: empty path".into());
    }
    if path.contains(&0) {
        return Err("EINVAL: path contains NUL".into());
    }
    admit_path(
        &[fs.path_limits(), options.path_limits],
        path.len(),
        path.split(|byte| *byte == b'/')
            .filter(|part| !part.is_empty())
            .count(),
    )?;
    let end = path.iter().rposition(|b| *b != b'/').map_or(0, |i| i + 1);
    if end == 0 {
        return Err("EBUSY: mutation target is the root".into());
    }
    let start = path[..end]
        .iter()
        .rposition(|b| *b == b'/')
        .map_or(0, |i| i + 1);
    let name = &path[start..end];
    if !special && (name == b"." || name == b"..") {
        return Err("EINVAL: special mutation name".into());
    }
    Ok((
        if start == 0 { b"." } else { &path[..start] },
        name,
        end < path.len(),
    ))
}

/// Acquire the parent traversal without following or looking up the final name.
pub fn resolve_fuse_parent<'a>(
    fs: &'a dyn FuseFileSystem,
    path: &[u8],
    options: &ResolveFusePathOptions<'_>,
) -> Result<ResolvedFuseParent<'a>, String> {
    let (parent, name, trailing_slash) = split_path(fs, path, options, false)?;
    let mut path = resolve_fuse_path(
        fs,
        parent,
        &ResolveFusePathOptions {
            operation: options.operation.clone(),
            follow_final: true,
            max_symlinks: options.max_symlinks,
            path_limits: options.path_limits,
            root: options.root,
        },
    )?;
    if path.entry.stat.metadata.kind != VfsEntryKind::Directory {
        return combine_cleanup(
            Err("ENOTDIR: mutation parent is not a directory".into()),
            path.forget(),
        );
    }
    Ok(ResolvedFuseParent {
        path,
        name: name.to_vec(),
        trailing_slash,
    })
}

#[derive(Default)]
pub struct FuseMkdirPathOptions<'a> {
    pub resolution: ResolveFusePathOptions<'a>,
    pub recursive: bool,
    pub mode: Option<u32>,
}

/// Recursive creation returns the spelling of the first new directory. That
/// spelling is display data; every creation acquires its parent independently.
pub async fn mkdir_fuse_path(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    options: &FuseMkdirPathOptions<'_>,
) -> Result<Option<Vec<u8>>, String> {
    let resolution = &options.resolution;
    let operand = path;
    let mut missing = Vec::new();
    if options.recursive {
        let mut current = path;
        loop {
            match walk_fuse_path(fs, current, resolution, WalkMode::OptionalPath)? {
                Resolution::Path(mut entry) => {
                    let result = (async {
                        if entry.entry.stat.metadata.kind != VfsEntryKind::Directory {
                            return Err(if current == operand { "EEXIST: mkdir target is not a directory" }
                                else { "ENOTDIR: mkdir parent is not a directory" }.into());
                        }
                        if entry.entry.stat.implicit_directory {
                            for binding in &entry.ancestors {
                                let stat = if binding.ino == entry.entry.ino {
                                    entry.entry.stat.clone()
                                } else {
                                    fs.getattr(binding.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: resolution.operation.clone(), expected: None })?
                                };
                                if stat.metadata.kind != VfsEntryKind::Directory
                                    || !stat.implicit_directory
                                {
                                    continue;
                                }
                                let materialized = fs
                                    .mkdir(
                                        binding.parent,
                                        &binding.name,
                                        Some(stat.metadata.mode & 0o7777),
                                        &FuseMkdirOptions {
                                            mutation: FuseMutationOptions {
                                                operation: resolution.operation.clone(),
                                                ..Default::default()
                                            },
                                            materialize: true,
                                            ..Default::default()
                                        },
                                    )
                                    .await?;
                                fs.forget(materialized.entry.ino, 1)?;
                            }
                        }
                        Ok(())
                    })
                    .await;
                    combine_cleanup(result, entry.forget())?;
                    break;
                }
                Resolution::Missing(error) => {
                    let (parent, name, _) = match split_path(fs, current, resolution, true) {
                        Ok(parts) => parts,
                        Err(split) if split.starts_with("EBUSY:") => return Err(error),
                        Err(split) => return Err(split),
                    };
                    if parent == current || parent == b"." && name == b"." {
                        return Err(error);
                    }
                    missing.push(current);
                    current = parent;
                }
                Resolution::Target(_) => unreachable!(),
            }
        }
    } else {
        missing.push(path);
    }
    let mut first = None;
    for path in missing.into_iter().rev() {
        let (_, name, _) = split_path(fs, path, resolution, true)?;
        if name == b"." || name == b".." {
            let mut entry = resolve_fuse_path(fs, path, resolution)?;
            let result = if !options.recursive {
                Err("EEXIST: mkdir target already exists".into())
            } else if entry.entry.stat.metadata.kind == VfsEntryKind::Directory {
                Ok(())
            } else {
                Err("ENOTDIR: mkdir path is not a directory".into())
            };
            combine_cleanup(result, entry.forget())?;
            continue;
        }
        let mut parent = resolve_fuse_parent(fs, path, resolution)?;
        let result = (async {
            resolution.operation.check()?;
            let created = fs
                .mkdir(
                    parent.path.entry.ino,
                    &parent.name,
                    options.mode,
                    &FuseMkdirOptions {
                        mutation: FuseMutationOptions {
                            operation: resolution.operation.clone(),
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                )
                .await;
            match created {
                Ok(created) => {
                    if options.recursive && first.is_none() {
                        let end = path.iter().rposition(|b| *b != b'/').unwrap() + 1;
                        first = Some(path[..end].to_vec());
                    }
                    fs.forget(created.entry.ino, 1)
                }
                Err(error) => {
                    resolution.operation.check()?;
                    if !options.recursive || !error.starts_with("EEXIST:") {
                        return Err(error);
                    }
                    match walk_fuse_path(fs, path, resolution, WalkMode::OptionalPath)? {
                        Resolution::Path(mut entry) => {
                            let result = if entry.entry.stat.metadata.kind == VfsEntryKind::Directory {
                                Ok(())
                            } else if path == operand {
                                Err(error)
                            } else {
                                Err("ENOTDIR: mkdir parent is not a directory".into())
                            };
                            combine_cleanup(result, entry.forget())
                        }
                        Resolution::Missing(_) => Err(error),
                        Resolution::Target(_) => unreachable!(),
                    }
                }
            }
        })
        .await;
        combine_cleanup(result, parent.path.forget())?;
    }
    Ok(first)
}

pub async fn rmdir_fuse_path(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    expected: Option<&FuseRevision>,
    options: &ResolveFusePathOptions<'_>,
) -> Result<(), String> {
    let mut parent = resolve_fuse_parent(fs, path, options)?;
    let result = fs
        .rmdir(
            parent.path.entry.ino,
            &parent.name,
            &FuseRemoveOptions {
                mutation: FuseMutationOptions {
                    operation: options.operation.clone(),
                    ..Default::default()
                },
                expected: expected.cloned(),
                ..Default::default()
            },
        )
        .await
        .map(|_| ());
    combine_cleanup(result, parent.path.forget())
}

pub async fn rename_fuse_path(
    fs: &dyn FuseFileSystem,
    source: &[u8],
    destination: &[u8],
    no_replace: bool,
    options: &ResolveFusePathOptions<'_>,
) -> Result<(), String> {
    rename_fuse_path_between(fs, source, destination, no_replace, options, options).await
}

/// Resolve each operand under its own retained directory authority.
pub(crate) async fn rename_fuse_path_between(
    fs: &dyn FuseFileSystem,
    source: &[u8],
    destination: &[u8],
    no_replace: bool,
    source_options: &ResolveFusePathOptions<'_>,
    destination_options: &ResolveFusePathOptions<'_>,
) -> Result<(), String> {
    // Resolve the complete source first. A protected destination must not mask
    // an absent source or traversal through a non-directory.
    let source_nofollow = ResolveFusePathOptions {
        follow_final: false,
        ..source_options.clone()
    };
    let destination_nofollow = ResolveFusePathOptions {
        follow_final: false,
        ..destination_options.clone()
    };
    let trim = |path: &[u8]| path.iter().rposition(|&b| b != b'/').map_or(path.len(), |last| last + 1);
    let source_end = trim(source);
    let destination_end = trim(destination);
    let admit = |path: &[u8], options: &ResolveFusePathOptions<'_>| admit_path(
        &[fs.path_limits(), options.path_limits],
        path.len(),
        path.split(|&b| b == b'/').filter(|part| !part.is_empty()).count(),
    );
    admit(source, source_options)?;
    let mut from = resolve_fuse_path(fs, &source[..source_end], &source_nofollow)?;
    let result = async {
        let directory = from.entry.stat.metadata.kind == VfsEntryKind::Directory;
        if source_end < source.len() {
            if !directory { return Err("ENOTDIR: rename source requires a directory".into()); }
            fs.access(from.entry.ino, 1, &FuseAccessOptions { operation: source_options.operation.clone(), ..Default::default() })?;
        }
        admit(destination, destination_options)?;
        let mut to = resolve_fuse_publication_target(fs, &destination[..destination_end], &destination_nofollow)?;
        let result = async {
            if destination_end < destination.len() {
                match &to.entry {
                    Some(entry) if entry.stat.metadata.kind == VfsEntryKind::Directory => {
                        fs.access(entry.ino, 1, &FuseAccessOptions { operation: destination_options.operation.clone(), ..Default::default() })?;
                    }
                    Some(_) => return Err("ENOTDIR: rename destination requires a directory".into()),
                    None if !directory => return Err("ENOENT: rename destination directory is missing".into()),
                    None => (),
                }
            }
            let protected = [source, destination].iter().any(|operand| {
                let name = operand.split(|&b| b == b'/').rfind(|name| !name.is_empty());
                matches!(name, None | Some(b"." | b".."))
            });
            if protected { return Err("EBUSY: resource busy or locked".into()); }
            let binding = from.ancestors.last().ok_or("EBUSY: rename source is the root")?;
            destination_options.operation.check()?;
            fs.rename(binding.parent, &binding.name, to.parent, &to.name, &FuseRenameOptions {
                mutation: FuseMutationOptions {
                    operation: source_options.operation.clone(),
                    ..Default::default()
                },
                no_replace,
            }).await
        }.await;
        combine_cleanup(result, to.forget())
    }.await;
    combine_cleanup(result, from.forget())
}

pub async fn link_fuse_path(
    fs: &dyn FuseFileSystem,
    source: &[u8],
    destination: &[u8],
    follow_source: bool,
    options: &ResolveFusePathOptions<'_>,
) -> Result<(), String> {
    link_fuse_path_between(fs, source, destination, follow_source, options, options).await
}

pub(crate) async fn link_fuse_path_between(
    fs: &dyn FuseFileSystem,
    source: &[u8],
    destination: &[u8],
    follow_source: bool,
    source_options: &ResolveFusePathOptions<'_>,
    destination_options: &ResolveFusePathOptions<'_>,
) -> Result<(), String> {
    let mut from = resolve_fuse_path(
        fs,
        source,
        &ResolveFusePathOptions {
            follow_final: follow_source,
            ..source_options.clone()
        },
    )?;
    let result = (async {
        let mut to = resolve_fuse_link_parent(fs, destination, destination_options)?;
        let result = (async {
            destination_options.operation.check()?;
            let entry = fs
                .link(
                    from.entry.ino,
                    to.path.entry.ino,
                    &to.name,
                    &FuseLinkOptions {
                        mutation: FuseMutationOptions {
                            operation: source_options.operation.clone(),
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                )
                .await?;
            fs.forget(entry.ino, 1)
        })
        .await;
        combine_cleanup(result, to.path.forget())
    })
    .await;
    combine_cleanup(result, from.forget())
}

fn resolve_fuse_link_parent<'a>(
    fs: &'a dyn FuseFileSystem, path: &[u8], options: &ResolveFusePathOptions<'_>,
) -> Result<ResolvedFuseParent<'a>, String> {
    let (_, name, _) = split_path(fs, path, options, true)?;
    if name == b"." || name == b".." {
        let mut existing = resolve_fuse_path(fs, path, options)?;
        return combine_cleanup(Err("EEXIST: link destination already exists".into()), existing.forget());
    }
    let mut parent = resolve_fuse_parent(fs, path, options)?;
    if parent.trailing_slash {
        let result = fs.lookup(parent.path.entry.ino, &parent.name, &options.operation).and_then(|entry| {
            combine_cleanup(Err("EEXIST: link destination already exists".into()), fs.forget(entry.ino, 1))
        });
        return combine_cleanup(result, parent.path.forget());
    }
    Ok(parent)
}

pub async fn symlink_fuse_path(
    fs: &dyn FuseFileSystem,
    target: &[u8],
    path: &[u8],
    options: &ResolveFusePathOptions<'_>,
) -> Result<(), String> {
    let mut parent = resolve_fuse_link_parent(fs, path, options)?;
    let result = (async {
        let entry = fs
            .symlink(
                parent.path.entry.ino,
                &parent.name,
                target,
                &FuseMutationOptions {
                    operation: options.operation.clone(),
                    ..Default::default()
                },
            )
            .await?;
        fs.forget(entry.ino, 1)
    })
    .await;
    combine_cleanup(result, parent.path.forget())
}

pub async fn setattr_fuse_path(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    changes: &FuseAttributes,
    options: &ResolveFusePathOptions<'_>,
) -> Result<FuseStat, String> {
    let mut entry = resolve_fuse_path(fs, path, options)?;
    let result = fs
        .setattr(
            entry.entry.ino,
            changes,
            None,
            &FuseSetattrOptions {
                mutation: FuseMutationOptions {
                    operation: options.operation.clone(),
                    ..Default::default()
                },
                ..Default::default()
            },
        )
        .await;
    combine_cleanup(result, entry.forget())
}

#[derive(Default)]
pub struct FuseRemovePathOptions<'a> {
    pub resolution: ResolveFusePathOptions<'a>,
    pub recursive: bool,
    pub force: bool,
    /// Recursive removal with a revision uses the provider's atomic remove_tree.
    pub expected: Option<FuseRevision>,
}

enum RemovalStep<'a> {
    Visit {
        parent: FuseInode,
        name: Vec<u8>,
        trailing: bool,
        child: bool,
    },
    Directory {
        parent: FuseInode,
        name: Vec<u8>,
        ino: FuseInode,
        references: LookupReferences<'a>,
        child: bool,
    },
}

struct RemovalInvocation(std::sync::Arc<FuseRemovalContext>);
impl Drop for RemovalInvocation {
    fn drop(&mut self) {
        self.0
            .active
            .store(false, std::sync::atomic::Ordering::Release);
    }
}

/// Ordinary POSIX removal never creates trash. Unconditional recursive removal
/// deletes bounded batches under retained directory authority; a revision-guarded
/// tree removal is delegated to the separate atomic provider operation.
pub async fn remove_fuse_path(
    fs: &dyn FuseFileSystem,
    path: &[u8],
    options: &FuseRemovePathOptions<'_>,
) -> Result<(), String> {
    options.resolution.operation.check()?;
    let invocation = RemovalInvocation(std::sync::Arc::new(FuseRemovalContext {
        active: std::sync::atomic::AtomicBool::new(true),
    }));
    let controls = &FuseOptions {
        cancel: options.resolution.operation.cancel,
        check: options.resolution.operation.check,
        removal: Some(invocation.0.clone()),
    };
    let (directory, name, trailing_slash) = match split_path(fs, path, &options.resolution, false) {
        Ok(parts) => parts,
        Err(error) if options.force && error.starts_with("ENOENT:") => return Ok(()),
        Err(error) => return Err(error),
    };
    let mut path = match walk_fuse_path(
        fs,
        directory,
        &ResolveFusePathOptions {
            operation: controls.clone(),
            follow_final: true,
            max_symlinks: options.resolution.max_symlinks,
            path_limits: options.resolution.path_limits,
            root: options.resolution.root,
        },
        if options.force {
            WalkMode::OptionalPath
        } else {
            WalkMode::Path
        },
    )? {
        Resolution::Path(path) => path,
        Resolution::Missing(_) => return Ok(()),
        Resolution::Target(_) => unreachable!(),
    };
    if path.entry.stat.metadata.kind != VfsEntryKind::Directory {
        return combine_cleanup(
            Err("ENOTDIR: removal parent is not a directory".into()),
            path.forget(),
        );
    }
    let mut parent = ResolvedFuseParent {
        path,
        name: name.to_vec(),
        trailing_slash,
    };
    let allow_missing = |result: Result<(), String>, child: bool| {
        if (child || options.force)
            && result
                .as_ref()
                .is_err_and(|error| error.starts_with("ENOENT:"))
        {
            controls.check()
        } else {
            result
        }
    };
    let result = if options.recursive && options.expected.is_some() {
        let removing = fs
            .remove_tree(
                parent.path.entry.ino,
                &parent.name,
                &FuseTreeRemoveOptions {
                    mutation: FuseMutationOptions {
                        operation: controls.clone(),
                        ..Default::default()
                    },
                    expected: options.expected.clone().unwrap(),
                },
            )
            .await;
        allow_missing(removing, false)
    } else {
        let mut stack = vec![RemovalStep::Visit {
            parent: parent.path.entry.ino,
            name: parent.name.clone(),
            trailing: parent.trailing_slash,
            child: false,
        }];
        let removing = (async {
            while let Some(step) = stack.pop() {
                controls.check()?;
                let removing = FuseRemoveOptions {
                    mutation: FuseMutationOptions {
                        operation: controls.clone(),
                        ..Default::default()
                    },
                    expected: options.expected.clone(),
                    ..Default::default()
                };
                match step {
                    RemovalStep::Visit {
                        parent,
                        name,
                        trailing,
                        child,
                    } => {
                        let entry = match fs.lookup(parent, &name, controls) {
                            Ok(entry) => entry,
                            Err(error) => {
                                controls.check()?;
                                if (child || options.force) && error.starts_with("ENOENT:") {
                                    continue;
                                }
                                return Err(error);
                            }
                        };
                        let mut references = LookupReferences {
                            fs,
                            owned: vec![entry.ino],
                            completion: None,
                        };
                        if trailing && entry.stat.metadata.kind != VfsEntryKind::Directory {
                            return combine_cleanup(
                                Err("ENOTDIR: removal trailing slash requires a directory".into()),
                                references.forget(),
                            );
                        }
                        if entry.stat.metadata.kind == VfsEntryKind::Directory {
                            if !options.recursive {
                                return combine_cleanup(
                                    Err("EISDIR: recursive removal required".into()),
                                    references.forget(),
                                );
                            }
                            if entry.stat.recursive_removal {
                                let result = fs.remove_recursive(parent, &name, &removing).await;
                                combine_cleanup(allow_missing(result, child), references.forget())?;
                                continue;
                            }
                            // Attempt the requested removal before walking children:
                            // protected mount routes must reject before child effects.
                            match fs.rmdir(parent, &name, &removing).await {
                                Err(error) if error.starts_with("ENOTEMPTY:") => (),
                                result => {
                                    combine_cleanup(
                                        allow_missing(result.map(|_| ()), child),
                                        references.forget(),
                                    )?;
                                    continue;
                                }
                            }
                            stack.push(RemovalStep::Directory {
                                parent,
                                name,
                                ino: entry.ino,
                                references,
                                child,
                            });
                        } else {
                            let result = fs.unlink(parent, &name, &removing).await.map(|_| ());
                            combine_cleanup(allow_missing(result, child), references.forget())?;
                        }
                    }
                    RemovalStep::Directory {
                        parent,
                        name,
                        ino,
                        mut references,
                        child,
                    } => {
                        let reading = (|| {
                            let dh = match fs.opendir(ino, controls) {
                                Ok(dh) => dh,
                                Err(error) => {
                                    return allow_missing(Err(error), child).map(|()| None);
                                }
                            };
                            let result = match fs.readdir(ino, dh, 0, 64, controls) {
                                Ok(page) => Ok(Some(page)),
                                Err(error) => allow_missing(Err(error), child).map(|()| None),
                            };
                            let Some(page) = combine_cleanup(result, fs.releasedir(ino, dh))?
                            else {
                                return Ok(None);
                            };
                            controls.check()?;
                            if page.entries.len() > 64
                                || page.entries.is_empty() && !page.eof
                                || page.entries.iter().any(|entry| {
                                    entry.name.is_empty()
                                        || entry.name == b"."
                                        || entry.name == b".."
                                        || entry.name.contains(&0)
                                        || entry.name.contains(&b'/')
                                })
                            {
                                return Err("EIO: invalid removal directory page".into());
                            }
                            Ok(Some(page.entries))
                        })();
                        match reading {
                            Ok(Some(entries)) if !entries.is_empty() => {
                                stack.push(RemovalStep::Directory {
                                    parent,
                                    name,
                                    ino,
                                    references,
                                    child,
                                });
                                for entry in entries.into_iter().rev() {
                                    stack.push(RemovalStep::Visit {
                                        parent: ino,
                                        name: entry.name,
                                        trailing: false,
                                        child: true,
                                    });
                                }
                            }
                            Ok(Some(_)) => {
                                combine_cleanup(
                                    allow_missing(
                                        fs.rmdir(parent, &name, &removing).await.map(|_| ()),
                                        child,
                                    ),
                                    references.forget(),
                                )?;
                            }
                            Ok(None) => references.forget()?,
                            Err(error) => return combine_cleanup(Err(error), references.forget()),
                        }
                    }
                }
            }
            Ok(())
        })
        .await;
        let mut result = removing;
        for step in stack.into_iter().rev() {
            if let RemovalStep::Directory { mut references, .. } = step {
                result = combine_cleanup(result, references.forget());
            }
        }
        result
    };
    let result = match result {
        Err(error) => match controls.check() {
            Err(cancelled) => Err(cancelled),
            Ok(()) => Err(error),
        },
        result => result,
    };
    combine_cleanup(result, parent.path.forget())
}
