use super::*;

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
        return err_out("mv: multiple target directories specified\n", 2);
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
    let mut destinations = std::collections::BTreeSet::new();
    for operand in sources {
        let action = (|| {
            let (src, display, target) = paths(operand)?;
            with_publication_target(fs, budget, &src, false, |from, controls| {
                let source = from
                    .entry
                    .as_ref()
                    .ok_or_else(|| format!("ENOENT: no such file or directory, rename '{src}'"))?;
                with_publication_target(fs, budget, &target, false, |to, _| {
                    let previous = to.entry.as_ref();
                    if no_clobber && previous.is_some() {
                        return Ok(());
                    }
                    if let Some(existing) = previous {
                        let same = fs.same_inode(source.ino, existing.ino, controls)?;
                        let same_name = from.name == to.name
                            && fs.same_inode(from.parent, to.parent, controls)? != Some(false);
                        if same_name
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
                        if backup_mode != BackupMode::Numbered
                            && destinations.contains(&to.canonical_path)
                            && source.stat.metadata.kind != VfsEntryKind::Directory
                            && existing.stat.metadata.kind != VfsEntryKind::Directory
                        {
                            return Err(format!(
                                "will not overwrite just-created {} with {}",
                                shell_quoted_operand(&display),
                                shell_quoted_operand(operand)
                            ));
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
                    }
                    let backup = if previous.is_some() && backup_mode != BackupMode::None {
                        Some(backup_path(&target, backup_mode, &backup_suffix, fs, budget)?.0)
                    } else {
                        None
                    };
                    let commit =
                        |backup_slot: Option<&FusePublicationTarget<'_>>| -> Result<(), String> {
                            let read_source_revision = || {
                                expected_revision(Some(source)).and_then(|r| {
                                    r.ok_or("ENOTSUP: missing source revision".into())
                                })
                            };
                            if let Some(slot) = backup_slot {
                                if (source.stat.metadata.kind == VfsEntryKind::Directory)
                                    != (previous.unwrap().stat.metadata.kind
                                        == VfsEntryKind::Directory)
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
                                if from.canonical_path == slot.canonical_path
                                    || to.canonical_path == slot.canonical_path
                                    || slot
                                        .entry
                                        .as_ref()
                                        .map(|entry| fs.same_inode(source.ino, entry.ino, controls))
                                        .transpose()?
                                        .is_some_and(|same| same != Some(false))
                                {
                                    return Err(format!(
                                        "backing up {} might destroy source;  {} not moved",
                                        shell_quoted_operand(&display),
                                        shell_quoted_operand(operand)
                                    ));
                                }
                                rename_observed(
                                    fs,
                                    controls,
                                    to,
                                    expected_revision(previous)?.unwrap(),
                                    slot,
                                    expected_revision(slot.entry.as_ref())?,
                                    false,
                                )?;
                            }
                            let dest = if backup_slot.is_some() {
                                None
                            } else {
                                previous
                            };
                            let protected = interactive || update_only || backup_slot.is_some();
                            let rename = if protected {
                                rename_observed(
                                    fs,
                                    controls,
                                    from,
                                    read_source_revision()?,
                                    to,
                                    expected_revision(dest)?,
                                    dest.is_none(),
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
                                        no_replace: no_clobber || dest.is_none(),
                                    },
                                ))
                            };
                            let result = match rename {
                                Err(error) if error.starts_with("EXDEV:") => {
                                    move_across_devices(fs, budget, &src, &target, from, to, dest)
                                }
                                Err(error) if no_clobber && error.starts_with("EEXIST:") => Ok(()),
                                other => other,
                            };
                            if let Err(error) = result {
                                if let Some(slot) = backup_slot {
                                    let moved = fs
                                        .getattr(previous.unwrap().ino, None, controls)?
                                        .revision
                                        .ok_or("ENOTSUP: backup lacks conditional revision")?;
                                    return combine_cleanup(
                                        Err(error),
                                        rename_observed(fs, controls, slot, moved, to, None, true),
                                    );
                                }
                                return Err(error);
                            }
                            Ok(())
                        };
                    if let Some(path) = &backup {
                        with_publication_target(fs, budget, path, false, |slot, _| {
                            commit(Some(slot))
                        })?;
                    } else {
                        commit(None)?;
                    }
                    if sources.len() > 1 {
                        destinations.insert(to.canonical_path.clone());
                    }
                    if verbose {
                        let suffix = backup
                            .as_ref()
                            .map(|b| {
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
                })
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
