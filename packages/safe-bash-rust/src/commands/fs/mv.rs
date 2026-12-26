use super::*;

use crate::vfs::fuse::{
    FuseAncestorBinding, FuseInode, FuseMkdirOptions,
};

struct MoveNode {
    parent: Option<usize>,
    name: Vec<u8>,
    source: FuseEntry,
    group: Option<usize>,
    link: Option<Vec<u8>>,
    destination: Option<FuseEntry>,
}

pub(super) fn symlink_aliases_target(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    source: &FuseEntry,
    target: &FusePublicationTarget<'_>,
) -> Result<bool, String> {
    if source.stat.metadata.kind != VfsEntryKind::Symlink
        || !target.entry.as_ref().is_some_and(|entry| entry.stat.metadata.kind != VfsEntryKind::Symlink)
    {
        return Ok(false);
    }
    // Compare directory entries, since a distinct hard-link name can safely
    // be replaced while the symlink's referent remains available.
    match with_publication_target(fs, budget, path, true, |referent, controls| {
        same_binding(fs, referent, target, controls)
    }) {
        Err(error) if error.starts_with("ENOENT:")
            || error.starts_with("ENOTDIR:") || error.starts_with("ELOOP:") => Ok(false),
        result => result,
    }
}

fn move_item_path(root: &str, tree: &[MoveNode], mut index: usize) -> String {
    if index == 0 {
        return root.to_owned();
    }
    let mut names = Vec::new();
    while let Some(parent) = tree[index].parent {
        names.push(bytes_to_stream_string(&tree[index].name));
        index = parent;
    }
    let mut path = root.trim_end_matches('/').trim_end_matches("/.").to_owned();
    for name in names.into_iter().rev() {
        path = child_disp_path(&path, &name);
    }
    path
}

// The source and destination walks keep all directories and entries alive until
// the last conditional removal. A name is always interpreted at its held parent.
fn move_binding(
    tree: &[MoveNode],
    index: usize,
    root: &FusePublicationTarget<'_>,
    destination: bool,
) -> (FuseInode, Vec<u8>, Vec<FuseAncestorBinding>) {
    let mut ancestors = Vec::new();
    let mut child = index;
    while let Some(parent) = tree[child].parent {
        let directory = &tree[parent];
        let entry = if destination {
            directory.destination.as_ref().unwrap()
        } else {
            &directory.source
        };
        let (ino, name) = if let Some(grandparent) = directory.parent {
            let gp = &tree[grandparent];
            (
                if destination {
                    gp.destination.as_ref().unwrap().ino
                } else {
                    gp.source.ino
                },
                directory.name.clone(),
            )
        } else {
            (root.parent, root.name.clone())
        };
        ancestors.push(FuseAncestorBinding {
            parent: ino,
            name,
            ino: entry.ino,
        });
        child = parent;
    }
    ancestors.reverse();
    let mut chain = parent_bindings(root).to_vec();
    chain.extend(ancestors);
    match tree[index].parent {
        Some(parent) => (
            if destination {
                tree[parent].destination.as_ref().unwrap().ino
            } else {
                tree[parent].source.ino
            },
            tree[index].name.clone(),
            chain,
        ),
        None => (root.parent, root.name.clone(), chain),
    }
}

fn move_across_devices(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    src: &str,
    dst: &str,
    from: &FusePublicationTarget<'_>,
    to: &FusePublicationTarget<'_>,
    existing: Option<&FuseEntry>,
) -> Result<(), String> {
    let controls = FuseOptions {
        cancel: Some(&budget.cancel_token),
        ..Default::default()
    };
    let source = from.entry.as_ref().ok_or("ENOENT: move source is absent")?;
    if existing.is_some() && symlink_aliases_target(fs, budget, src, source, to)? {
        return Err(format!("{} and {} are the same file", shell_quoted_operand(src), shell_quoted_operand(dst)));
    }
    let owner = fs.getattr(to.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
    if !owner.atomic_publication
        || !fs
            .getattr(from.parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?
            .conditional_removal
    {
        return Err(format!(
            "ENOTSUP: cross-device move requires conditional publication and removal '{src}' -> '{dst}'"
        ));
    }
    let directory = source.stat.metadata.kind == VfsEntryKind::Directory;
    if let Some(existing) = existing {
        match fs.same_inode(source.ino, existing.ino, &controls)? {
            Some(false) => (),
            Some(true) => {
                return Err(format!(
                    "EINVAL: source and destination are the same '{dst}'"
                ));
            }
            None => {
                return Err(format!(
                    "ENOTSUP: cross-device destination identity unavailable '{dst}'"
                ));
            }
        }
        if directory != (existing.stat.metadata.kind == VfsEntryKind::Directory) {
            return Err(format!(
                "{} '{dst}'",
                if directory {
                    "ENOTDIR: not a directory"
                } else {
                    "EISDIR: illegal operation on a directory"
                }
            ));
        }
        expected_revision(Some(existing))?;
    }
    if directory {
        for ancestor in
            std::iter::once(to.parent).chain(to.ancestors.iter().map(|binding| binding.parent))
        {
            match fs.same_inode(source.ino, ancestor, &controls)? {
                Some(false) => (),
                Some(true) => {
                    return Err(format!(
                        "EINVAL: cannot move a directory into itself '{dst}'"
                    ));
                }
                None => {
                    return Err(format!(
                        "ENOTSUP: destination ancestry lacks native identity '{dst}'"
                    ));
                }
            }
        }
        if let Some(existing) = existing
            && !retained_directory_entries(fs, budget, existing)?.is_empty()
        {
            return Err(format!("ENOTEMPTY: directory not empty '{dst}'"));
        }
    }

    let mut refs = Vec::new();
    let result = (|| {
        let mut tree: Vec<MoveNode> = Vec::new();
        let mut pending: Vec<(Option<usize>, Vec<u8>, usize)> = vec![(None, Vec::new(), 0)];
        let mut retained_bytes = std::mem::size_of::<MoveNode>();
        while let Some((parent, name, depth)) = pending.pop() {
            let entry = if let Some(p) = parent {
                budget.tick_fs_op()?;
                let entry = fs.lookup(tree[p].source.ino, &name, &controls)?;
                refs.push(entry.ino);
                entry
            } else {
                source.clone()
            };
            expected_revision(Some(&entry))?;
            let mut link = None;
            match entry.stat.metadata.kind {
                VfsEntryKind::Directory => {
                    if !entry.stat.conditional_removal {
                        return Err(format!(
                            "ENOTSUP: conditional child removal unavailable '{src}'"
                        ));
                    }
                    let mut children = retained_directory_entries(fs, budget, &entry)?;
                    children.sort_by(|a, b| a.name.cmp(&b.name));
                    for child in children.into_iter().rev() {
                        if depth >= budget.limits.max_pathname_components {
                            return Err(format!("ENAMETOOLONG: move source is too deep '{src}'"));
                        }
                        retained_bytes = retained_bytes
                            .saturating_add(std::mem::size_of::<MoveNode>())
                            .saturating_add(child.name.len());
                        if retained_bytes > budget.limits.max_memory_bytes {
                            return Err("EFBIG: move tree exceeds memory limit".into());
                        }
                        pending.push((Some(tree.len()), child.name, depth + 1));
                    }
                }
                VfsEntryKind::File
                    if entry.stat.metadata.size > budget.limits.max_input_bytes as u64 =>
                {
                    return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                        "maxInputBytes",
                        budget.limits.max_input_bytes,
                    )));
                }
                VfsEntryKind::File => {
                    budget.tick_fs_op()?;
                    fs.access(
                        entry.ino,
                        4,
                        &crate::vfs::fuse::FuseAccessOptions {
                            operation: controls.clone(),
                            ..Default::default()
                        },
                    )
                    .map_err(|error| {
                        if error.starts_with("EACCES:") {
                            let path = parent.map_or_else(
                                || src.to_owned(),
                                |p| {
                                    child_disp_path(
                                        &move_item_path(src, &tree, p),
                                        &bytes_to_stream_string(&name),
                                    )
                                },
                            );
                            format!("EACCES: permission denied, openReadFile '{path}'")
                        } else {
                            error
                        }
                    })?;
                }
                VfsEntryKind::Symlink => {
                    budget.tick_fs_op()?;
                    let bytes = fs.readlink(entry.ino, &controls)?;
                    retained_bytes = retained_bytes.saturating_add(bytes.len());
                    if retained_bytes > budget.limits.max_memory_bytes {
                        return Err("EFBIG: move tree exceeds memory limit".into());
                    }
                    link = Some(bytes);
                }
                _ => {
                    return Err(format!(
                        "ENOTSUP: unsupported cross-device move source '{src}'"
                    ));
                }
            }
            tree.push(MoveNode {
                parent,
                name,
                source: entry,
                group: None,
                link,
                destination: None,
            });
        }

        // One receipt chain per inode. Different providers can issue different
        // live handles for the same object, including through mount aliases.
        let mut groups: Vec<(usize, crate::vfs::fuse::FuseStat)> = Vec::new();
        let mut known = std::collections::HashMap::new();
        let mut unknown: Vec<(FuseInode, usize)> = Vec::new();
        for node in &mut tree {
            if node.source.stat.metadata.kind == VfsEntryKind::Directory
                || !node
                    .source
                    .stat
                    .metadata
                    .nlink
                    .is_some_and(|count| count > 1)
            {
                continue;
            }
            let identity = fs.storage_identity(node.source.ino, &controls)?;
            let mut found = identity.as_ref().and_then(|key| known.get(key)).copied();
            if identity.is_none() {
                for &(ino, id) in &unknown {
                    budget.tick_fs_op()?;
                    if fs.same_inode(node.source.ino, ino, &controls)? == Some(true) {
                        found = Some(id);
                        break;
                    }
                }
            }
            let group = match found {
                Some(id) => {
                    budget.tick_fs_op()?;
                    fs.getattr(
                        node.source.ino,
                        None,
                        &crate::vfs::fuse::FuseGetattrOptions {
                            operation: controls.clone(),
                            expected: groups[id].1.revision.clone(),
                        },
                    )?;
                    groups[id].0 += 1;
                    id
                }
                None => {
                    let id = groups.len();
                    groups.push((1, node.source.stat.clone()));
                    if let Some(key) = identity {
                        known.insert(key, id);
                    } else {
                        unknown.push((node.source.ino, id));
                    }
                    id
                }
            };
            node.group = Some(group);
        }

        for index in 0..tree.len() {
            let node = &tree[index];
            let (sp, sn, sa) = move_binding(&tree, index, from, false);
            let (dp, dn, mut da) = move_binding(&tree, index, to, true);
            let sb = FuseEntryBinding {
                parent: sp,
                name: sn,
                expected: expected_revision(Some(&node.source))?,
            };
            let mut entries = Vec::new();
            let mut boundaries = Vec::new();
            let observations = match source_observations(fs, &sb, &sa, &mut boundaries) {
                Ok(guards) => {
                    da.append(&mut boundaries);
                    guards
                }
                Err(error) if error.starts_with("ENOTSUP:") => {
                    entries.push(sb);
                    da.extend_from_slice(&sa);
                    Vec::new()
                }
                Err(error) => return Err(error),
            };
            let mutation = FuseMutationOptions {
                operation: controls.clone(),
                entries: &entries,
                ancestors: &da,
                observations: &observations,
            };
            let previous = if index == 0 { existing } else { None };
            let parent_attr = fs.getattr(dp, None, &crate::vfs::fuse::FuseGetattrOptions { operation: controls.clone(), expected: None })?;
            budget.tick_fs_op()?;
            let published = if node.source.stat.metadata.kind == VfsEntryKind::Directory {
                if let Some(previous) = previous {
                    let binding = FuseEntryBinding {
                        parent: dp,
                        name: dn,
                        expected: expected_revision(Some(previous))?,
                    };
                    let mut checked = entries.clone();
                    checked.push(binding);
                    fs.check_entries(&FuseMutationOptions {
                        entries: &checked,
                        ..mutation
                    })?;
                    tree[index].destination = Some(previous.clone());
                    continue;
                }
                run_fuse_future(fs.mkdir(
                    dp,
                    &dn,
                    parent_attr.permissions.then_some(0o700),
                    &FuseMkdirOptions {
                        expected: FuseExpected::Absent,
                        mutation,
                        ..Default::default()
                    },
                ))?
                .entry
            } else {
                if !parent_attr.atomic_publication {
                    return Err(format!(
                        "ENOTSUP: conditional publication unavailable '{dst}'"
                    ));
                }
                let publication = FusePublicationOptions {
                    mutation,
                    expected: expected_revision(previous)?,
                    max_bytes: Some(budget.limits.max_input_bytes as u64),
                    mode: parent_attr
                        .permissions
                        .then_some(node.source.stat.metadata.mode & 0o7777),
                    atime_ns: node.source.stat.atime_ns,
                    mtime_ns: node.source.stat.mtime_ns,
                    ..Default::default()
                };
                if let Some(link) = &node.link {
                    run_fuse_future(fs.publish_symlink(dp, &dn, link, &publication))?
                } else {
                    let bytes = super::cp::open_copy_source(fs, &node.source, budget)?;
                    run_fuse_future(fs.publish(dp, &dn, bytes, &publication))
                        .map_err(|error| {
                            if error.starts_with("EFBIG:") {
                                format!(
                                    "EFBIG: file too large, writeStream '{}'",
                                    move_item_path(dst, &tree, index)
                                )
                            } else {
                                error
                            }
                        })?
                        .entry
                }
            };
            refs.push(published.ino);
            tree[index].destination = Some(published);
        }

        for index in (0..tree.len()).rev() {
            let node = &tree[index];
            if node.source.stat.metadata.kind != VfsEntryKind::Directory {
                continue;
            }
            let published = node.destination.as_ref().unwrap();
            let (parent, name, mut ancestors) = move_binding(&tree, index, to, true);
            ancestors.push(FuseAncestorBinding {
                parent,
                name,
                ino: published.ino,
            });
            budget.tick_fs_op()?;
            let attr = run_fuse_future(
                fs.setattr(
                    published.ino,
                    &FuseAttributes {
                        mode: published
                            .stat
                            .permissions
                            .then_some(node.source.stat.metadata.mode & 0o7777),
                        atime_ns: node.source.stat.atime_ns,
                        mtime_ns: node.source.stat.mtime_ns,
                        ..Default::default()
                    },
                    None,
                    &FuseSetattrOptions {
                        mutation: FuseMutationOptions {
                            operation: controls.clone(),
                            ancestors: &ancestors,
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                ),
            )?;
            tree[index].destination.as_mut().unwrap().stat = attr;
        }
        // Check the full source snapshot before any source binding is destroyed.
        for (index, node) in tree.iter().enumerate() {
            let (parent, name, ancestors) = move_binding(&tree, index, from, false);
            let binding = FuseEntryBinding {
                parent,
                name,
                expected: expected_revision(Some(&node.source))?,
            };
            budget.tick_fs_op()?;
            fs.check_entries(&FuseMutationOptions {
                operation: controls.clone(),
                entries: std::slice::from_ref(&binding),
                ancestors: &ancestors,
                ..Default::default()
            })?;
        }

        for index in (0..tree.len()).rev() {
            let node = &tree[index];
            let (sp, sn, mut sa) = move_binding(&tree, index, from, false);
            let (dp, dn, da) = move_binding(&tree, index, to, true);
            let dest = FuseEntryBinding {
                parent: dp,
                name: dn,
                expected: expected_revision(node.destination.as_ref())?,
            };
            let mut entries = Vec::new();
            let mut boundaries = Vec::new();
            let observations = match source_observations(fs, &dest, &da, &mut boundaries) {
                Ok(guards) => {
                    sa.append(&mut boundaries);
                    guards
                }
                Err(error) if error.starts_with("ENOTSUP:") => {
                    entries.push(dest);
                    sa.extend_from_slice(&da);
                    Vec::new()
                }
                Err(error) => return Err(error),
            };
            let parent_index = node.parent;
            if let Some(p) = parent_index {
                let (parent, name, _) = move_binding(&tree, p, from, false);
                entries.push(FuseEntryBinding {
                    parent,
                    name,
                    expected: expected_revision(Some(&tree[p].source))?,
                });
            }
            let expected = node
                .group
                .map(|id| &groups[id].1)
                .unwrap_or(&node.source.stat);
            let another_link = node.group.is_some_and(|id| groups[id].0 > 1);
            let removal = FuseRemoveOptions {
                expected: Some(
                    expected
                        .revision
                        .clone()
                        .ok_or("ENOTSUP: move removal revision unavailable")?,
                ),
                return_receipt: parent_index.is_some() || another_link,
                mutation: FuseMutationOptions {
                    operation: controls.clone(),
                    entries: &entries,
                    ancestors: &sa,
                    observations: &observations,
                },
            };
            budget.tick_fs_op()?;
            let receipt = if node.source.stat.metadata.kind == VfsEntryKind::Directory {
                run_fuse_future(fs.rmdir(sp, &sn, &removal))
            } else {
                run_fuse_future(fs.unlink(sp, &sn, &removal))
            }
            .map_err(|error| {
                if error.starts_with("EACCES:") {
                    format!(
                        "EACCES: permission denied, removeEntryConditional '{}'",
                        move_item_path(src, &tree, index)
                    )
                } else {
                    error
                }
            })?;
            if removal.return_receipt {
                let receipt = receipt
                    .ok_or("EIO: move source removal did not return the requested receipt")?;
                if another_link {
                    if receipt.entry.revision.is_none()
                        || receipt.entry.metadata.nlink
                            != expected.metadata.nlink.and_then(|n| n.checked_sub(1))
                        || receipt.entry.metadata.size != expected.metadata.size
                        || receipt.entry.mtime_ns != expected.mtime_ns
                        || receipt.entry.metadata.mode != expected.metadata.mode
                    {
                        return Err("EIO: invalid hardlink removal receipt".into());
                    }
                    budget.tick_fs_op()?;
                    fs.getattr(
                        node.source.ino,
                        None,
                        &crate::vfs::fuse::FuseGetattrOptions {
                            operation: controls.clone(),
                            expected: receipt.entry.revision.clone(),
                        },
                    )?;
                }
                if let Some(id) = node.group {
                    groups[id].0 -= 1;
                    groups[id].1 = receipt.entry;
                }
                if let Some(p) = parent_index {
                    tree[p].source.stat = receipt.parent;
                }
            }
        }
        Ok(())
    })();
    refs.into_iter().rev().fold(result, |result, ino| {
        combine_cleanup(result, fs.forget(ino, 1))
    })
}

fn admit_rename(
    fs: &dyn FuseFileSystem,
    path: &str,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    let options = budget.fuse_path_options(path)?;
    let mut parent = resolve_fuse_parent(fs, &stream_string_to_bytes(path), &options)?;
    let result = fs.access(
        parent.path.entry.ino,
        3,
        &crate::vfs::fuse::FuseAccessOptions {
            operation: options.operation,
            ..Default::default()
        },
    );
    combine_cleanup(result, parent.path.forget())
}

pub(super) fn cmd_mv(
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut operands: Vec<String> = Vec::new();
    let mut end_opts = false;
    let mut overwrite: Option<char> = None;
    let mut update_only = false;
    let mut verbose = false;
    let mut no_target_dir = false;
    let mut target_dir: Option<String> = None;
    let mut t_count = 0usize;
    let mut backup_flag = false;
    let mut suffix_flag = false;
    let mut backup_control: Option<String> = None;
    let mut backup_suffix = env
        .get("SIMPLE_BACKUP_SUFFIX")
        .filter(|s| !s.is_empty())
        .cloned()
        .unwrap_or_else(|| "~".to_string());
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if !end_opts && a == "--" {
            end_opts = true;
            i += 1;
            continue;
        }
        if !end_opts && (a == "-S" || a == "--suffix") && i + 1 < args.len() {
            backup_suffix = args[i + 1].clone();
            suffix_flag = true;
            i += 2;
            continue;
        }
        if !end_opts && (a == "-t" || a == "--target-directory") && i + 1 < args.len() {
            target_dir = Some(args[i + 1].clone());
            t_count += 1;
            i += 2;
            continue;
        }
        if !end_opts && a.starts_with('-') && a != "-" {
            if a == "--force" {
                overwrite = Some('f');
            } else if a == "--interactive" {
                overwrite = Some('i');
            } else if a == "--no-clobber" {
                overwrite = Some('n');
            } else if a == "--update" {
                update_only = true;
            } else if a == "--verbose" {
                verbose = true;
            } else if a == "--no-target-directory" {
                no_target_dir = true;
            } else if let Some(td) = a.strip_prefix("--target-directory=") {
                target_dir = Some(td.to_string());
                t_count += 1;
            } else if let Some(ctrl) = a.strip_prefix("--backup=") {
                backup_control = Some(ctrl.to_string());
            } else if a == "--backup" {
                backup_flag = true;
            } else if let Some(s) = a.strip_prefix("--suffix=") {
                backup_suffix = s.to_string();
                suffix_flag = true;
            } else if !a.starts_with("--") {
                let chars: Vec<char> = a[1..].chars().collect();
                let mut j = 0usize;
                while j < chars.len() {
                    match chars[j] {
                        'f' | 'i' | 'n' => overwrite = Some(chars[j]),
                        'u' => update_only = true,
                        'v' => verbose = true,
                        'T' => no_target_dir = true,
                        'b' => backup_flag = true,
                        't' => {
                            t_count += 1;
                            let rest: String = chars[j + 1..].iter().collect();
                            if !rest.is_empty() {
                                target_dir = Some(rest);
                            } else if i + 1 < args.len() {
                                i += 1;
                                target_dir = Some(args[i].clone());
                            } else {
                                return err_out("mv: option requires an argument -- 't'\n", 2);
                            }
                            break;
                        }
                        'S' => {
                            suffix_flag = true;
                            let rest: String = chars[j + 1..].iter().collect();
                            if !rest.is_empty() {
                                backup_suffix = rest;
                            } else if i + 1 < args.len() {
                                i += 1;
                                backup_suffix = args[i].clone();
                            } else {
                                return err_out("mv: option requires an argument -- 'S'\n", 2);
                            }
                            break;
                        }
                        ch => return err_out(&format!("mv: invalid option -- '{ch}'\n"), 2),
                    }
                    j += 1;
                }
            } else {
                return err_out(&format!("mv: unrecognized option '{a}'\n"), 2);
            }
            i += 1;
            continue;
        }
        operands.push(a.clone());
        i += 1;
    }
    let no_clobber = overwrite == Some('n');
    let interactive = overwrite == Some('i');
    if t_count > 1 {
        return err_out("mv: multiple target directories specified\n", 1);
    }
    let control = backup_control.as_deref().or_else(|| {
        (backup_flag || suffix_flag).then(|| {
            env.get("VERSION_CONTROL")
                .map(String::as_str)
                .unwrap_or("existing")
        })
    });
    let backup_mode = match parse_backup_control(control) {
        Ok(mode) => mode,
        Err(e) => return err_out(&format!("mv: {e}\n"), 2),
    };
    if backup_mode != BackupMode::None && no_clobber {
        return err_out(
            "mv: options --backup and --no-clobber are mutually exclusive\n",
            2,
        );
    }
    if target_dir.is_some() && no_target_dir {
        return err_out(
            "mv: cannot combine --target-directory and --no-target-directory\n",
            2,
        );
    }
    if no_target_dir && operands.len() > 2 {
        return err_out(&format!("mv: extra operand '{}'\n", operands[2]), 2);
    }
    let eff_operands: Vec<String> = if let Some(ref td) = target_dir {
        let mut v = operands;
        v.push(td.clone());
        v
    } else {
        operands
    };
    if eff_operands.len() < 2 {
        return err_out("mv: missing operand\n", 2);
    }
    let dst_raw = eff_operands.last().unwrap();
    let dst_base = match command_operand(cwd, dst_raw) {
        Ok(p) => p,
        Err(e) => return err_out(&format!("mv: {e}\n"), 1),
    };
    let inspect_dest = |follow| {
        let op = if follow { "stat" } else { "lstat" };
        operand_stat(fs, budget, &dst_base, follow)
            .map(|stat| stat.metadata)
            .map_err(|e| {
                if e.starts_with("EACCES:") && e.contains(", ") {
                    e
                } else {
                    copy_error(&e, op, &dst_base)
                }
            })
    };
    let dst_is_dir = if no_target_dir {
        false
    } else {
        match inspect_dest(true) {
            Ok(st) => st.kind == VfsEntryKind::Directory,
            Err(e) if target_dir.is_none() && e.starts_with("ENOENT:") => false,
            Err(e)
                if target_dir.is_none()
                    && (e.starts_with("ENOTDIR:") || e.starts_with("ELOOP:")) =>
            {
                // maybeStat accepts a dangling final symlink. If its probe fails,
                // destinations independently checks whether the operand itself is a link.
                if inspect_dest(false).is_ok_and(|st| st.kind == VfsEntryKind::Symlink) {
                    false
                } else {
                    match inspect_dest(false) {
                        Ok(st) if st.kind == VfsEntryKind::Symlink => false,
                        Ok(_) => return err_out(&format!("mv: {e}\n"), 1),
                        Err(last) => return err_out(&format!("mv: {last}\n"), 1),
                    }
                }
            }
            Err(e) => return err_out(&format!("mv: {e}\n"), 1),
        }
    };
    if (target_dir.is_some() || eff_operands.len() > 2) && !dst_is_dir {
        return err_out(&format!("mv: ENOTDIR: not a directory '{dst_base}'\n"), 1);
    }
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    let mut declined = false;
    let mut answers = PromptAnswers::new(stdin);

    let paths = |src_raw: &str| {
        let src = command_operand(cwd, src_raw)?;
        let name = basename_posix_path(&src);
        let target = if dst_is_dir {
            child_disp_path(&dst_base, &name)
        } else {
            dst_base.clone()
        };
        let display = if dst_is_dir {
            child_disp_path(dst_raw, &name)
        } else {
            dst_raw.clone()
        };
        Ok::<_, &str>((src, display, target))
    };
    let sources = &eff_operands[..eff_operands.len() - 1];
    for operand in sources {
        let Ok((src, _, target)) = paths(operand) else {
            continue;
        };
        let result = admit_rename(fs, &src, budget).and_then(|_| admit_rename(fs, &target, budget));
        if let Err(error) = result
            && (error.starts_with("EROFS:")
                || error.starts_with("ENOTSUP:")
                || error.contains("Execution aborted:")
                || error.starts_with("ECANCELED:"))
        {
            return err_out(&format!("mv: {error}\n"), 1);
        }
    }
    let mut destinations: Vec<(Option<crate::vfs::fuse::FuseStorageIdentity>, Vec<u8>)> =
        Vec::new();
    for operand in sources {
        let action = (|| {
            let (src, display, target) = paths(operand)?;
            // Resolve the entry itself; a trailing slash must not follow a symlink.
            let source_path = src.trim_end_matches('/');
            let source_path = if source_path.is_empty() { "/" } else { source_path };
            with_publication_target(fs, budget, source_path, false, |from, controls| {
                let source = from
                    .entry
                    .as_ref()
                    .ok_or_else(|| format!("ENOENT: no such file or directory, rename '{src}' -> '{target}'"))?;
                if src.ends_with('/') {
                    if source.stat.metadata.kind != VfsEntryKind::Directory {
                        return Err("ENOTDIR: rename source requires a directory".into());
                    }
                    fs.access(source.ino, 1, &crate::vfs::fuse::FuseAccessOptions {
                        operation: controls.clone(),
                        ..Default::default()
                    })?;
                }
                let mut options = budget.fuse_path_options(&target)?;
                options.follow_final = false;
                let mut held = match resolve_fuse_publication_target(
                    fs,
                    &stream_string_to_bytes(&target),
                    &options,
                ) {
                    Err(original)
                        if original.starts_with("ENOENT:")
                            && target.ends_with('/')
                            && source.stat.metadata.kind == VfsEntryKind::Directory =>
                    {
                        let mut candidate = resolve_fuse_publication_target(
                            fs,
                            &stream_string_to_bytes(target.trim_end_matches('/')),
                            &options,
                        )?;
                        if candidate.entry.is_some() {
                            return combine_cleanup(Err(original), candidate.forget());
                        }
                        candidate
                    }
                    other => other?,
                };
                let to = &held;
                let renamed = (|| {
                    for operand in [&src, &target] {
                        if matches!(operand.trim_end_matches('/').rsplit('/').next(), Some("." | "..")) {
                            return Err(format!("EBUSY: resource busy or locked, rename '{src}' -> '{target}'"));
                        }
                    }
                    let parent_identity = if sources.len() > 1 {
                        fs.storage_identity(to.parent, controls)?
                    } else {
                        None
                    };
                    let previous = to.entry.as_ref();
                    if no_clobber && previous.is_some() {
                        return Ok(());
                    }
                    if let Some(existing) = previous {
                        let same = fs.same_inode(source.ino, existing.ino, controls)?;
                        let same_name = same_binding(fs, from, to, controls)?;
                        if same_name
                            || backup_mode == BackupMode::None
                                && symlink_aliases_target(fs, budget, source_path, source, to)?
                            || same == Some(true)
                                && (backup_mode == BackupMode::None
                                    || source.stat.metadata.kind == VfsEntryKind::Directory)
                        {
                            return Err(format!(
                                "{} and {} are the same file",
                                shell_quoted_operand(operand),
                                shell_quoted_operand(&display)
                            ));
                        }
                        if backup_mode != BackupMode::None && same.is_none() {
                            return Err(format!(
                                "ENOTSUP: backup rename lacks authoritative distinctness '{src}' -> '{target}'"
                            ));
                        }
                        if update_only
                            && source.stat.metadata.kind != VfsEntryKind::Directory
                            && existing.stat.metadata.kind != VfsEntryKind::Directory
                            && source
                                .stat
                                .mtime_ns
                                .zip(existing.stat.mtime_ns)
                                .is_some_and(|(a, b)| a <= b)
                        {
                            return Ok(());
                        }
                        if interactive {
                            stderr.push_str(&format!(
                                "mv: overwrite {}? ",
                                shell_quoted_operand(&display)
                            ));
                            if !answers.yes(false)? {
                                declined = true;
                                return Ok(());
                            }
                        }
                        if backup_mode != BackupMode::Numbered
                            && destinations.iter().any(|(parent, name)| {
                                name == &to.name
                                    && (parent.is_none()
                                        || parent_identity.is_none()
                                        || *parent == parent_identity)
                            })
                            && source.stat.metadata.kind != VfsEntryKind::Directory
                            && existing.stat.metadata.kind != VfsEntryKind::Directory
                        {
                            return Err(format!(
                                "will not overwrite just-created {} with {}",
                                shell_quoted_operand(&display),
                                shell_quoted_operand(operand)
                            ));
                        }
                    }
                    let backup = if previous.is_some() && backup_mode != BackupMode::None {
                        if backup_mode != BackupMode::Numbered {
                            let (simple, _) = backup_path(&target, BackupMode::Simple, &backup_suffix, fs, budget)?;
                            if from.name == stream_string_to_bytes(&basename_posix_path(&simple))
                                && fs.same_inode(from.parent, to.parent, controls)? != Some(false)
                            {
                                return Err(format!(
                                    "backing up {} might destroy source;  {} not moved",
                                    shell_quoted_operand(&display),
                                    shell_quoted_operand(operand)
                                ));
                            }
                        }
                        Some(backup_path(
                            &target,
                            backup_mode,
                            &backup_suffix,
                            fs,
                            budget,
                        )?)
                    } else {
                        None
                    };
                    let install = |vacant: bool, source_revision: Option<&FuseRevision>| -> Result<bool, String> {
                        let dest = if vacant { None } else { previous };
                        let rename = if interactive || (update_only && !no_clobber) || source_revision.is_some() {
                            rename_observed(
                                fs,
                                controls,
                                from,
                                match source_revision {
                                    Some(revision) => revision.clone(),
                                    None => expected_revision(Some(source))?.unwrap(),
                                },
                                to,
                                expected_revision(dest)?,
                                false,
                            )
                        } else {
                            run_fuse_future(fs.rename(
                                from.parent,
                                &from.name,
                                to.parent,
                                &to.name,
                                &FuseRenameOptions {
                                    mutation: FuseMutationOptions {
                                        operation: controls.clone(),
                                        ..Default::default()
                                    },
                                    no_replace: no_clobber,
                                },
                            ))
                        };
                        match rename {
                            Err(error) if error.starts_with("EXDEV:") => {
                                move_across_devices(fs, budget, &src, &target, from, to, dest)
                                    .map(|()| true)
                            }
                            Err(error) if no_clobber && error.starts_with("EEXIST:") => Ok(false),
                            other => other.map(|()| true),
                        }
                    };
                    let moved = if let Some((path, numbered)) = &backup {
                        with_publication_target(fs, budget, path, false, |slot, _| {
                            if *numbered && slot.entry.is_some() {
                                return Err(format!(
                                    "EEXIST: numbered backup already exists '{path}'"
                                ));
                            }
                            if (source.stat.metadata.kind == VfsEntryKind::Directory)
                                != (previous.unwrap().stat.metadata.kind == VfsEntryKind::Directory)
                            {
                                return Err(format!(
                                    "{} '{target}'",
                                    if source.stat.metadata.kind == VfsEntryKind::Directory {
                                        "ENOTDIR: not a directory"
                                    } else {
                                        "EISDIR: illegal operation on a directory"
                                    }
                                ));
                            }
                            if same_binding(fs, from, slot, controls)?
                                || same_binding(fs, to, slot, controls)?
                                || slot
                                    .entry
                                    .as_ref()
                                    .map(|e| fs.same_inode(source.ino, e.ino, controls))
                                    .transpose()?
                                    .is_some_and(|same| same.is_none())
                            {
                                return Err(format!(
                                    "backing up {} might destroy source;  {} not moved",
                                    shell_quoted_operand(&display),
                                    shell_quoted_operand(operand)
                                ));
                            }
                            with_rename_backup(fs, controls, to, from, slot, |vacant, revision| {
                                install(vacant, Some(revision))
                            })
                        })?
                    } else {
                        install(false, None)?
                    };
                    if !moved {
                        return Ok(());
                    }
                    if sources.len() > 1 {
                        destinations.push((parent_identity, to.name.clone()));
                    }
                    if verbose {
                        let suffix = backup
                            .as_ref()
                            .map(|(b, _)| {
                                format!(
                                    " (backup: {})",
                                    shell_quoted_operand(&format!(
                                        "{display}{}",
                                        &b[target.len()..]
                                    ))
                                )
                            })
                            .unwrap_or_default();
                        stdout.push_str(&format!(
                            "renamed {} -> {}{suffix}\n",
                            shell_quoted_operand(operand),
                            shell_quoted_operand(&display)
                        ));
                    }
                    Ok(())
                })();
                combine_cleanup(renamed, held.forget())
            }).map_err(|error| {
                if !error.contains(", ") {
                    let reason = match error.split(':').next() {
                        Some("ENOTDIR") => "ENOTDIR: not a directory",
                        Some("ENOENT") => "ENOENT: no such file or directory",
                        Some("EACCES") => "EACCES: permission denied",
                        Some("ENOTEMPTY") => "ENOTEMPTY: directory not empty",
                        _ => return error,
                    };
                    return format!("{reason}, rename '{src}' -> '{target}'");
                }
                error
            })
        })();
        if let Err(error) = action {
            stderr.push_str(&format!("mv: {error}\n"));
            code = 1;
            if error.contains("Execution aborted:") || error.starts_with("ECANCELED:") {
                break;
            }
        }
    }
    BuiltinOutcome {
        stdout,
        stderr,
        exit_code: if declined { 1 } else { code },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BackendMode, MemoryVfs, Shell, ShellOptions};
    use std::sync::Arc;

    #[test]
    fn cross_device_move_rejects_symlink_referents_before_publication() {
        for (source, referent) in [("link", "target"), ("sub/link", "../target"), ("link", "/target")] {
            let memory = MemoryVfs::new();
            let fs = memory.fuse();
            let mut shell = Shell::new(Arc::new(memory.fuse()), ShellOptions {
                cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
            });
            let setup = shell.exec(&format!("mkdir sub; printf PAYLOAD > target; ln target keep; ln -s {referent} {source}")).unwrap();
            assert_eq!(setup.exit_code, 0, "{setup:?}");
            let budget = ExecutionBudget::default();
            let source = format!("/{source}");
            let before = operand_stat(&fs, &budget, "/target", false).unwrap();
            let moved = with_publication_target(&fs, &budget, &source, false, |from, _| {
                with_publication_target(&fs, &budget, "/target", false, |to, _| {
                    move_across_devices(&fs, &budget, &source, "/target", from, to, to.entry.as_ref())
                })
            });
            assert_eq!(moved.unwrap_err(), format!("'{source}' and '/target' are the same file"));
            let after = operand_stat(&fs, &budget, "/target", false).unwrap();
            assert_eq!(after.metadata.kind, VfsEntryKind::File);
            assert_eq!(after.metadata.nlink, before.metadata.nlink);
            assert_eq!(after.revision, before.revision);
            let after = shell.exec(&format!("cat target keep; readlink {source}")).unwrap();
            assert_eq!(after.exit_code, 0, "{after:?}");
            assert_eq!(after.stdout, format!("PAYLOADPAYLOAD{referent}\n"));
        }
    }
}
