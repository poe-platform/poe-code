use super::{CommandInput, collect_operand, operand_stat};
use crate::budget::ExecutionBudget;
use crate::vfs::fuse::{FuseAttributes, FuseCreateFlag, FuseCreation, FuseDirectoryEntry, FuseEntry, FuseEntryBinding, FuseExpected, FuseFileSystem, FuseLinkOptions, FuseOptions, FusePublicationOptions, FuseRenameOptions, FuseRevision, FuseSetattrOptions, FuseStat, FuseMutationOptions, FuseRemoveOptions, FuseMkdirOptions, milliseconds_to_nanoseconds};
use crate::vfs::fuse_runtime::{
    FuseMkdirPathOptions, FuseReadDirectoryOptions, OpenFuseOutputOptions, FusePublicationTarget, ResolvedFusePath, resolve_fuse_publication_target, open_fuse_output, open_fuse_output_checked, mkdir_fuse_path, combine_cleanup, read_fuse_directory,
    resolve_fuse_parent, resolve_fuse_path, run_fuse_future,
};
use crate::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::path::absolute_operand;
use crate::vfs::{
    EntryIdentity, FileStat, VfsEntryKind, basename_posix_path, normalize_posix_path,
    resolve_posix_path,
};
use std::collections::{BTreeMap, VecDeque};

pub fn try_run_fs_command(
    cmd: &str,
    args: &[String],
    stdin: &str,
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
) -> Option<BuiltinOutcome> {
    if let Some(info) = crate::commands::coreutils::gnu_information_sync(
        cmd,
        args,
        env.contains_key("POSIXLY_CORRECT"),
    ) {
        return Some(info);
    }
    try_run_fs_with_input(
        cmd,
        args,
        CommandInput {
            text: &mut stdin.to_owned(),
            file: None,
        },
        cwd,
        env,
        fs,
        &ExecutionBudget::default(),
        &mut super::capture_write,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn try_run_fs_with_input(
    cmd: &str,
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut super::CommandWriter<'_>,
) -> Option<BuiltinOutcome> {
    Some(match cmd {
        "ls" => cmd_ls(args, cwd, env, fs, budget),
        "mkdir" => cmd_mkdir(args, cwd, env, fs, budget),
        "rmdir" => cmd_rmdir(args, cwd, fs, budget),
        "rm" => cmd_rm(args, stdin, cwd, fs, budget),
        "trash-put" | "trash-list" | "trash-restore" => {
            let mut out = ok_out("");
            let result = safe_bash_command_trash::run(
                cmd, args, cwd,
                |prompt| {
                    budget.check_cancelled()?;
                    if !write(1, prompt, &mut out) { return Err("trash prompt could not be written".into()); }
                    budget.check_cancelled()?;
                    const LIMIT: usize = 16 * 1024 * 1024;
                    let mut answer = Vec::new();
                    if let Some(source) = stdin.file {
                        source.read(stdin.text, LIMIT + 1, |chunk, _| {
                            let end = chunk.iter().position(|&byte| byte == b'\n');
                            let count = end.unwrap_or(chunk.len());
                            if answer.len() + count > LIMIT { return Err("trash selection exceeds input limit".into()); }
                            answer.extend_from_slice(&chunk[..count]);
                            Ok((end.is_none(), count + usize::from(end.is_some())))
                        })?;
                    } else {
                        let line = stdin.text.split_once('\n').map_or(stdin.text.as_str(), |(line, _)| line);
                        if line.len() > LIMIT { return Err("trash selection exceeds input limit".into()); }
                        answer.extend_from_slice(line.as_bytes());
                        let consumed = line.len() + usize::from(stdin.text.as_bytes().get(line.len()) == Some(&b'\n'));
                        stdin.text.drain(..consumed);
                    }
                    budget.check_cancelled()?;
                    Ok(bytes_to_stream_string(&answer))
                },
                |path| {
                    let options = budget.fuse_path_options(path)?;
                    let mut parent = resolve_fuse_parent(fs, &stream_string_to_bytes(path), &options)?;
                    let result = run_fuse_future(fs.trash_put(parent.path.entry.ino, &parent.name, &options.operation));
                    combine_cleanup(result, parent.path.forget())
                },
                |path| {
                    let options = budget.fuse_path_options(path)?;
                    let mut directory = resolve_fuse_path(fs, &stream_string_to_bytes(path), &options)?;
                    let result = run_fuse_future(fs.trash_list(directory.entry.ino, &options.operation));
                    Ok(combine_cleanup(result, directory.forget())?.into_iter().map(|item| safe_bash_command_trash::Item {
                        name: item.item, path: item.path, deletion_date: item.deletion_date,
                    }).collect())
                },
                |path, item| {
                    let options = budget.fuse_path_options(path)?;
                    let mut directory = resolve_fuse_path(fs, &stream_string_to_bytes(path), &options)?;
                    let result = run_fuse_future(fs.trash_restore(directory.entry.ino, item, &options.operation));
                    combine_cleanup(result, directory.forget())
                },
            );
            let result = match result {
                Ok(output) => BuiltinOutcome { stdout: output.stdout, stderr: output.stderr, exit_code: output.exit_code },
                Err(safe_bash_command_trash::Error::Usage(error)) => err_out(&format!("{cmd}: {error}\n"), 2),
                Err(safe_bash_command_trash::Error::Operation(error)) => err_out(&format!("{cmd}: {error}\n"), 1),
            };
            out.stdout.push_str(&result.stdout);
            out.stderr.push_str(&result.stderr);
            if out.exit_code == 0 { out.exit_code = result.exit_code; }
            out
        },
        "cp" => cp::cmd_cp(args, stdin, cwd, env, fs, budget),
        "mv" => cmd_mv(args, stdin, cwd, env, fs, budget),
        "touch" => cmd_touch(args, cwd, env, fs, budget, crate::vfs::now_ms()),
        "ln" => cmd_ln(args, stdin, cwd, env, fs, budget),
        "readlink" => cmd_readlink(args, cwd, env, fs, budget),
        "realpath" => cmd_realpath(args, cwd, fs, budget),
        "chmod" => cmd_chmod(args, cwd, env, fs, budget),
        "stat" => cmd_stat(args, cwd, env, fs, budget),
        "du" => cmd_du(args, stdin, cwd, env, fs, budget),
        "df" => cmd_df(args, cwd, env, fs, budget),
        "mktemp" => cmd_mktemp(args, cwd, env, fs, budget),
        "tree" => cmd_tree(args, stdin, cwd, env, fs, budget),
        "file" => cmd_file(args, stdin, cwd, env, fs, budget, write),
        _ => return None,
    })
}

fn ok_out(s: &str) -> BuiltinOutcome {
    BuiltinOutcome {
        stdout: s.to_string(),
        stderr: String::new(),
        exit_code: 0,
    }
}

fn err_out(stderr: &str, exit_code: i32) -> BuiltinOutcome {
    BuiltinOutcome {
        stdout: String::new(),
        stderr: stderr.to_string(),
        exit_code,
    }
}

pub(super) fn command_operand(cwd: &str, path: &str) -> Result<String, &'static str> {
    if path.is_empty() {
        return Err("ENOENT: no such file or directory ''");
    }
    if path.contains('\0') {
        return Err("EINVAL: paths must be strings without NUL bytes, resolve");
    }
    Ok(absolute_operand(cwd, path))
}

fn resolve_operand<'a>(
    fs: &'a dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    follow_final: bool,
) -> Result<ResolvedFusePath<'a>, String> {
    let mut resolution = budget.fuse_path_options(path)?;
    resolution.follow_final = follow_final;
    resolve_fuse_path(fs, &stream_string_to_bytes(path), &resolution)
}

/// A listing may print the canonical spelling alongside metadata. The spelling
/// supplies display and traversal diagnostics, never mutation authority.
fn display_metadata(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    follow: bool,
) -> Result<(String, FuseStat), String> {
    let mut entry = resolve_operand(fs, budget, path, follow)?;
    let canonical = bytes_to_stream_string(&entry.canonical_path);
    entry.forget()?;
    Ok((canonical, entry.entry.stat))
}

fn optional_operand_stat(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
    follow: bool,
) -> Result<Option<crate::vfs::fuse::FuseStat>, String> {
    match operand_stat(fs, budget, path, follow) {
        Ok(stat) => Ok(Some(stat)),
        Err(error) if error.starts_with("ENOENT:") => Ok(None),
        Err(error) => Err(error),
    }
}

fn with_publication_target<T>(
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget, path: &str, follow_final: bool,
    operation: impl FnOnce(&FusePublicationTarget<'_>, &FuseOptions<'_>) -> Result<T, String>,
) -> Result<T, String> {
    let mut resolution = budget.fuse_path_options(path)?;
    resolution.follow_final = follow_final;
    let mut target = resolve_fuse_publication_target(fs, &stream_string_to_bytes(path), &resolution)?;
    let result = operation(&target, &resolution.operation);
    combine_cleanup(result, target.forget())
}

fn expected_revision(entry: Option<&FuseEntry>) -> Result<Option<FuseRevision>, String> {
    entry.map(|entry| entry.stat.revision.clone().ok_or_else(|| "ENOTSUP: entry has no conditional revision".to_owned())).transpose()
}

fn parent_bindings<'a>(target: &'a FusePublicationTarget<'_>) -> &'a [crate::vfs::fuse::FuseAncestorBinding] {
    let bindings = &target.ancestors;
    if let (Some(entry), Some((last, parent))) = (&target.entry, bindings.split_last())
        && last.parent == target.parent && last.name == target.name && last.ino == entry.ino
    {
        return parent;
    }
    bindings
}

fn same_binding(
    fs: &dyn FuseFileSystem, left: &FusePublicationTarget<'_>, right: &FusePublicationTarget<'_>,
    controls: &FuseOptions<'_>,
) -> Result<bool, String> {
    if left.name != right.name { return Ok(false); }
    fs.same_inode(left.parent, right.parent, controls)?
        .ok_or_else(|| "ENOTSUP: cannot compare retained parent directories".into())
}

fn rename_observed(
    fs: &dyn FuseFileSystem, controls: &FuseOptions<'_>,
    from: &FusePublicationTarget<'_>, source: FuseRevision,
    to: &FusePublicationTarget<'_>, destination: Option<FuseRevision>, no_replace: bool,
) -> Result<(), String> {
    let entries = [
        FuseEntryBinding { parent: from.parent, name: from.name.clone(), expected: Some(source) },
        FuseEntryBinding { parent: to.parent, name: to.name.clone(), expected: destination },
    ];
    let mut ancestors = parent_bindings(from).to_vec();
    ancestors.extend_from_slice(parent_bindings(to));
    run_fuse_future(fs.rename(from.parent, &from.name, to.parent, &to.name, &FuseRenameOptions {
        no_replace, mutation: FuseMutationOptions { operation: controls.clone(), entries: &entries, ancestors: &ancestors, ..Default::default() },
    }))
}

// Preserve the observed entry in its backup slot, then restore that same
// revision on failure only while the original destination is still vacant.
fn with_rename_backup<T>(
    fs: &dyn FuseFileSystem, controls: &FuseOptions<'_>, target: &FusePublicationTarget<'_>,
    source: &FusePublicationTarget<'_>, backup: &FusePublicationTarget<'_>,
    install: impl FnOnce(bool, &FuseRevision) -> Result<T, String>,
) -> Result<T, String> {
    let old = target.entry.as_ref().ok_or("ENOENT: missing backup source")?;
    let original = source.entry.as_ref().ok_or("ENOENT: missing move source")?;
    let aliases_source = fs.same_inode(original.ino, old.ino, controls)? == Some(true);
    let aliases_backup = backup.entry.as_ref()
        .map(|entry| fs.same_inode(original.ino, entry.ino, controls)).transpose()?.flatten() == Some(true);
    let backup_keeps_target = backup.entry.as_ref()
        .map(|entry| fs.same_inode(old.ino, entry.ino, controls)).transpose()?.flatten() == Some(true);
    // Staging can change the source revision through either hard-link alias.
    // Guard all three bindings before staging, then use the retained inode's
    // new revision only for the aliases affected by that rename.
    let binding = FuseEntryBinding { parent: source.parent, name: source.name.clone(), expected: expected_revision(Some(original))? };
    let mut entries = vec![
        FuseEntryBinding { parent: target.parent, name: target.name.clone(), expected: expected_revision(Some(old))? },
        FuseEntryBinding { parent: backup.parent, name: backup.name.clone(), expected: expected_revision(backup.entry.as_ref())? },
    ];
    let mut ancestors = parent_bindings(target).to_vec();
    ancestors.extend_from_slice(parent_bindings(backup));
    // The source may belong to another mount; retain its condition across cores.
    let mut boundaries = Vec::new();
    let observations = match source_observations(fs, &binding, parent_bindings(source), &mut boundaries) {
        Ok(guards) => {
            ancestors.append(&mut boundaries);
            guards
        }
        Err(error) if error.starts_with("ENOTSUP:") => {
            entries.push(binding);
            ancestors.extend_from_slice(parent_bindings(source));
            Vec::new()
        }
        Err(error) => return Err(error),
    };
    run_fuse_future(fs.rename(target.parent, &target.name, backup.parent, &backup.name, &FuseRenameOptions {
        mutation: FuseMutationOptions { operation: controls.clone(), entries: &entries, ancestors: &ancestors, observations: &observations },
        ..Default::default()
    }))?;
    let cleanup = FuseOptions::default();
    let moved = fs.getattr(old.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: cleanup.clone(), expected: None })?.revision.ok_or("ENOTSUP: backup lacks a conditional revision")?;
    let result = (|| {
        let revision = if aliases_source {
            moved.clone()
        } else if aliases_backup {
            fs.getattr(original.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: cleanup.clone(), expected: None })?
                .revision.ok_or("ENOTSUP: move source lacks a conditional revision")?
        } else {
            expected_revision(Some(original))?.unwrap()
        };
        install(!backup_keeps_target, &revision)
    })();
    match result {
        Ok(value) => Ok(value),
        Err(error) => {
            let restore = match fs.lookup(target.parent, &target.name, &cleanup) {
                Ok(occupant) => fs.forget(occupant.ino, 1),
                Err(missing) if missing.starts_with("ENOENT:") => rename_observed(fs, &cleanup, backup, moved, target, None, false),
                Err(reason) => Err(reason),
            };
            combine_cleanup(Err(error), restore)
        }
    }
}

pub(super) fn read_link_operand(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
) -> Result<String, String> {
    let mut resolution = budget.fuse_path_options(path)?;
    resolution.follow_final = false;
    let mut entry = resolve_fuse_path(fs, &stream_string_to_bytes(path), &resolution)?;
    let link = fs.readlink(entry.entry.ino, &resolution.operation);
    combine_cleanup(link, entry.forget()).map(|target| bytes_to_stream_string(&target))
}

fn directory_entries(
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    path: &str,
) -> Result<Vec<FuseDirectoryEntry>, String> {
    read_fuse_directory(
        fs,
        &stream_string_to_bytes(path),
        &FuseReadDirectoryOptions {
            resolution: budget.fuse_path_options(path)?,
            max_entries: Some(budget.limits.max_memory_bytes / std::mem::size_of::<FuseDirectoryEntry>()),
            max_bytes: Some(budget.limits.max_memory_bytes),
        },
    )
}

fn retained_directory_entries(
    fs: &dyn FuseFileSystem, budget: &ExecutionBudget, entry: &FuseEntry,
) -> Result<Vec<FuseDirectoryEntry>, String> {
    let mut resolution = budget.fuse_path_options(".")?;
    resolution.root = Some(entry.ino);
    read_fuse_directory(fs, b".", &FuseReadDirectoryOptions {
        resolution, max_entries: Some(budget.limits.max_memory_bytes / std::mem::size_of::<FuseDirectoryEntry>()),
        max_bytes: Some(budget.limits.max_memory_bytes),
    })
}

fn natural_version_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    version_parts_cmp(version_stem(a), version_stem(b))
        .then_with(|| version_parts_cmp(a, b))
}

fn version_stem(mut name: &str) -> &str {
    // GNU ignores trailing dot-separated suffixes beginning with an ASCII
    // letter or '~', followed by ASCII alphanumerics or '~'. Keep a nonempty stem.
    while let Some(dot) = name.rfind('.') {
        let suffix = &name.as_bytes()[dot + 1..];
        if dot == 0
            || !suffix.first().is_some_and(|c| c.is_ascii_alphabetic() || *c == b'~')
            || !suffix.iter().all(|c| c.is_ascii_alphanumeric() || *c == b'~')
        {
            break;
        }
        name = &name[..dot];
    }
    name
}

fn version_parts_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut ia = 0usize;
    let mut ib = 0usize;
    while ia < ab.len() || ib < bb.len() {
        // A tilde sorts before every byte, including the end of a name.
        match (ab.get(ia), bb.get(ib)) {
            (Some(b'~'), Some(b'~')) => {
                ia += 1;
                ib += 1;
                continue;
            }
            (Some(b'~'), _) => return std::cmp::Ordering::Less,
            (_, Some(b'~')) => return std::cmp::Ordering::Greater,
            (None, _) | (_, None) => break,
            _ => {}
        }
        if ab[ia].is_ascii_digit() && bb[ib].is_ascii_digit() {
            let sa = ia;
            while ia < ab.len() && ab[ia].is_ascii_digit() {
                ia += 1;
            }
            let sb = ib;
            while ib < bb.len() && bb[ib].is_ascii_digit() {
                ib += 1;
            }
            let na = a[sa..ia].trim_start_matches('0');
            let nb = b[sb..ib].trim_start_matches('0');
            let ord = na.len().cmp(&nb.len()).then_with(|| na.cmp(nb));
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
        } else {
            let ord = ab[ia].cmp(&bb[ib]);
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
            ia += 1;
            ib += 1;
        }
    }
    // Equal numeric runs may consume different numbers of leading zeroes.
    // Compare only the remaining suffixes so ties reach ls's lexical fallback.
    (ab.len() - ia).cmp(&(bb.len() - ib))
}

fn file_ext_key(name: &str) -> &str {
    let base = name.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    match base.rfind('.') {
        Some(idx) => &base[idx..],
        None => "",
    }
}

fn child_disp_path(parent: &str, name: &str) -> String {
    if parent == "/" {
        format!("/{name}")
    } else {
        format!("{}/{name}", parent.trim_end_matches('/'))
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum BackupMode {
    None,
    Simple,
    Existing,
    Numbered,
}

pub(super) fn parse_backup_control(control: Option<&str>) -> Result<BackupMode, String> {
    let Some(s) = control else {
        return Ok(BackupMode::None);
    };
    let mut matched = None;
    for (aliases, mode) in [
        (["none", "off"], BackupMode::None),
        (["simple", "never"], BackupMode::Simple),
        (["existing", "nil"], BackupMode::Existing),
        (["numbered", "t"], BackupMode::Numbered),
    ] {
        if aliases.contains(&s) {
            return Ok(mode);
        }
        if aliases.iter().any(|a| a.starts_with(s)) && matched.replace(mode).is_some() {
            return Err(format!("ambiguous argument '{s}' for 'backup type'"));
        }
    }
    matched.ok_or_else(|| format!("invalid argument '{s}' for 'backup type'"))
}

pub(super) fn backup_path(
    target: &str,
    mode: BackupMode,
    suffix: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<(String, bool), String> {
    let mut largest = String::new();
    if mode != BackupMode::Simple {
        let parent = crate::vfs::dirname_posix_path(target);
        let prefix = format!("{}.~", basename_posix_path(target));
        for entry in directory_entries(fs, budget, &parent)
            .map_err(|e| copy_error(&e, "readdir", &parent))?
        {
            let entry = bytes_to_stream_string(&entry.name);
            if let Some(n) = entry
                .strip_prefix(&prefix)
                .and_then(|rest| rest.strip_suffix('~'))
                && !n.is_empty()
                && !n.starts_with('0')
                && n.bytes().all(|c| c.is_ascii_digit())
                && (n.len(), n) > (largest.len(), largest.as_str())
            {
                largest = n.to_owned();
            }
        }
    }
    if mode == BackupMode::Numbered || !largest.is_empty() {
        let mut number = largest.into_bytes();
        match number.iter().rposition(|&b| b != b'9') {
            Some(i) => {
                number[i] += 1;
                number[i + 1..].fill(b'0');
            }
            None => {
                number.fill(b'0');
                number.insert(0, b'1');
            }
        }
        Ok((
            format!("{target}.~{}~", String::from_utf8(number).unwrap()),
            true,
        ))
    } else {
        let suffix = if suffix.is_empty() || suffix.contains('/') {
            "~"
        } else {
            suffix
        };
        Ok((format!("{target}{suffix}"), false))
    }
}

pub(super) fn write_display_name(text: &mut String, name: &str, quote_name: bool) {
    if quote_name {
        text.push('"');
    }
    for b in crate::vfs::host_text(name).bytes() {
        match b {
            b'"' if quote_name => text.push_str("\\\""),
            7 if quote_name => text.push_str("\\a"),
            8 => text.push_str("\\b"),
            9 => text.push_str("\\t"),
            10 => text.push_str("\\n"),
            11 => text.push_str("\\v"),
            12 => text.push_str("\\f"),
            13 => text.push_str("\\r"),
            b'\\' => text.push_str("\\\\"),
            32..=126 => text.push(char::from(b)),
            _ => text.push_str(&format!("\\{b:03o}")),
        }
    }
    if quote_name {
        text.push('"');
    }
}

mod ls_columns;

mod ls_quote;

fn cmd_ls(args: &[String], cwd: &str, env: &BTreeMap<String, String>, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    let mut show_all = false;
    let mut show_dots = false;
    let mut ignore_backups = false;
    let mut hide_patterns = Vec::new();
    let mut ignore_patterns = Vec::new();
    let mut dir_only = false;
    let mut recursive = false;
    let mut sort_mode = "default";
    let mut reverse = false;
    let mut layout = "single-column";
    let mut tabsize = 8usize;
    let mut width = env.get("COLUMNS").and_then(|value| value.parse::<usize>().ok())
        .filter(|width| *width > 0).unwrap_or(80);
    let mut show_owner = true;
    let mut show_group = true;
    let mut show_author = false;
    let mut inode = false;
    let mut dereference = "default";
    let mut size_format = DuFormat::Blocks(1, String::new());
    let mut time_key = "default";
    let mut time_style = env.get("TIME_STYLE").map_or("locale", String::as_str);
    let mut indicator = "none";
    let mut quoting_style = None;
    let mut quoting_warning = String::new();
    if let Some(value) = env.get("QUOTING_STYLE") {
        if let Some(style) = ls_quote::select(value) {
            quoting_style = Some(style);
        } else {
            quoting_style = Some("literal");
            quoting_warning = format!("ls: ignoring invalid value of environment variable QUOTING_STYLE: '{value}'\n");
        }
    }
    let mut hide_controls = None;
    let mut zero = false;
    let mut ended = false;
    let mut targets = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if ended {
            targets.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if a == "--hide" || a.starts_with("--hide=") {
            let pattern = if let Some(value) = a.strip_prefix("--hide=") {
                value
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return err_out("ls: option '--hide' requires an argument\n", 2);
                };
                value
            };
            hide_patterns.push(pattern);
            i += 1;
            continue;
        }
        let (option, inline) = if a.starts_with("--") {
            let (name, inline) = a.split_once('=').map_or((a.as_str(), None), |(name, value)| (name, Some(value)));
            // Include GNU options not implemented here so their prefixes cannot
            // accidentally select a different option (e.g. --tim or --s).
            let options = [
                "--all", "--almost-all", "--author", "--block-size", "--classify",
                "--color", "--colour", "--context", "--dereference",
                "--dereference-command-line", "--dereference-command-line-symlink-to-dir",
                "--directory", "--dired", "--escape", "--file-type", "--format",
                "--full-time", "--group-directories-first", "--help", "--hide",
                "--hide-control-chars", "--human-readable", "--hyperlink", "--ignore",
                "--ignore-backups", "--indicator-style", "--inode", "--literal",
                "--no-group", "--numeric-uid-gid", "--quote-name", "--quoting-style",
                "--recursive", "--reverse", "--show-control-chars", "--si", "--size",
                "--sort", "--tabsize", "--time", "--time-style", "--version", "--width",
                "--zero",
            ];
            let option = if options.contains(&name) {
                name
            } else {
                let mut matches = options.into_iter().filter(|option| option.starts_with(name))
                    .map(|option| if option == "--colour" { "--color" } else { option });
                match matches.next() {
                    Some(option) if matches.all(|other| other == option) => option,
                    None => return err_out(&format!("ls: unrecognized option '{a}'\n"), 2),
                    _ => return err_out(&format!("ls: option '{a}' is ambiguous\n"), 2),
                }
            };
            if inline.is_some() && !matches!(option, "--block-size" | "--time" | "--time-style" | "--sort" | "--indicator-style" | "--color" | "--colour" | "--ignore" | "--classify" | "--width" | "--tabsize" | "--quoting-style" | "--format") {
                return err_out(&format!("ls: unrecognized option '{a}'\n"), 2);
            }
            (option, inline)
        } else {
            (a.as_str(), None)
        };
        if matches!(option, "--tabsize" | "--width" | "--format") {
            let value = if let Some(value) = inline {
                value
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return err_out(&format!("ls: option '{option}' requires an argument\n"), 2);
                };
                value
            };
            if option != "--format" {
                let kind = if option == "--width" { "line width" } else { "tab size" };
                let size = match value.parse::<usize>() {
                    Ok(size) => size,
                    Err(_) => return err_out(&format!("ls: invalid {kind}: '{value}'\n"), 2),
                };
                if option == "--width" { width = size; } else { tabsize = size; }
            } else {
                let mut formats = ["across", "commas", "horizontal", "long", "single-column", "verbose", "vertical"]
                    .into_iter().filter(|format| format.starts_with(value));
                layout = match (formats.next(), formats.next()) {
                    (Some("vertical"), None) => "vertical",
                    (Some("commas"), None) => "commas",
                    (Some("across" | "horizontal"), None) => "horizontal",
                    (Some("long" | "verbose"), None) => "long",
                    (Some("single-column"), None) => "single-column",
                    _ => return err_out(&format!("ls: unsupported format '{value}'\n"), 2),
                };
            }
            i += 1;
            continue;
        }
        if option == "--quoting-style" {
            let value = if let Some(value) = inline {
                value
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return err_out("ls: option '--quoting-style' requires an argument\n", 2);
                };
                value
            };
            let Some(style) = ls_quote::select(value) else {
                return err_out(&format!("ls: invalid argument '{value}' for '--quoting-style'\n"), 2);
            };
            quoting_style = Some(style);
            i += 1;
            continue;
        }
        if option == "--time-style" {
            time_style = if let Some(value) = inline {
                value
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return err_out("ls: option '--time-style' requires an argument\n", 2);
                };
                value
            };
            i += 1;
            continue;
        }
        if option == "--block-size" {
            let value = if let Some(value) = inline {
                value
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return err_out("ls: option '--block-size' requires an argument\n", 2);
                };
                value
            };
            size_format = match parse_du_size(value, false) {
                Ok(format) => format,
                Err(_) => {
                    return err_out(&format!("ls: invalid --block-size argument '{value}'\n"), 2);
                }
            };
            i += 1;
            continue;
        }
        if option == "--time" {
            let sel = if let Some(value) = inline {
                value
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return err_out("ls: option '--time' requires an argument\n", 2);
                };
                value
            };
            let mut matches = [
                "mtime",
                "modification",
                "atime",
                "access",
                "use",
                "ctime",
                "status",
            ]
            .into_iter()
            .filter(|s| s.starts_with(sel));
            time_key = match (matches.next(), matches.next()) {
                (Some("mtime" | "modification"), None) => "mtime",
                (Some("atime" | "access" | "use"), None) => "atime",
                (Some("ctime" | "status"), None) => "ctime",
                _ => return err_out(&format!("ls: invalid argument '{sel}' for '--time'\n"), 2),
            };
            i += 1;
            continue;
        }
        if option == "--sort" {
            let sel = if let Some(value) = inline {
                value
            } else {
                if i + 1 >= args.len() {
                    return err_out("ls: --sort requires 'time' or 'size'\n", 2);
                }
                i += 1;
                args[i].as_str()
            };
            sort_mode = match sel {
                "time" => "time",
                "size" => "size",
                "version" => "version",
                "extension" => "ext",
                "width" => "width",
                "none" => "none",
                "name" => "name",
                _ => return err_out("ls: --sort requires 'time' or 'size'\n", 1),
            };
            i += 1;
            continue;
        }
        if option == "--indicator-style" {
            let sel = if let Some(value) = inline {
                value
            } else {
                if i + 1 >= args.len() {
                    return err_out("ls: option '--indicator-style' requires an argument\n", 2);
                }
                i += 1;
                args[i].as_str()
            };
            let styles = ["none", "slash", "file-type", "classify"];
            let matches: Vec<&str> = styles
                .iter()
                .copied()
                .filter(|s| s.starts_with(sel))
                .collect();
            if matches.len() != 1 {
                return err_out(
                    &format!(
                        "ls: {} argument '{sel}' for '--indicator-style'\nValid arguments are:\n  - 'none'\n  - 'slash'\n  - 'file-type'\n  - 'classify'\nTry 'ls --help' for more information.\n",
                        if matches.is_empty() {
                            "invalid"
                        } else {
                            "ambiguous"
                        }
                    ),
                    1,
                );
            }
            indicator = matches[0];
            i += 1;
            continue;
        }
        if option == "--ignore" {
            let pattern = if let Some(value) = inline {
                value
            } else {
                i += 1;
                let Some(value) = args.get(i) else {
                    return err_out("ls: option '--ignore' requires an argument\n", 2);
                };
                value
            };
            ignore_patterns.push(pattern);
        } else if option == "--full-time" {
            layout = "long";
            time_style = "full-iso";
        } else if option == "--all" {
            show_all = true;
            show_dots = true;
        } else if option == "--almost-all" {
            show_all = true;
            show_dots = false;
        } else if option == "--ignore-backups" {
            ignore_backups = true;
        } else if option == "--directory" {
            dir_only = true;
        } else if option == "--recursive" {
            recursive = true;
        } else if option == "--reverse" {
            reverse = true;
        } else if option == "--zero" {
            if layout != "long" { layout = "single-column"; }
            zero = true;
            quoting_style = Some("literal");
            hide_controls = Some(false);
        } else if option == "--quote-name" {
            quoting_style = Some("c");
        } else if option == "--escape" {
            quoting_style = Some("escape");
        } else if option == "--literal" {
            quoting_style = Some("literal");
        } else if option == "--hide-control-chars" {
            hide_controls = Some(true);
        } else if option == "--show-control-chars" {
            hide_controls = Some(false);
        } else if option == "--classify" {
            let sel = inline.unwrap_or("always");
            let mut modes = [
                ("always", "always"),
                ("yes", "always"),
                ("force", "always"),
                ("never", "never"),
                ("no", "never"),
                ("none", "never"),
                ("auto", "auto"),
                ("tty", "auto"),
                ("if-tty", "auto"),
            ]
            .into_iter()
            .filter(|(name, _)| name.starts_with(sel))
            .map(|(_, mode)| mode);
            let mode = modes.next();
            if mode.is_none() || modes.any(|other| Some(other) != mode) {
                let kind = if mode.is_none() { "invalid" } else { "ambiguous" };
                return err_out(
                    &format!("ls: {kind} argument '{sel}' for '--classify'\n"),
                    2,
                );
            }
            // Nonterminal auto/never modes leave any earlier indicator intact.
            if mode == Some("always") {
                indicator = "classify";
            }
        } else if option == "--file-type" {
            indicator = "file-type";
        } else if option == "--inode" {
            inode = true;
        } else if option == "--dereference" {
            dereference = "all";
        } else if option == "--dereference-command-line" {
            dereference = "operands";
        } else if option == "--dereference-command-line-symlink-to-dir" {
            dereference = "operand-directories";
        } else if option == "--human-readable" {
            size_format = DuFormat::Human(1024);
        } else if option == "--author" {
            show_author = true;
        } else if matches!(option, "--color" | "--colour") && inline == Some("never") {
            // Native output is already uncolored.
        } else if a.starts_with('-') && !a.starts_with("--") && a.len() > 1 {
            let mut flags = a[1..].chars();
            while let Some(ch) = flags.next() {
                match ch {
                    'a' => {
                        show_all = true;
                        show_dots = true;
                    }
                    'A' => {
                        show_all = true;
                        show_dots = false;
                    }
                    'f' => {
                        show_all = true;
                        show_dots = true;
                        sort_mode = "none";
                    }
                    'B' => ignore_backups = true,
                    'I' => {
                        let pattern = if flags.as_str().is_empty() {
                            i += 1;
                            let Some(value) = args.get(i) else {
                                return err_out("ls: option requires an argument -- 'I'\n", 2);
                            };
                            value.as_str()
                        } else {
                            flags.as_str()
                        };
                        ignore_patterns.push(pattern);
                        break;
                    }
                    'd' => dir_only = true,
                    'R' => recursive = true,
                    't' => sort_mode = "time",
                    'S' => sort_mode = "size",
                    'v' => sort_mode = "version",
                    'X' => sort_mode = "ext",
                    'U' => sort_mode = "none",
                    'r' => reverse = true,
                    'F' => indicator = "classify",
                    'p' => indicator = "slash",
                    'Q' => quoting_style = Some("c"),
                    'b' => quoting_style = Some("escape"),
                    'N' => quoting_style = Some("literal"),
                    'q' => hide_controls = Some(true),
                    'l' | 'n' => { layout = "long"; }
                    'g' => { layout = "long"; show_owner = false; }
                    'o' => { layout = "long"; show_group = false; }
                    'i' => inode = true,
                    '1' => { if layout != "long" { layout = "single-column"; } }
                    'C' => layout = "vertical",
                    'm' => layout = "commas",
                    'x' => layout = "horizontal",
                    'w' | 'T' => {
                        let value = if flags.as_str().is_empty() {
                            i += 1;
                            let Some(value) = args.get(i) else {
                                return err_out(&format!("ls: option requires an argument -- '{ch}'\n"), 2);
                            };
                            value.as_str()
                        } else {
                            flags.as_str()
                        };
                        let kind = if ch == 'w' { "line width" } else { "tab size" };
                        let size = match value.parse::<usize>() {
                            Ok(size) => size,
                            Err(_) => return err_out(&format!("ls: invalid {kind}: '{value}'\n"), 2),
                        };
                        if ch == 'w' { width = size; } else { tabsize = size; }
                        break;
                    }
                    'h' => size_format = DuFormat::Human(1024),
                    'L' => dereference = "all",
                    'H' => dereference = "operands",
                    'u' => time_key = "atime",
                    'c' => time_key = "ctime",
                    other => return err_out(&format!("ls: invalid option -- '{other}'\n"), 2),
                }
            }
        } else if a.starts_with("--") {
            return err_out(&format!("ls: unrecognized option '{a}'\n"), 2);
        } else if !a.starts_with("--") {
            targets.push(a.clone());
        }
        i += 1;
    }
    if targets.is_empty() {
        targets.push(".".to_string());
    }

    if zero && layout == "vertical" { layout = "single-column"; }
    let long = layout == "long";
    let mut time_formats = ("%b %e %_5Y", "%b %e %H:%M");
    if long {
        let locale = ["LC_ALL", "LC_TIME", "LANG"].into_iter()
            .filter_map(|key| env.get(key)).find(|value| !value.is_empty())
            .map_or("C", String::as_str);
        while let Some(style) = time_style.strip_prefix("posix-") {
            time_style = if matches!(locale, "C" | "POSIX") { "locale" } else { style };
        }
        if let Some(format) = time_style.strip_prefix('+') {
            time_formats = format.split_once('\n').unwrap_or((format, format));
            if time_formats.1.contains('\n') {
                return err_out("ls: invalid time style format: expected at most one newline\n", 2);
            }
        } else {
            let mut styles = ["full-iso", "long-iso", "iso", "locale"].into_iter()
                .filter(|style| style.starts_with(time_style));
            time_formats = match (styles.next(), styles.next()) {
                (Some("full-iso"), None) => ("%F %T.%N %z", "%F %T.%N %z"),
                (Some("long-iso"), None) => ("%F %H:%M", "%F %H:%M"),
                (Some("iso"), None) => ("%F ", "%m-%d %H:%M"),
                (Some("locale"), None) => time_formats,
                (first, _) => {
                    let kind = if first.is_none() { "invalid" } else { "ambiguous" };
                    return err_out(&format!("ls: {kind} argument '{time_style}' for '--time-style'\n"), 2);
                }
            };
        }
    }

    if sort_mode == "default" {
        sort_mode = if time_key != "default" && !long {
            "time"
        } else {
            "name"
        };
    }
    let follow = dereference == "all";
    struct Entry {
        name: String,
        path: String,
        mode: u32,
        stat: Option<FileStat>,
        time: f64,
    }
    let missing_target = |e: &str| {
        e.starts_with("ENOENT:")
            || e.starts_with("ENOTDIR:")
            || e.starts_with("ELOOP:")
            || e.ends_with("(os error 2)")
    };
    let inspect = |path: String, name: String, operand: bool| -> Result<Entry, String> {
        let checked = |follow| {
            operand_stat(fs, budget, &path, follow).map(|entry| entry.metadata)
                .map_err(|e| {
                    if e.contains(", capabilitiesFor '")
                        || e.starts_with("EACCES:") && e.contains(", lstat '")
                    {
                        return e;
                    }
                    let reason = if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") {
                        "ENOENT: no such file or directory"
                    } else {
                        e.split_once(", ").map_or(e.as_str(), |(reason, _)| reason)
                    };
                    format!(
                        "{reason}, {} '{path}'",
                        if follow { "stat" } else { "lstat" }
                    )
                })
        };
        let mut st = checked(follow || operand && dereference == "operands")?;
        if operand
            && st.kind == VfsEntryKind::Symlink
            && (dereference == "operand-directories"
                || dereference == "default" && !dir_only && !long && indicator != "classify")
        {
            match checked(true) {
                Ok(target) if target.kind == VfsEntryKind::Directory => st = target,
                Err(e) if !missing_target(&e) => return Err(e),
                _ => {}
            }
        }
        let time = match time_key {
            "atime" => st.atime_ms,
            "ctime" => st
                .ctime_ms
                .ok_or("ENOTSUP: filesystem does not expose ctime")?,
            _ => st.mtime_ms,
        };
        Ok(Entry {
            name,
            path,
            mode: st.mode,
            stat: Some(st),
            time,
        })
    };
    let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find_map(|key| env.get(key).filter(|value| !value.is_empty()))
        .map_or("C", String::as_str)
        .to_ascii_lowercase();
    let unicode = locale.contains("utf-8") || locale.contains("utf8");
    let display_name = |out: &mut String, name: &str| {
        // Retain terminal safety unless the caller explicitly selects a
        // quoting or visibility mode. Printable captured names stay literal.
        if quoting_style.is_none()
            && hide_controls.is_none()
            && crate::vfs::host_text(name)
                .chars()
                .any(|ch| ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}'))
        {
            write_display_name(out, name, false);
        } else {
            out.push_str(&ls_quote::render(
                name,
                quoting_style.unwrap_or("literal"),
                unicode,
                hide_controls.unwrap_or(false),
            ));
        }
    };
    let order = |entries: &mut [Entry], lexical: bool| {
        if sort_mode == "none" {
            return;
        }
        if sort_mode == "width" {
            entries.sort_by_cached_key(|entry| {
                let mut name = String::new();
                display_name(&mut name, &entry.name);
                let width: usize = name
                    .chars()
                    .map(|ch| super::coreutils::fold_char_width(ch as u32))
                    .sum();
                (width, stream_string_to_bytes(&entry.name))
            });
        } else if sort_mode != "name" || !lexical {
            entries.sort_by(|a, b| {
                (match sort_mode {
                    "time" => b
                        .time
                        .partial_cmp(&a.time)
                        .unwrap_or(std::cmp::Ordering::Equal),
                    "size" => b.stat.as_ref().map_or(0, |st| st.size)
                        .cmp(&a.stat.as_ref().map_or(0, |st| st.size)),
                    "version" => natural_version_cmp(&a.name, &b.name),
                    "ext" => stream_string_to_bytes(file_ext_key(&a.name))
                        .cmp(&stream_string_to_bytes(file_ext_key(&b.name))),
                    _ => std::cmp::Ordering::Equal,
                })
                .then_with(|| stream_string_to_bytes(&a.name).cmp(&stream_string_to_bytes(&b.name)))
            });
        }
        if reverse {
            entries.reverse();
        }
    };
    let suffix = |mode: u32| match mode & 0o170000 {
        0o040000 if indicator != "none" => "/",
        0o120000 if matches!(indicator, "classify" | "file-type") => "@",
        0o100000 if indicator == "classify" && mode & 0o111 != 0 => "*",
        _ => "",
    };
    let size_field = |entry: &Entry| match &entry.stat {
        Some(_) if entry.mode & 0o170000 == 0o020000 => "?, ?".into(),
        Some(st) => format_du_amount(st.size, &size_format),
        None => "?".into(),
    };
    let size_width = |entries: &[Entry]| {
        if long {
            entries.iter().map(|entry| size_field(entry).len()).max().unwrap_or(0)
        } else {
            0
        }
    };
    let now = crate::vfs::now_ms();
    let row_memory = budget.alloc_guard.scope();
    let render = |entry: &Entry, out: &mut String, column: &mut Option<usize>, names: &mut Vec<String>, last: bool, size_width: usize| -> Result<(), String> {
        use std::fmt::Write;
        let mut row = String::new();
        if inode {
            match entry.stat.as_ref().and_then(|s| s.identity.as_ref()) {
                Some(
                    EntryIdentity::Memory(_, ino)
                    | EntryIdentity::Unix(_, ino)
                    | EntryIdentity::Host { ino, .. }
                    | EntryIdentity::OverlayDirectory { ino, .. },
                ) => write!(row, "{ino} ").unwrap(),
                None => row.push_str("? "),
            }
        }
        if long {
            let kind = match entry.mode & 0o170000 {
                0o040000 => 'd',
                0o120000 => 'l',
                0o020000 => 'c',
                _ => '-',
            };
            if let Some(st) = &entry.stat {
                let size = size_field(entry);
                let date = format_ls_timestamp(entry.time, now, time_formats, env.get("TZ").map(String::as_str), budget)?;
                write!(
                    row,
                    "{kind}{} {}",
                    format_perm_9(st.mode),
                    st.nlink.unwrap_or(1),
                )
                .unwrap();
                if show_owner { write!(row, " {}", st.uid.unwrap_or(0)).unwrap(); }
                if show_group { write!(row, " {}", st.gid.unwrap_or(0)).unwrap(); }
                if show_author { write!(row, " {}", st.uid.unwrap_or(0)).unwrap(); }
                write!(row, " {size:>size_width$} {date} ").unwrap();
            } else {
                write!(row, "{kind}????????? ?").unwrap();
                if show_owner { row.push_str(" ?"); }
                if show_group { row.push_str(" ?"); }
                if show_author { row.push_str(" ?"); }
                write!(row, " {:>size_width$} ? ", "?").unwrap();
            }
        }
        display_name(&mut row, &entry.name);
        if long && entry.stat.is_some() && entry.mode & 0o170000 == 0o120000 {
            let target = read_link_operand(fs, budget, &entry.path)?;
            row.push_str(" -> ");
            display_name(&mut row, &target);
            if matches!(indicator, "classify" | "file-type") {
                match operand_stat(fs, budget, &entry.path, true) {
                    Ok(st) => row.push_str(suffix(st.metadata.mode)),
                    Err(e) if missing_target(&e) => {}
                    Err(e) => return Err(e),
                }
            }
        } else {
            row.push_str(suffix(entry.mode));
        }
        let terminator = if zero { '\0' } else { '\n' };
        if matches!(layout, "horizontal" | "vertical") {
            row_memory.reserve(row.capacity().saturating_add(2 * std::mem::size_of::<String>()))
                .map_err(|e| budget.record_exceeded(e))?;
            names.push(row);
            if last {
                if layout == "vertical" {
                    ls_columns::render(names, width, tabsize, unicode, out, budget)?;
                } else {
                    render_ls_rows(names, out, width, tabsize, terminator, budget)?;
                }
            }
        } else if layout == "commas" {
            if !last { row.push(','); }
            let cells: usize = row.chars()
                .map(|ch| super::coreutils::fold_char_width(ch as u32)).sum();
            if let Some(used) = column {
                // GNU reserves a comma cell even for the final name.
                let needed = cells.saturating_add(usize::from(last));
                if width != 0 && used.saturating_add(1).saturating_add(needed) > width {
                    out.push(terminator);
                    *used = 0;
                } else {
                    out.push(' ');
                    *used = used.saturating_add(1);
                }
            }
            *column = Some(column.unwrap_or(0).saturating_add(cells));
            out.push_str(&row);
            if last { out.push(terminator); }
        } else {
            out.push_str(&row);
            out.push(terminator);
        }
        Ok(())
    };
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    let mut stderr = quoting_warning;
    let mut out = String::new();
    let mut code: i32 = 0;
    let mut error = |e: String, status| {
        stderr.push_str(&format!("ls: {e}\n"));
        code = code.max(status);
    };
    let header = targets.len() > 1 || recursive;
    for name in targets {
        match inspect(absolute_operand(cwd, &name), name, true) {
            Ok(e) if !dir_only && e.mode & 0o170000 == 0o040000 => dirs.push(e),
            Ok(e) => files.push(e),
            Err(e) => error(e, 2),
        }
    }
    order(&mut files, false);
    order(&mut dirs, false);
    let mut column = None;
    let file_count = files.len();
    let file_size_width = size_width(&files);
    let mut names = Vec::new();
    for (index, e) in files.into_iter().enumerate() {
        if let Err(e) = render(&e, &mut out, &mut column, &mut names, index + 1 == file_count, file_size_width) {
            error(e, 1);
        }
    }
    let needs_stat = long || inode || matches!(sort_mode, "size" | "time");
    for root in dirs {
        let mut pending = vec![(root, 0)];
        let mut ancestors = Vec::new();
        while let Some((dir, depth)) = pending.pop() {
            let result = (|| -> Result<(), String> {
                budget.check_cancelled()?;
                let mut directory = resolve_operand(fs, budget, &dir.path, true)?;
                let physical = bytes_to_stream_string(&directory.canonical_path);
                directory.forget()?;
                ancestors.truncate(depth);
                if ancestors.contains(&physical) {
                    return Err(format!(
                        "ELOOP: too many symbolic links encountered '{}'",
                        dir.path
                    ));
                }
                if header {
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    display_name(&mut out, &dir.name);
                    out.push_str(":\n");
                }
                let mut entries = directory_entries(fs, budget, &dir.path).map_err(|e| {
                    if e.starts_with("EACCES:") {
                        format!("EACCES: permission denied, readdir '{}'", dir.path)
                    } else {
                        e
                    }
                })?;
                entries.sort_unstable_by(|a, b| a.name.cmp(&b.name));
                let mut entries: Vec<_> = entries.into_iter().map(|entry| {
                    let mode = match entry.kind {
                        VfsEntryKind::Directory => 0o040000,
                        VfsEntryKind::Symlink => 0o120000,
                        VfsEntryKind::File => 0o100000,
                        VfsEntryKind::Character => 0o020000,
                        VfsEntryKind::Fifo => 0o010000,
                        VfsEntryKind::Socket => 0o140000,
                    };
                    (bytes_to_stream_string(&entry.name), mode)
                }).collect();
                if show_dots {
                    for dot in [".", ".."] {
                        let pos = entries
                            .iter()
                            .position(|(n, _)| n.as_str() > dot)
                            .unwrap_or(entries.len());
                        entries.insert(pos, (dot.into(), 0o040000));
                    }
                }
                entries.retain(|(n, _)| {
                    (show_all || !n.starts_with('.'))
                        && !(ignore_backups && n.ends_with('~'))
                        && (show_all || !hide_patterns.iter().any(|pattern| {
                            crate::shell::expand::glob_match_full(pattern, n, false, false)
                        }))
                        && !ignore_patterns.iter().any(|pattern| {
                            // GNU fnmatch's FNM_PERIOD requires an explicit leading dot.
                            (!n.starts_with('.')
                                || pattern.starts_with('.')
                                || pattern.starts_with("\\."))
                                && crate::shell::expand::glob_match_full(pattern, n, false, false)
                        })
                });
                let mut children = Vec::with_capacity(entries.len());
                let base = normalize_posix_path(&dir.path);
                for (name, mode) in entries {
                    let path = match name.as_str() {
                        "." => base.clone(),
                        ".." => crate::vfs::dirname_posix_path(&base),
                        _ => child_disp_path(&base, &name),
                    };
                    if needs_stat
                        || follow && mode == 0o120000 && (recursive || indicator != "none")
                        || indicator == "classify" && mode == 0o100000
                    {
                        match inspect(path.clone(), name.clone(), false) {
                            Ok(child) => {
                                children.push(child);
                                continue;
                            }
                            Err(e) => {
                                budget.check_cancelled()?;
                                error(e, 1);
                            }
                        }
                    }
                    // Keep the name and type supplied by readdir when metadata fails.
                    children.push(Entry { name, path, mode, stat: None, time: 0.0 });
                }
                order(&mut children, true);
                let child_size_width = size_width(&children);
                let mut column = None;
                let mut names = Vec::new();
                for (index, child) in children.iter().enumerate() {
                    if let Err(e) = render(child, &mut out, &mut column, &mut names, index + 1 == children.len(), child_size_width) {
                        budget.check_cancelled()?;
                        error(e, 1);
                    }
                }
                if recursive {
                    ancestors.push(physical);
                    for mut child in children.into_iter().rev() {
                        if child.mode & 0o170000 == 0o040000
                            && child.name != "."
                            && child.name != ".."
                        {
                            child.name = child_disp_path(&dir.name, &child.name);
                            pending.push((child, depth + 1));
                        }
                    }
                }
                Ok(())
            })();
            if let Err(e) = result {
                error(e, 1);
                if budget.check_cancelled().is_err() {
                    break;
                }
            }
        }
    }
    BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code: code,
    }
}

fn render_ls_rows(
    names: &[String], out: &mut String, width: usize, tabsize: usize, terminator: char,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    if names.is_empty() { return Ok(()); }
    // One cell per name, two between columns, and one spare terminal cell.
    // Width zero and huge widths still allocate only from the entry count.
    let mut columns = if width == 0 { names.len() } else { names.len().min((width / 3).max(1)) };
    let memory = budget.alloc_guard.scope();
    memory.reserve(columns.saturating_mul(std::mem::size_of::<usize>()))
        .map_err(|e| budget.record_exceeded(e))?;
    let mut widths = vec![0usize; columns];
    let display_width = |name: &str, start: usize| {
        name.chars().fold(start, |cell, ch| {
            cell.saturating_add(if ch == '\t' && tabsize > 0 {
                tabsize - cell % tabsize
            } else {
                super::coreutils::fold_char_width(ch as u32)
            })
        }).saturating_sub(start)
    };
    loop {
        widths.fill(0);
        let mut total = 0usize;
        for (column, maximum) in widths.iter_mut().enumerate() {
            for name in names.iter().skip(column).step_by(columns) {
                budget.tick_loop()?;
                *maximum = (*maximum).max(display_width(name, total));
            }
            total = total.saturating_add(*maximum).saturating_add(2);
        }
        // GNU wraps an exact-width row rather than filling the final cell.
        if width == 0 || columns == 1 || total.saturating_sub(2) < width { break; }
        columns -= 1;
        widths.truncate(columns);
    }
    for row in names.chunks(columns) {
        let mut cell = 0usize;
        for (column, name) in row.iter().enumerate() {
            budget.tick_loop()?;
            let target = cell.saturating_add(widths[column]).saturating_add(2);
            cell = cell.saturating_add(display_width(name, cell));
            let mut tabs = 0usize;
            let spaces = if column + 1 < row.len() {
                // GNU emits tabs only when the remaining tab stops save bytes.
                while tabsize > 0 && target - cell > 1 && target / tabsize > (cell + 1) / tabsize {
                    budget.tick_loop()?;
                    tabs += 1;
                    cell += tabsize - cell % tabsize;
                }
                target - cell
            } else { 0 };
            let padding = tabs.saturating_add(spaces);
            let needed = out.len().saturating_add(name.len()).saturating_add(padding).saturating_add(1);
            if needed > budget.remaining_output_bytes() {
                return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxOutputBytes", budget.limits.max_output_bytes,
                )));
            }
            memory.reserve(name.len().saturating_add(padding).saturating_add(1))
                .map_err(|e| budget.record_exceeded(e))?;
            out.push_str(name);
            out.extend(std::iter::repeat_n('\t', tabs));
            out.extend(std::iter::repeat_n(' ', spaces));
            cell = target;
        }
        out.push(terminator);
    }
    Ok(())
}

fn cmd_mkdir(
    args: &[String],
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    let mut recursive = false;
    let mut verbose = false;
    let mut mode_spec: Option<String> = None;
    let mut operands: Vec<String> = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if ended {
            operands.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if a == "--parents" {
            recursive = true;
            i += 1;
        } else if a == "--verbose" {
            verbose = true;
            i += 1;
        } else if let Some(m) = a.strip_prefix("--mode=") {
            mode_spec = Some(m.to_string());
            i += 1;
        } else if (a == "-m" || a == "--mode") && i + 1 < args.len() {
            mode_spec = Some(args[i + 1].clone());
            i += 2;
        } else if a.starts_with('-') && !a.starts_with("--") && a.len() > 1 {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut j = 0usize;
            while j < chars.len() {
                match chars[j] {
                    'p' => recursive = true,
                    'v' => verbose = true,
                    'm' => {
                        let rest: String = chars[j + 1..].iter().collect();
                        if !rest.is_empty() {
                            mode_spec = Some(rest);
                        } else if i + 1 < args.len() {
                            i += 1;
                            mode_spec = Some(args[i].clone());
                        } else {
                            return err_out("mkdir: option requires an argument -- 'm'\n", 2);
                        }
                        break;
                    }
                    ch => return err_out(&format!("mkdir: invalid option -- '{ch}'\n"), 2),
                }
                j += 1;
            }
            i += 1;
        } else if a.starts_with("--") {
            return err_out(&format!("mkdir: unrecognized option '{a}'\n"), 2);
        } else {
            operands.push(a.clone());
            i += 1;
        }
    }
    if operands.is_empty() {
        return err_out("mkdir: missing operand\n", 2);
    }
    let umask_val = env
        .get("\0umask")
        .and_then(|s| u32::from_str_radix(s, 8).ok())
        .unwrap_or(0o022);
    let default_mode = (0o777 & !umask_val) & 0o777;
    let explicit_mode = match mode_spec {
        Some(ref spec) => {
            match eval_chmod_mode_checked(spec, default_mode, true, Some(umask_val)) {
                Ok((m, _)) => Some(m),
                Err(msg) => return err_out(&format!("mkdir: {msg}\n"), 2),
            }
        }
        None => None,
    };

    let mut create = |operand: &str, preflight: bool| -> Result<(), String> {
        let path = command_operand(cwd, operand)?;
        let existing = match operand_stat(fs, budget, &path, recursive) {
            Ok(stat) => Some(stat),
            Err(error) if error.starts_with("ENOENT:") => None,
            Err(error) => return Err(copy_error(&error, "mkdir", &path)),
        };
        if let Some(stat) = &existing {
            if !recursive || stat.metadata.kind != VfsEntryKind::Directory {
                return Err(format!("EEXIST: file already exists, mkdir '{path}'"));
            }
            if !stat.implicit_directory { return Ok(()); }
        }
        // The first existing parent owns newly created directories. Keep a
        // missing mode distinct from an explicit mode, including zero.
        let parent = path.trim_end_matches('/').rsplit_once('/').map_or("/", |(p, _)| if p.is_empty() { "/" } else { p });
        let mut ancestor = parent;
        let permissions = loop {
            match operand_stat(fs, budget, ancestor, true) {
                Ok(stat) if stat.metadata.kind == VfsEntryKind::Directory => break stat.permissions,
                Ok(_) => return Err(format!("ENOTDIR: not a directory, mkdir '{path}'")),
                Err(error) if recursive && error.starts_with("ENOENT:") && ancestor != "/" => {
                    ancestor = ancestor.trim_end_matches('/').rsplit_once('/').map_or("/", |(p, _)| if p.is_empty() { "/" } else { p });
                }
                Err(error) if error.starts_with("ENOENT:") => return Err(copy_error(&error, "mkdir", &path)),
                Err(error) => return Err(copy_error(&error, "lstat", ancestor)),
            }
        };
        if !permissions && (explicit_mode.is_some() || default_mode != 0o755) {
            return Err(format!("ENOTSUP: creation permissions unavailable, mkdir '{path}'"));
        }
        if preflight {return Ok(());}
        let mkdir = |p: &str, parents, mode| {
            run_fuse_future(mkdir_fuse_path(fs, &stream_string_to_bytes(p), &FuseMkdirPathOptions {
                resolution: budget.fuse_path_options(p)?,
                recursive: parents,
                mode,
            }))
        };
        let parent_mode = permissions.then_some(default_mode | 0o300);
        if recursive && existing.is_none() {
            if verbose {
                let trimmed = operand.trim_end_matches('/');
                for (index, _) in trimmed.match_indices('/') {
                    if index == 0 || trimmed.as_bytes()[index - 1] == b'/' { continue; }
                    let display = &operand[..index];
                    let prefix = absolute_operand(cwd, display);
                    match mkdir(&prefix, true, parent_mode) {
                        Ok(Some(_)) => stdout.push_str(&format!("mkdir: created directory {}\n", display_operand(display))),
                        Ok(None) => {}
                        Err(error) => {
                            if error.starts_with("EEXIST:") && operand_stat(fs, budget, &prefix, true)
                                .is_ok_and(|stat| stat.metadata.kind != VfsEntryKind::Directory) {
                                return Err(format!("ENOTDIR: not a directory, mkdir '{path}'"));
                            }
                            return Err(copy_error(&error, "mkdir", &path));
                        }
                    }
                }
            } else if explicit_mode.is_some() || umask_val & 0o300 != 0 {
                mkdir(parent, true, parent_mode).map_err(|error| copy_error(&error, "mkdir", &path))?;
            }
        }
        let created = mkdir(&path, recursive, explicit_mode.or(permissions.then_some(default_mode)))
            .map_err(|error| copy_error(&error, "mkdir", &path))?;
        if verbose && (!recursive || created.is_some()) {
            stdout.push_str(&format!("mkdir: created directory {}\n", display_operand(operand)));
        }
        Ok(())
    };
    for operand in &operands {
        if let Err(error) = create(operand, true)
            && (error.starts_with("ENOTSUP:") || error.starts_with("EROFS:") || error.starts_with("Execution aborted:") || error.starts_with("ECANCELED:"))
        { return err_out(&format!("mkdir: {error}\n"), 1); }
    }
    for a in &operands {
        if let Err(e) = create(a, false) {
            stderr.push_str(&format!("mkdir: {e}\n"));
            code = 1;
        }
    }
    BuiltinOutcome {
        stdout,
        stderr,
        exit_code: code,
    }
}

fn cmd_rmdir(
    args: &[String],
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    let mut parents = false;
    let mut verbose = false;
    let mut ignore_non_empty = false;
    let mut ended = false;
    let mut operands = Vec::new();
    for a in args {
        if ended {
            operands.push(a.clone());
            continue;
        }
        if a == "--" {
            ended = true;
            continue;
        }
        if a == "--parents" {
            parents = true;
        } else if a == "--verbose" {
            verbose = true;
        } else if a == "--ignore-fail-on-non-empty" {
            ignore_non_empty = true;
        } else if a.starts_with('-') && !a.starts_with("--") && a.len() > 1 {
            for ch in a[1..].chars() {
                match ch {
                    'p' => parents = true,
                    'v' => verbose = true,
                    _ => return err_out(&format!("rmdir: invalid option -- '{ch}'\n"), 2),
                }
            }
        } else if a.starts_with("--") {
            return err_out(&format!("rmdir: unrecognized option '{a}'\n"), 2);
        } else {
            operands.push(a.clone());
        }
    }
    if operands.is_empty() {
        return err_out("rmdir: missing operand\n", 2);
    }
    let parent = |s: &str| {
        let stripped = s.trim_end_matches('/');
        match stripped.rfind('/') {
            Some(0) => "/".to_owned(),
            Some(1) if s.starts_with("//") => "//".to_owned(),
            Some(i) => s[..i].to_owned(),
            None if s.starts_with('/') => "/".to_owned(),
            None => ".".to_owned(),
        }
    };
    let mut visit = |operand: &str, preflight: bool| -> Result<(), String> {
        let mut path = command_operand(cwd, operand)?;
        let stop = if operand.starts_with('/') {
            "/".into()
        } else {
            parent(&absolute_operand(
                cwd,
                operand
                    .split('/')
                    .find(|p| !p.is_empty() && *p != ".")
                    .unwrap_or(operand),
            ))
        };
        let mut display = operand.to_owned();
        loop {
            if !preflight && path == "/" {
                return Err("EBUSY: resource busy or locked '/'".into());
            }
            let options = budget.fuse_path_options(&path)?;
            let mut authority = resolve_fuse_parent(fs, &stream_string_to_bytes(&path), &options)
                .map_err(|error| copy_error(&error, "rmdir", &path))?;
            let result = (|| {
                let entry = fs.lookup(authority.path.entry.ino, &authority.name, &options.operation)?;
                let directory = entry.stat.metadata.kind == VfsEntryKind::Directory;
                fs.forget(entry.ino, 1)?;
                if !directory { return Err("ENOTDIR: not a directory".into()); }
                if authority.path.entry.stat.snapshot_rmdir {
                    return Err("ENOTSUP: operation not supported".into());
                }
                if preflight { return Ok(()); }
                run_fuse_future(fs.rmdir(
                    authority.path.entry.ino,
                    &authority.name,
                    &FuseRemoveOptions {
                        mutation: FuseMutationOptions { operation: options.operation, ..Default::default() },
                        ..Default::default()
                    },
                )).map(|_| ())
            })();
            if let Err(error) = combine_cleanup(result, authority.path.forget()) {
                if ignore_non_empty && error.starts_with("ENOTEMPTY:") {
                    return Ok(());
                }
                return Err(copy_error(&error, "rmdir", &path));
            }
            if !preflight {
                if verbose {
                    stdout.push_str(&format!(
                        "rmdir: removing directory, {}\n",
                        display_operand(&display)
                    ));
                }
            }
            if !parents {
                return Ok(());
            }
            path = parent(&path);
            if path == "/" || path == stop {
                return Ok(());
            }
            display = parent(&display);
        }
    };
    for a in &operands {
        if let Err(e) = visit(a, true)
            && (e.starts_with("ENOTSUP:")
                || e.starts_with("ENOTEMPTY:")
                || e.starts_with("EROFS:")
                || e.starts_with("Execution aborted:"))
        {
            return err_out(&format!("rmdir: {e}\n"), 1);
        }
    }
    for a in &operands {
        if let Err(e) = visit(a, false) {
            stderr.push_str(&format!("rmdir: {e}\n"));
            code = 1;
        }
    }
    BuiltinOutcome {
        stdout,
        stderr,
        exit_code: code,
    }
}

// A prompt owns each chunk it pulls. Further prompts share the remaining lines
// in that chunk; a command following this one starts at the next chunk.
struct PromptAnswers<'a> {
    input: Option<CommandInput<'a>>,
    chunk: Vec<u8>,
    pos: usize,
}

impl<'a> PromptAnswers<'a> {
    fn new(input: CommandInput<'a>) -> Self {
        Self {
            input: Some(input),
            chunk: Vec::new(),
            pos: 0,
        }
    }

    fn yes(&mut self, trim: bool) -> Result<bool, String> {
        let mut line = Vec::new();
        loop {
            let rest = &self.chunk[self.pos..];
            if let Some(end) = rest.iter().position(|&b| b == b'\n') {
                line.extend_from_slice(&rest[..end]);
                self.pos += end + 1;
                break;
            }
            line.extend_from_slice(rest);
            self.chunk.clear();
            self.pos = 0;
            let Some(input) = self.input.take() else {
                break;
            };
            if let Some(source) = input.file {
                source.read(input.text, usize::MAX, |chunk, _| {
                    self.chunk.extend_from_slice(chunk);
                    Ok((false, chunk.len()))
                })?;
                if !self.chunk.is_empty() {
                    self.input = Some(input);
                }
            } else {
                self.chunk = crate::vfs::stream_string_to_bytes(input.text);
                input.text.clear();
            }
        }
        if trim {
            Ok(String::from_utf8_lossy(&line)
                .trim_start_matches(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}')
                .starts_with(['y', 'Y']))
        } else {
            Ok(matches!(line.first(), Some(b'y' | b'Y')))
        }
    }
}

mod cp;
mod rm;
use rm::cmd_rm;


fn source_observations(
    fs: &dyn FuseFileSystem,
    entry: &FuseEntryBinding,
    ancestors: &[crate::vfs::fuse::FuseAncestorBinding],
    local_ancestors: &mut Vec<crate::vfs::fuse::FuseAncestorBinding>,
) -> Result<Vec<crate::vfs::fuse::FuseAtomicObservation>, String> {
    let mut observations = vec![fs.observe(crate::vfs::fuse::FuseAtomicCondition::Entry(entry))?];
    for ancestor in ancestors {
        match fs.observe(crate::vfs::fuse::FuseAtomicCondition::Ancestor(ancestor)) {
            Ok(observation) => observations.push(observation),
            // Mount routing validates immutable mount boundaries on the operation
            // itself. A mutable cross-storage ancestor must have an observation.
            Err(error) if error.starts_with("EXDEV:") => local_ancestors.push(ancestor.clone()),
            Err(error) => return Err(error),
        }
    }
    Ok(observations)
}

fn copy_error(error: &str, op: &str, path: &str) -> String {
    if error.starts_with("ENAMETOOLONG: name too long, resolve '")
        || error
            .split_once(", ")
            .is_some_and(|(_, at)| at.starts_with("realpath '") || at.starts_with("overlay '"))
    {
        return error.to_owned();
    }
    let reason = if error.starts_with("ENOENT:") || error.ends_with("(os error 2)") {
        "ENOENT: no such file or directory"
    } else if error.starts_with("EISDIR:") {
        "EISDIR: illegal operation on a directory"
    } else if error.starts_with("ENOTDIR:") {
        "ENOTDIR: not a directory"
    } else if error.starts_with("EACCES:") {
        "EACCES: permission denied"
    } else if error.starts_with("ELOOP:") {
        return format!("ELOOP: too many symbolic links encountered '{path}'");
    } else {
        error.split_once(", ").map_or(error, |(reason, _)| reason)
    };
    format!("{reason}, {op} '{path}'")
}

fn hard_link_error(error: &str, source: &str, destination: &str) -> String {
    if error.ends_with(&format!(", link '{source}' -> '{destination}'")) {
        return error.to_owned();
    }
    if error.starts_with("EPERM:") {
        format!("EPERM: operation not permitted, link '{source}' -> '{destination}'")
    } else if error.starts_with("EBUSY:") {
        format!("{error} '{source}'")
    } else if error.starts_with("ENOENT:") || error.starts_with("EACCES:") {
        copy_error(error, "link", destination)
    } else {
        format!("{error}, link '{source}' -> '{destination}'")
    }
}

fn display_operand(path: &str) -> String {
    let mut out = String::from("'");
    write_display_name(&mut out, path, false);
    out.push('\'');
    out
}

pub(super) fn shell_quoted_operand(path: &str) -> String {
    if path.contains('\'')
        && path
            .bytes()
            .all(|b| (32..127).contains(&b) && !matches!(b, b'$' | 96 | b'\\' | b'"'))
    {
        return format!("\"{path}\"");
    }
    let mut out = String::from("'");
    let mut escaped = false;
    for b in crate::vfs::host_text(path).bytes() {
        let special = !(32..127).contains(&b);
        if special != escaped {
            if special {
                out.push_str("'$'");
            } else if b != b'\'' {
                out.push_str("''");
            }
            escaped = special;
        }
        match b {
            7 => out.push_str("\\a"),
            8 => out.push_str("\\b"),
            9 => out.push_str("\\t"),
            10 => out.push_str("\\n"),
            11 => out.push_str("\\v"),
            12 => out.push_str("\\f"),
            13 => out.push_str("\\r"),
            b'\'' => out.push_str("'\\''"),
            32..=126 => out.push(char::from(b)),
            _ => out.push_str(&format!("\\{b:03o}")),
        }
    }
    out.push('\'');
    out
}


mod mv;
use mv::cmd_mv;

#[cfg(test)]
mod touch_clock_tests;

fn cmd_touch(
    args: &[String],
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    now_ms: f64,
) -> BuiltinOutcome {
    let timezone = env.get("TZ").map(String::as_str).unwrap_or("UTC");
    let mut no_create = false;
    let mut follow = true;
    let mut only_atime = false;
    let mut only_mtime = false;
    let mut has_r = false;
    let mut date = None;
    let mut has_t = false;
    let mut ref_file: Option<String> = None;
    let mut ref_mtime: Option<i128> = None;
    let mut ref_atime: Option<i128> = None;
    let mut operands: Vec<String> = Vec::new();
    let mut ended = false;
    let umask_val = env
        .get("\0umask")
        .and_then(|s| u32::from_str_radix(s, 8).ok())
        .unwrap_or(0o022);
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if ended {
            operands.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if a.starts_with("--") {
            let (name, inline) = a.split_once('=').map_or((a.as_str(), None), |(name, value)| (name, Some(value)));
            let options = [
                "--date", "--reference", "--time", "--no-create", "--no-dereference",
                "--help", "--version",
            ];
            let option = if options.contains(&name) {
                name
            } else {
                let matches: Vec<_> = options.into_iter().filter(|option| option.starts_with(name)).collect();
                match matches.as_slice() {
                    [option] => *option,
                    [] => return err_out(&format!("touch: unrecognized option '{a}'\n"), 2),
                    _ => return err_out(&format!("touch: option '{a}' is ambiguous; possibilities: '{}'\n", matches.join("' '")), 2),
                }
            };
            if matches!(option, "--date" | "--reference" | "--time") {
                let value = match inline {
                    Some(value) => value,
                    None => {
                        i += 1;
                        let Some(value) = args.get(i) else {
                            return err_out(&format!("touch: option '{name}' requires an argument\n"), 2);
                        };
                        value
                    }
                };
                match option {
                    "--date" => date = Some(value.to_owned()),
                    "--reference" => {
                        has_r = true;
                        ref_file = Some(value.to_owned());
                    }
                    "--time" => match value {
                        "atime" | "access" | "use" => only_atime = true,
                        "mtime" | "modify" => only_mtime = true,
                        _ => return err_out(&format!("touch: invalid argument '{value}' for '--time'\n"), 2),
                    },
                    _ => unreachable!(),
                }
            } else {
                if inline.is_some() {
                    return err_out(&format!("touch: option '{name}' doesn't allow an argument\n"), 2);
                }
                match option {
                    "--no-create" => no_create = true,
                    "--no-dereference" => follow = false,
                    "--help" | "--version" => return crate::commands::coreutils::gnu_information_sync(
                        "touch", &[option.to_owned()], false,
                    ).expect("touch supports information options"),
                    _ => unreachable!(),
                }
            }
            i += 1;
            continue;
        }
        if a.starts_with('-') && a.len() > 1 {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut j = 0usize;
            while j < chars.len() {
                match chars[j] {
                    'c' => no_create = true,
                    'a' => only_atime = true,
                    'm' => only_mtime = true,
                    'f' => {}
                    'h' => follow = false,
                    'r' => {
                        has_r = true;
                        let rest: String = chars[j + 1..].iter().collect();
                        if !rest.is_empty() {
                            ref_file = Some(rest);
                        } else if i + 1 < args.len() {
                            i += 1;
                            ref_file = Some(args[i].clone());
                        } else {
                            return err_out("touch: option requires an argument -- 'r'\n", 2);
                        }
                        break;
                    }
                    'd' => {
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return err_out("touch: option requires an argument -- 'd'\n", 2);
                        };
                        date = Some(val);
                        break;
                    }
                    't' => {
                        has_t = true;
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return err_out("touch: option requires an argument -- 't'\n", 2);
                        };
                        let Some(ts) = parse_touch_stamp_checked(&val, timezone, (now_ms / 1000.0).floor() as i64) else {
                            return err_out(&format!("touch: invalid date format '{val}'\n"), 1);
                        };
                        ref_mtime = Some(ts);
                        ref_atime = ref_mtime;
                        break;
                    }
                    ch => return err_out(&format!("touch: invalid option -- '{ch}'\n"), 2),
                }
                j += 1;
            }
            i += 1;
            continue;
        }
        operands.push(a.clone());
        i += 1;
    }
    if operands.is_empty() {
        return err_out("touch: missing operand\n", 2);
    }
    if has_t && (date.is_some() || has_r) {
        return err_out("touch: cannot specify times from more than one source\n", 1);
    }
    if let Some(ref rf) = ref_file {
        let rp = match command_operand(cwd, rf) {
            Ok(p) => p,
            Err(e) => return err_out(&format!("touch: {e}\n"), 1),
        };
        let syscall = if follow { "stat" } else { "lstat" };
        match operand_stat(fs, budget, &rp, follow) {
            Ok(st) => {
                ref_mtime = st.mtime_ns.or_else(|| milliseconds_to_nanoseconds(st.metadata.mtime_ms));
                ref_atime = st.atime_ns.or_else(|| milliseconds_to_nanoseconds(st.metadata.atime_ms));
            }
            Err(e) => {
                return err_out(&format!("touch: {}\n", copy_error(&e, syscall, &rp)), 1);
            }
        }
    }
    let now = milliseconds_to_nanoseconds(now_ms);
    if let Some(date) = date.as_deref() {
        let parse = |base: Option<i128>| {
            parse_touch_date_checked(date, timezone, if has_r { base? } else { now? })
        };
        let (Some(atime), Some(mtime)) = (parse(ref_atime), parse(ref_mtime)) else {
            return err_out(&format!("touch: unsupported or invalid date: {date}\n"), 1);
        };
        ref_atime = Some(atime);
        ref_mtime = Some(mtime);
    }
    let touch_a = !only_mtime || only_atime;
    let touch_m = !only_atime || only_mtime;
    if !follow {
        for a in &operands {
            let Ok(path) = command_operand(cwd, a) else {
                continue;
            };
            if operand_stat(fs, budget, &path, false)
                .is_ok_and(|st| st.metadata.kind == VfsEntryKind::Symlink)
            {
                return err_out(
                    &format!(
                        "touch: ENOTSUP: symlink timestamps are unavailable, touch '{path}'\n"
                    ),
                    1,
                );
            }
        }
    }
    let syscall = if follow { "stat" } else { "lstat" };
    let touch = |operand: &str| -> Result<(), String> {
        let path = command_operand(cwd, operand)?;
        let mut options = budget.fuse_path_options(&path)?;
        options.follow_final = follow;
        let changes = FuseAttributes {
            atime_ns: if touch_a { ref_atime.or(now) } else { None },
            mtime_ns: if touch_m { ref_mtime.or(now) } else { None },
            ..Default::default()
        };
        let apply = |ino, fh| {
            run_fuse_future(fs.setattr(ino, &changes, fh, &FuseSetattrOptions {
                mutation: FuseMutationOptions { operation: options.operation.clone(), ..Default::default() },
                ..Default::default()
            })).map(|_| ()).map_err(|error| copy_error(&error, "utimes", &path))
        };
        match resolve_fuse_path(fs, &stream_string_to_bytes(&path), &options) {
            Ok(mut target) => {
                let result = if !follow && target.entry.stat.metadata.kind == VfsEntryKind::Symlink {
                    Err(format!("ENOTSUP: symlink timestamps are unavailable, touch '{path}'"))
                } else { apply(target.entry.ino, None) };
                combine_cleanup(result, target.forget())
            }
            Err(error) if error.starts_with("ENOENT:") && no_create => Ok(()),
            Err(error) if error.starts_with("ENOENT:") && follow => {
                let mut file = run_fuse_future(open_fuse_output(fs, &stream_string_to_bytes(&path), &OpenFuseOutputOptions {
                    resolution: options.clone(),
                    flag: FuseCreateFlag::Append,
                    mode: Some(0o666 & !umask_val),
                    ..Default::default()
                })).map_err(|error| copy_error(&error, "writeFile", &path))?;
                let result = if file.creation == FuseCreation::Created && !has_r && !has_t && date.is_none() {
                    Ok(())
                } else {
                    apply(file.path.entry.ino, Some(file.fh))
                };
                combine_cleanup(result, file.release(&Default::default()))
            }
            Err(error) => Err(copy_error(&error, syscall, &path)),
        }
    };
    let mut result = ok_out("");
    for operand in &operands {
        if let Err(e) = touch(operand) {
            result.exit_code = 1;
            result.stderr.push_str(&format!("touch: {e}\n"));
        }
    }
    result
}

fn civil_to_epoch_days(year: i64, month: i64, day: i64) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m_adj = month + if month > 2 { -3 } else { 9 };
    let doy = (153 * m_adj + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

fn parse_touch_stamp_checked(s: &str, timezone: &str, now: i64) -> Option<i128> {
    let (main_part, sec_frac) = match s.split_once('.') {
        Some((m, f)) => {
            if f.len() != 2 || !f.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            (m, f)
        }
        None => (s, ""),
    };
    if !main_part.chars().all(|c| c.is_ascii_digit())
        || (main_part.len() != 12 && main_part.len() != 10 && main_part.len() != 8)
    {
        return None;
    }
    let (y, rest) = if main_part.len() == 12 {
        (main_part[0..4].parse::<i64>().ok()?, &main_part[4..])
    } else if main_part.len() == 10 {
        let yy = main_part[0..2].parse::<i64>().ok()?;
        let year = if yy >= 69 { 1900 + yy } else { 2000 + yy };
        (year, &main_part[2..])
    } else {
        let offset = super::coreutils::parse_tz_spec(Some(timezone), false, now).0;
        let year = epoch_days_to_civil((now + offset).div_euclid(86400)).0;
        (year, main_part)
    };
    let m = rest[0..2].parse::<i64>().ok()?;
    let d = rest[2..4].parse::<i64>().ok()?;
    let hh = rest[4..6].parse::<i64>().ok()?;
    let mm = rest[6..8].parse::<i64>().ok()?;
    let ss = if sec_frac.is_empty() {
        0
    } else {
        sec_frac.parse::<i64>().ok()?
    };
    if !(1..=12).contains(&m)
        || !(1..=31).contains(&d)
        || !(0..=23).contains(&hh)
        || !(0..=59).contains(&mm)
        || !(0..=60).contains(&ss)
    {
        return None;
    }
    let days = civil_to_epoch_days(y, m, d);
    if epoch_days_to_civil(days) != (y, m, d) {
        return None;
    }
    let secs = days * 86400 + hh * 3600 + mm * 60 + ss;
    Some(i128::from(touch_local_to_epoch(secs, timezone)) * 1_000_000_000)
}

fn parse_touch_date_checked(s: &str, timezone: &str, base: i128) -> Option<i128> {
    let trimmed = s.trim();
    let base = (
        i64::try_from(base.div_euclid(1_000_000_000)).ok()?,
        base.rem_euclid(1_000_000_000) as u32,
    );
    if let Some(st) = parse_touch_stamp_checked(trimmed, timezone, base.0) {
        return Some(st);
    }
    let (seconds, nanos) = super::coreutils::parse_date_spec_full(trimmed, Some(timezone), base).ok()?;
    Some(i128::from(seconds) * 1_000_000_000 + i128::from(nanos))
}

fn touch_local_to_epoch(wall: i64, timezone: &str) -> i64 {
    let offset = super::coreutils::parse_tz_spec(Some(timezone), false, wall).0;
    // Resolve the offset at the resulting instant, which can cross a DST boundary.
    let offset = super::coreutils::parse_tz_spec(Some(timezone), false, wall - offset).0;
    wall - offset
}

fn cmd_ln(
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut force = false;
    let mut interactive = false;
    let mut logical = false;
    let mut symbolic = false;
    let mut relative = false;
    let mut no_deref = false;
    let mut no_target_dir = false;
    let mut target_dir: Option<String> = None;
    let mut verbose = false;
    let mut backup_flag = false;
    let default_control = env
        .get("VERSION_CONTROL")
        .map(String::as_str)
        .filter(|s| !s.is_empty())
        .unwrap_or("existing");
    let mut backup_control = None;
    let mut backup_suffix = env
        .get("SIMPLE_BACKUP_SUFFIX")
        .map(String::as_str)
        .unwrap_or("~");
    let mut operands = Vec::new();
    let mut arguments = args.iter();
    while let Some(arg) = arguments.next() {
        if arg == "--" {
            operands.extend(arguments.cloned());
            break;
        }
        if arg == "-" || !arg.starts_with('-') {
            operands.push(arg.clone());
            continue;
        }
        let (flags, long, inline) = if let Some(option) = arg.strip_prefix("--") {
            let (name, inline) = option
                .split_once('=')
                .map_or((option, None), |(name, v)| (name, Some(v)));
            let flag = match name {
                "backup" => {
                    backup_control = Some(inline.unwrap_or(default_control));
                    continue;
                }
                "force" => "f",
                "interactive" => "i",
                "logical" => "L",
                "physical" => "P",
                "symbolic" => "s",
                "relative" => "r",
                "no-dereference" => "n",
                "no-target-directory" => "T",
                "verbose" => "v",
                "suffix" => "S",
                "target-directory" => "t",
                _ => return err_out(&format!("ln: unrecognized option '{arg}'\n"), 2),
            };
            if inline.is_some() && !matches!(flag, "S" | "t") {
                return err_out(
                    &format!("ln: option '--{name}' does not take an argument\n"),
                    2,
                );
            }
            (flag, Some(name), inline)
        } else {
            (&arg[1..], None, None)
        };
        let mut chars = flags.chars();
        while let Some(flag) = chars.next() {
            match flag {
                'f' => {
                    force = true;
                    interactive = false;
                }
                'i' => {
                    interactive = true;
                    force = false;
                }
                'L' => logical = true,
                'P' => logical = false,
                's' => symbolic = true,
                'r' => relative = true,
                'n' => no_deref = true,
                'T' => no_target_dir = true,
                'v' => verbose = true,
                'b' => backup_flag = true,
                'S' | 't' => {
                    let value = inline
                        .or_else(|| (!chars.as_str().is_empty()).then_some(chars.as_str()))
                        .or_else(|| arguments.next().map(String::as_str));
                    let Some(value) = value else {
                        let message = match long {
                            Some(name) => format!("ln: option '--{name}' requires an argument\n"),
                            None => format!("ln: option requires an argument -- '{flag}'\n"),
                        };
                        return err_out(&message, 2);
                    };
                    if flag == 't' {
                        if target_dir.is_some() {
                            return err_out("ln: multiple target directories specified\n", 1);
                        }
                        target_dir = Some(value.to_owned());
                    } else {
                        backup_suffix = value;
                        backup_flag = true;
                    }
                    break;
                }
                _ => return err_out(&format!("ln: invalid option -- '{flag}'\n"), 2),
            }
        }
    }
    if relative && !symbolic {
        return err_out("ln: cannot do --relative without --symbolic\n", 2);
    }
    if target_dir.is_some() && no_target_dir {
        return err_out(
            "ln: cannot combine --target-directory and --no-target-directory\n",
            2,
        );
    }
    let backup_mode =
        match parse_backup_control(backup_control.or(backup_flag.then_some(default_control))) {
            Ok(mode) => mode,
            Err(e) => return err_out(&format!("ln: {e}\n"), 2),
        };
    if operands.is_empty() || no_target_dir && operands.len() < 2 {
        return err_out("ln: missing operand\n", 2);
    }
    if no_target_dir && operands.len() > 2 {
        return err_out(&format!("ln: extra operand '{}'\n", operands[2]), 2);
    }
    let eff_operands: Vec<String> = if let Some(ref td) = target_dir {
        let mut v = operands;
        v.push(td.clone());
        v
    } else if operands.len() == 1 {
        vec![operands[0].clone(), ".".to_string()]
    } else {
        operands
    };
    let last_op = eff_operands.last().unwrap();
    let target_operand = match command_operand(cwd, last_op) {
        Ok(p) => p,
        Err(e) => return err_out(&format!("ln: {e}\n"), 1),
    };
    let follow_dir = target_dir.is_some() || !no_deref;
    let directory = if no_target_dir {
        false
    } else {
        let syscall = if follow_dir { "stat" } else { "lstat" };
        match operand_stat(fs, budget, &target_operand, follow_dir) {
            Ok(st) => st.metadata.kind == VfsEntryKind::Directory,
            Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => false,
            Err(e)
                if follow_dir
                    && (e.starts_with("ELOOP:") || e.starts_with("ENOTDIR:"))
                    && operand_stat(fs, budget, &target_operand, false)
                        .is_ok_and(|st| st.metadata.kind == VfsEntryKind::Symlink) =>
            {
                false
            }
            Err(e) => {
                return err_out(
                    &format!("ln: {}\n", copy_error(&e, syscall, &target_operand)),
                    1,
                );
            }
        }
    };
    if (target_dir.is_some() || eff_operands.len() > 2) && !directory {
        return err_out(
            &format!("ln: ENOTDIR: not a directory '{target_operand}'\n"),
            1,
        );
    }
    // Production joins a child to the directory operand before resolving that child.
    let destination_for = |source: &str| {
        if !directory {
            return target_operand.clone();
        }
        let name = source
            .trim_end_matches('/')
            .rsplit('/')
            .next()
            .unwrap_or("");
        let mut dst = normalize_posix_path(&child_disp_path(&target_operand, name));
        if name.is_empty() && target_operand.ends_with('/') && dst != "/" {
            dst.push('/');
        }
        dst
    };
    let sources = &eff_operands[..eff_operands.len()-1];
    for source in sources {
        let dst = destination_for(source);
        let preflight = (|| {
            let resolution = budget.fuse_path_options(&dst)?;
            if symbolic {
                match operand_stat(fs, budget, &dst, true) {
                    Ok(stat) if stat.metadata.kind == VfsEntryKind::Character => return Err("ENOTSUP: protected device".into()),
                    Err(error) if error.contains("Execution aborted:") || error.starts_with("ECANCELED:") => return Err(error),
                    _ => (),
                }
            }
            let mut target = resolve_fuse_parent(fs, &stream_string_to_bytes(&dst), &resolution)?;
            let checked = if symbolic {
                fs.access(target.path.entry.ino, 3, &crate::vfs::fuse::FuseAccessOptions { operation: resolution.operation.clone(), ..Default::default() })
            } else {
                (|| {
                    let path = command_operand(cwd, source)?;
                    let mut from = resolve_fuse_parent(fs, &stream_string_to_bytes(&path), &budget.fuse_path_options(&path)?)?;
                    let result = fs.check_link(from.path.entry.ino, &from.name, target.path.entry.ino, &target.name, &resolution.operation);
                    combine_cleanup(result, from.path.forget())
                })()
            };
            combine_cleanup(checked, target.path.forget())
        })();
        if let Err(error) = preflight {
            if error.starts_with("ENOTSUP:") || error.starts_with("EROFS:") || error.starts_with("EBUSY: protected device") {
                return err_out(&format!("ln: ENOTSUP: operation not supported, ln '{dst}'\n"), 1);
            }
            if error.contains("Execution aborted:") || error.starts_with("ECANCELED:") {
                return err_out(&format!("ln: {error}\n"), 1);
            }
        }
    }
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    let mut declined = false;
    let mut answers = PromptAnswers::new(stdin);

    for src_op in sources {
        let destination = destination_for(src_op);
        let display = if directory { child_disp_path(last_op, &basename_posix_path(src_op)) } else { last_op.clone() };
        let result = (|| {
            let mut resolution = budget.fuse_path_options(&destination)?;
            resolution.follow_final = false;
            let mut target = resolve_fuse_publication_target(fs, &stream_string_to_bytes(&destination), &resolution);
            let controls = &resolution.operation;
            let action = (|| {
                let existing = target.as_ref().ok().and_then(|t| t.entry.as_ref()).is_some();
                let replace = existing && (force || interactive || backup_mode != BackupMode::None);
                let operand = if !symbolic || replace {
                    command_operand(cwd, src_op)?
                } else if relative && src_op.is_empty() {
                    cwd.to_owned()
                } else { absolute_operand(cwd, src_op) };
                if symbolic && src_op.is_empty() && !relative {
                    return Err("ENOENT: no such file or directory, symlink ''".into());
                }
                let mut source = if symbolic && !replace { None } else {
                    let mut options = budget.fuse_path_options(&operand)?;
                    options.follow_final = !symbolic && logical;
                    let syscall = if logical { "realpath" } else if replace { "lstat" } else { "link" };
                    match resolve_fuse_publication_target(fs, &stream_string_to_bytes(&operand), &options) {
                        Ok(source) => Some(source),
                        Err(error) if symbolic && ["ENOENT:", "ENOTDIR:", "EACCES:", "ELOOP:", "EBUSY:"].iter().any(|code| error.starts_with(code)) => None,
                        Err(error) if error.starts_with("EBUSY:") => return Err(format!("EBUSY: resource busy or locked '{operand}'")),
                        Err(error) => return Err(copy_error(&error, syscall, &operand)),
                    }
                };
                let link = (|| {
                    let source_entry = source.as_ref().and_then(|s| s.entry.as_ref());
                    if !symbolic && source_entry.is_none() {
                        return Err(copy_error("ENOENT:", if logical { "realpath" } else if replace { "lstat" } else { "link" }, &operand));
                    }
                    let target = target.as_ref().map_err(|error| copy_error(error, if symbolic { "symlink" } else { "link" }, &destination))?;
                    if let Some(src) = &source && same_binding(fs, src, target, controls)? {
                        if !symbolic { return Err(format!("EEXIST: file already exists '{destination}'")); }
                        return Err(format!("EEXIST: source and destination are the same file '{destination}'"));
                    }
                    if let Some(old) = &target.entry {
                        if !replace { return Err(if symbolic {
                            format!("EEXIST: file already exists, symlink '{destination}'")
                        } else { format!("EEXIST: file already exists, link '{operand}' -> '{destination}'") }); }
                        if old.stat.metadata.kind == VfsEntryKind::Directory { return Err(format!("EISDIR: illegal operation on a directory '{destination}'")); }
                        if symbolic && backup_mode == BackupMode::None
                            && let Some(src) = source_entry
                            && mv::symlink_aliases_target(fs, budget, &operand, src, target)?
                        {
                            return Err(format!("EEXIST: source and destination are the same file '{destination}'"));
                        }
                        if interactive {
                            stderr.push_str(&format!("ln: replace {}? ", display_operand(&display)));
                            if !answers.yes(false)? { declined = true; return Ok(()); }
                        }
                    }
                    let stored = if relative {
                        let canonical = canonicalize_posix_path(&operand, 'm', false, fs, budget)?;
                        relative_posix_path(&crate::vfs::dirname_posix_path(&bytes_to_stream_string(&target.canonical_path)), &canonical)
                    } else { src_op.clone() };
                    let create = |slot: Option<&FusePublicationTarget<'_>>| -> Result<(), String> {
                        let expected = expected_revision(target.entry.as_ref())?;
                        let backup = slot.map(|slot| Ok::<_, String>(crate::vfs::fuse::FusePublicationBackup {
                            mutation: FuseMutationOptions { operation: controls.clone(), ancestors: parent_bindings(slot), ..Default::default() },
                            parent: slot.parent, name: slot.name.clone(), expected: expected_revision(slot.entry.as_ref())?, rename: true,
                        })).transpose()?;
                        let mutation = FuseMutationOptions { operation: controls.clone(), ancestors: if replace { parent_bindings(target) } else { &[] }, ..Default::default() };
                        let entry = if symbolic {
                            let text = stream_string_to_bytes(&stored);
                            if replace {
                                run_fuse_future(fs.publish_symlink(target.parent, &target.name, &text, &FusePublicationOptions {
                                    expected, mutation, backup, ..Default::default()
                                }))?
                            } else { run_fuse_future(fs.symlink(target.parent, &target.name, &text, &mutation))? }
                        } else {
                            run_fuse_future(fs.link(source_entry.unwrap().ino, target.parent, &target.name, &FuseLinkOptions {
                                expected: expected.map_or(FuseExpected::Absent, FuseExpected::Revision), mutation, backup,
                            })).map_err(|error| hard_link_error(&error, &operand, &destination))?
                        };
                        fs.forget(entry.ino, 1)
                    };
                    if replace && backup_mode != BackupMode::None {
                        let (path, numbered) = backup_path(&destination, backup_mode, backup_suffix, fs, budget)?;
                        with_publication_target(fs, budget, &path, false, |slot, _| {
                            if numbered && slot.entry.is_some() { return Err(format!("EEXIST: numbered backup already exists '{path}'")); }
                            if let Some(src) = &source && same_binding(fs, src, slot, controls)? {
                                return Err(format!("EINVAL: backup would overwrite source or destination '{path}'"));
                            }
                            if let (Some(src), Some(backup)) = (source_entry, &slot.entry) && !symbolic && fs.same_inode(src.ino, backup.ino, controls)? != Some(false) {
                                return Err(format!("EINVAL: backup would overwrite source '{path}'"));
                            }
                            if same_binding(fs, target, slot, controls)? || slot.entry.as_ref()
                                .map(|other| fs.same_inode(target.entry.as_ref().unwrap().ino, other.ino, controls))
                                .transpose()?.is_some_and(|same| same != Some(false)) {
                                return Err(format!("EEXIST: backup aliases the destination '{path}'"));
                            }
                            create(Some(slot))
                        })?;
                    } else { create(None)?; }
                    if verbose { stdout.push_str(&format!("{} {} {}\n", display_operand(&display), if symbolic { "->" } else { "=>" }, display_operand(&stored))); }
                    Ok(())
                })();
                combine_cleanup(link, source.as_mut().map_or(Ok(()), |s| s.forget()))
            })();
            combine_cleanup(action, target.as_mut().map_or(Ok(()), |t| t.forget()))
        })();
        if let Err(error) = result { stderr.push_str(&format!("ln: {error}\n")); code = 1; }
    }
    BuiltinOutcome {
        stdout,
        stderr,
        exit_code: if declined { 1 } else { code },
    }
}
fn cmd_readlink(args: &[String], cwd: &str, env: &BTreeMap<String, String>, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    let mut mode = 'L';
    let mut no_newline = false;
    let mut zero = false;
    let mut verbose_mode = "default";
    let mut ended = false;
    let mut targets = Vec::new();
    for a in args {
        if ended {
            targets.push(a.clone());
            continue;
        }
        if a == "--" {
            ended = true;
            continue;
        }
        match a.as_str() {
            "--canonicalize" => mode = 'f',
            s if s.starts_with("--canonicalize-e") && "--canonicalize-existing".starts_with(s) => mode = 'e',
            s if s.starts_with("--canonicalize-m") && "--canonicalize-missing".starts_with(s) => mode = 'm',
            s if s.starts_with("--n") && "--no-newline".starts_with(s) => no_newline = true,
            s if s.starts_with("--z") && "--zero".starts_with(s) => zero = true,
            // Shorter prefixes also match --version.
            s if s.starts_with("--verb") && "--verbose".starts_with(s) => verbose_mode = "verbose",
            s if (s.starts_with("--q") && "--quiet".starts_with(s))
                || (s.starts_with("--s") && "--silent".starts_with(s)) => verbose_mode = "quiet",
            s if s.starts_with('-') && !s.starts_with("--") && s.len() > 1 => {
                for ch in s[1..].chars() {
                    match ch {
                        'f' => mode = 'f',
                        'e' => mode = 'e',
                        'm' => mode = 'm',
                        'n' => no_newline = true,
                        'z' => zero = true,
                        'v' => verbose_mode = "verbose",
                        'q' | 's' => verbose_mode = "quiet",
                        _ => {
                            return err_out(&format!("readlink: invalid option -- '{ch}'\n"), 1);
                        }
                    }
                }
            }
            s if s.starts_with("--") => {
                return err_out(&format!("readlink: unrecognized option '{s}'\n"), 1);
            }
            _ => {
                targets.push(a.clone());
                ended = env.contains_key("POSIXLY_CORRECT");
            }
        }
    }
    if targets.is_empty() {
        return err_out("readlink: missing operand\n", 1);
    }
    let mut out = String::new();
    let mut err_buf = String::new();
    if no_newline && targets.len() > 1 {
        err_buf.push_str("readlink: ignoring --no-newline with multiple arguments\n");
    }
    let mut exit_code = 0;
    let term = if no_newline && targets.len() == 1 {
        ""
    } else if zero {
        "\0"
    } else {
        "\n"
    };
    for target in &targets {
        if mode == 'L' {
            let result = (|| {
                let path = command_operand(cwd, target)?;
                read_link_operand(fs, budget, &path)
                    .map_err(|error| copy_error(&error, "readlink", &path))
            })();
            match result {
                Ok(t) => {
                    out.push_str(&t);
                    out.push_str(term);
                }
                Err(e) => {
                    if verbose_mode == "verbose" || env.contains_key("POSIXLY_CORRECT") {
                        err_buf.push_str(&format!("readlink: {e}\n"));
                    }
                    exit_code = 1;
                }
            }
        } else {
            let result = (|| {
                let raw = command_operand(cwd, target)?;
                canonicalize_posix_path(&raw, mode, false, fs, budget)
            })();
            match result {
                Ok(resolved) => {
                    out.push_str(&resolved);
                    out.push_str(term);
                }
                Err(msg) => {
                    if verbose_mode == "verbose" || env.contains_key("POSIXLY_CORRECT") {
                        err_buf.push_str(&format!("readlink: {msg}\n"));
                    }
                    exit_code = 1;
                }
            }
        }
    }
    BuiltinOutcome {
        stdout: out,
        stderr: err_buf,
        exit_code,
    }
}

pub(super) fn canonicalize_posix_path(
    raw: &str,
    mode: char,
    logical: bool,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<String, String> {
    enum Pending {
        Component(String),
        EndLink(String),
    }
    let memory = budget.alloc_guard.scope();
    let components = raw.split('/').filter(|s| !s.is_empty());
    memory.reserve(raw.len().saturating_add(
        components.clone().count().saturating_mul(2 * std::mem::size_of::<Pending>()),
    ))?;
    let mut expanding = std::collections::BTreeSet::new();
    let mut queue: VecDeque<Pending> = components
        .map(|s| Pending::Component(s.to_string()))
        .collect();
    let mut pending_components = queue.len();
    let mut cur = String::from("/");
    let mut hops = 0usize;
    while let Some(item) = queue.pop_front() {
        budget.tick_loop()?;
        let part = match item {
            Pending::Component(part) => part,
            Pending::EndLink(path) => {
                expanding.remove(&path);
                continue;
            }
        };
        pending_components -= 1;
        if part == "." {
            if mode != 'm' && (!optional_operand_stat(fs, budget, &cur, true)?.is_some() || !optional_operand_stat(fs, budget, &cur, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory)) {
                return Err(format!(
                    "ENOENT: no such file or directory, realpath '{raw}'"
                ));
            }
            continue;
        }
        if part == ".." {
            if mode != 'm' && (!optional_operand_stat(fs, budget, &cur, true)?.is_some() || !optional_operand_stat(fs, budget, &cur, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory)) {
                return Err(format!(
                    "ENOENT: no such file or directory, realpath '{raw}'"
                ));
            }
            cur = crate::vfs::dirname_posix_path(&cur);
            continue;
        }
        if mode != 'm' {
            if !optional_operand_stat(fs, budget, &cur, true)?.is_some() {
                return Err(format!(
                    "ENOENT: no such file or directory, realpath '{raw}'"
                ));
            }
            if !optional_operand_stat(fs, budget, &cur, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                return Err(format!("ENOTDIR: not a directory, realpath '{raw}'"));
            }
        }
        let next = if cur == "/" {
            format!("/{part}")
        } else {
            format!("{cur}/{part}")
        };
        let link = read_link_operand(fs, budget, &next);
        budget.check_cancelled()?;
        if let Ok(link_t) = link {
            if expanding.contains(&next) {
                if mode == 'm' {
                    cur = next;
                    continue;
                }
                return Err(format!(
                    "ELOOP: too many symbolic links encountered '{raw}'"
                ));
            }
            // Logical canonicalization keeps its existing hop limit. Physical
            // traversal is bounded by active-link cycles and the shared budget.
            if logical {
                hops += 1;
                if hops > 40 {
                    return Err(format!(
                        "ELOOP: too many symbolic links encountered '{raw}'"
                    ));
                }
            }
            let target = link_t.split('/').filter(|s| !s.is_empty());
            // Admit target components, the queue marker and the active-set key
            // before retaining them. The scope releases admissions on every exit.
            memory.reserve(next.len().saturating_mul(2)
                .saturating_add(link_t.len())
                .saturating_add(target.clone().count().saturating_add(2)
                    .saturating_mul(2 * std::mem::size_of::<Pending>())))?;
            expanding.insert(next.clone());
            queue.push_front(Pending::EndLink(next));
            if link_t.starts_with('/') {
                cur = "/".to_string();
            }
            for seg in target.rev() {
                pending_components += 1;
                queue.push_front(Pending::Component(seg.to_string()));
            }
            continue;
        }
        // EndLink markers do not make the last target component a directory.
        if pending_components > 0 {
            if mode != 'm' {
                if !optional_operand_stat(fs, budget, &next, true)?.is_some() {
                    return Err(format!(
                        "ENOENT: no such file or directory, realpath '{raw}'"
                    ));
                }
                if !optional_operand_stat(fs, budget, &next, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                    return Err(format!("ENOTDIR: not a directory, realpath '{raw}'"));
                }
            }
        } else if mode == 'e' && !optional_operand_stat(fs, budget, &next, true)?.is_some() {
            return Err(format!(
                "ENOENT: no such file or directory, realpath '{raw}'"
            ));
        }
        cur = next;
    }
    if raw != "/" && raw.ends_with('/') && mode != 'm' {
        if mode == 'e' {
            if !optional_operand_stat(fs, budget, &cur, true)?.is_some() {
                return Err(format!(
                    "ENOENT: no such file or directory, realpath '{raw}'"
                ));
            }
            if !optional_operand_stat(fs, budget, &cur, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                return Err(format!("ENOTDIR: not a directory, realpath '{raw}'"));
            }
        } else if optional_operand_stat(fs, budget, &cur, true)?.is_some() && !optional_operand_stat(fs, budget, &cur, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
            return Err(format!("ENOTDIR: not a directory, realpath '{raw}'"));
        }
    }
    Ok(cur)
}

pub(super) fn relative_posix_path(base: &str, target: &str) -> String {
    let b_parts: Vec<&str> = base.split('/').filter(|s| !s.is_empty()).collect();
    let t_parts: Vec<&str> = target.split('/').filter(|s| !s.is_empty()).collect();
    let mut common = 0usize;
    while common < b_parts.len() && common < t_parts.len() && b_parts[common] == t_parts[common] {
        common += 1;
    }
    let mut rel = vec![".."; b_parts.len() - common];
    for &p in &t_parts[common..] {
        rel.push(p);
    }
    if rel.is_empty() {
        ".".to_string()
    } else {
        rel.join("/")
    }
}

fn canonicalize_realpath_operand(
    raw: &str,
    mode: char,
    no_symlinks: bool,
    logical: bool,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<String, String> {
    if no_symlinks || logical {
        let lexical = normalize_posix_path(raw);
        if mode != 'm' {
            let comps: Vec<&str> = raw.split('/').collect();
            let mut prefix = String::from("/");
            for (idx, comp) in comps.iter().enumerate().skip(1) {
                if comp.is_empty() && idx + 1 < comps.len() {
                    continue;
                }
                if comp.is_empty() || *comp == "." || *comp == ".." {
                    if !comp.is_empty() || mode == 'e' {
                        if !optional_operand_stat(fs, budget, &prefix, true)?.is_some() {
                            return Err(format!(
                                "ENOENT: no such file or directory, stat '{prefix}'"
                            ));
                        }
                        if !optional_operand_stat(fs, budget, &prefix, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                            return Err(format!("ENOTDIR: not a directory, stat '{prefix}'"));
                        }
                    } else if optional_operand_stat(fs, budget, &prefix, true)?.is_some() && !optional_operand_stat(fs, budget, &prefix, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                        return Err(format!("ENOTDIR: not a directory, stat '{prefix}'"));
                    }
                    if comp.is_empty() || *comp == "." {
                        continue;
                    }
                    prefix = crate::vfs::dirname_posix_path(&prefix);
                    continue;
                }
                prefix = if prefix == "/" {
                    format!("/{comp}")
                } else {
                    format!("{prefix}/{comp}")
                };
                if mode == 'e' || idx + 1 < comps.len() {
                    if mode == 'e' && !optional_operand_stat(fs, budget, &prefix, true)?.is_some() {
                        return Err(format!(
                            "ENOENT: no such file or directory, stat '{prefix}'"
                        ));
                    }
                    if idx + 1 < comps.len() && optional_operand_stat(fs, budget, &prefix, true)?.is_some() && !optional_operand_stat(fs, budget, &prefix, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                        return Err(format!("ENOTDIR: not a directory, stat '{prefix}'"));
                    }
                }
            }
            if mode == 'e' && !optional_operand_stat(fs, budget, &lexical, true)?.is_some() {
                return Err(format!(
                    "ENOENT: no such file or directory, stat '{lexical}'"
                ));
            }
        }
        if no_symlinks {
            if mode == 'E' {
                match canonicalize_posix_path(&lexical, 'e', false, fs, budget) {
                    Ok(_) => {}
                    Err(error) if error.starts_with("ENOENT:") || error.starts_with("ENOTDIR:") => {}
                    Err(error) => return Err(error),
                }
            }
            return Ok(lexical);
        }
        let next_raw = if raw != "/" && raw.ends_with('/') && lexical != "/" {
            format!("{lexical}/")
        } else {
            lexical
        };
        return canonicalize_posix_path(&next_raw, mode, true, fs, budget);
    }
    canonicalize_posix_path(raw, mode, false, fs, budget)
}

fn cmd_realpath(args: &[String], cwd: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    let mut rel_to: Option<String> = None;
    let mut rel_base: Option<String> = None;
    let mut mode = 'E';
    let mut no_symlinks = false;
    let mut logical = false;
    let mut quiet = false;
    let mut zero = false;
    let mut ended = false;
    let mut targets = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if ended {
            targets.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--" {
            ended = true;
            i += 1;
        } else if a.starts_with("--") {
            let (name, value) = a.split_once('=').map_or((a.as_str(), None), |(name, value)| (name, Some(value)));
            let options = [
                "--canonicalize", "--canonicalize-existing", "--canonicalize-missing",
                "--relative-to", "--relative-base", "--strip", "--no-symlinks",
                "--physical", "--logical", "--quiet", "--zero", "--help", "--version",
            ];
            let invalid = |message: String| err_out(
                &format!("realpath: {message}\nTry 'realpath --help' for more information.\n"), 1,
            );
            let option = if options.contains(&name) {
                name
            } else {
                let matches: Vec<_> = options.into_iter().filter(|option| option.starts_with(name)).collect();
                match matches.as_slice() {
                    [option] => *option,
                    [] => return invalid(format!("unrecognized option '{a}'")),
                    _ => return invalid(format!("option '{a}' is ambiguous; possibilities: '{}'", matches.join("' '"))),
                }
            };
            if option == "--relative-to" || option == "--relative-base" {
                let value = match value {
                    Some(value) => value,
                    None => {
                        i += 1;
                        let Some(value) = args.get(i) else {
                            return invalid(format!("option '{option}' requires an argument"));
                        };
                        value
                    }
                };
                if option == "--relative-to" {
                    rel_to = Some(value.to_owned());
                } else {
                    rel_base = Some(value.to_owned());
                }
            } else {
                if value.is_some() {
                    return invalid(format!("option '{option}' doesn't allow an argument"));
                }
                match option {
                    "--canonicalize" => mode = 'E',
                    "--canonicalize-existing" => mode = 'e',
                    "--canonicalize-missing" => mode = 'm',
                    "--strip" | "--no-symlinks" => no_symlinks = true,
                    "--physical" => { no_symlinks = false; logical = false; }
                    "--logical" => logical = true,
                    "--quiet" => quiet = true,
                    "--zero" => zero = true,
                    "--help" | "--version" => return crate::commands::coreutils::gnu_information_sync(
                        "realpath", &[option.to_owned()], false,
                    ).expect("realpath supports information options"),
                    _ => unreachable!(),
                }
            }
            i += 1;
        } else if a.starts_with('-') && a.len() > 1 {
            for ch in a[1..].chars() {
                match ch {
                    'E' => mode = 'E',
                    'e' => mode = 'e',
                    'm' => mode = 'm',
                    's' => no_symlinks = true,
                    'P' => {
                        no_symlinks = false;
                        logical = false;
                    }
                    'L' => logical = true,
                    'q' => quiet = true,
                    'z' => zero = true,
                    _ => return err_out(&format!("realpath: invalid option -- '{ch}'\n"), 1),
                }
            }
            i += 1;
        } else {
            targets.push(a.clone());
            i += 1;
        }
    }
    if targets.is_empty() {
        return err_out("realpath: missing operand\n", 1);
    }
    let raw_for = |op: &str| {
        if op.starts_with('/') {
            op.to_string()
        } else {
            format!("{}/{op}", cwd.trim_end_matches('/'))
        }
    };
    let resolve_relative = |operand: &str| -> Result<String, String> {
        let resolved = canonicalize_realpath_operand(
            &raw_for(operand), mode, no_symlinks, logical, fs, budget,
        )?;
        if mode == 'e'
            && operand_stat(fs, budget, &resolved, true)?.metadata.kind != VfsEntryKind::Directory
        {
            return Err(format!("{operand}: Not a directory"));
        }
        Ok(resolved)
    };
    let base_operand = rel_base.as_deref();
    let to_operand = rel_to.as_deref().or(base_operand);
    let base_resolved = match base_operand {
        Some(b) => match resolve_relative(b) {
            Ok(r) => Some(r),
            Err(msg) => return err_out(&format!("realpath: {msg}\n"), 1),
        },
        None => None,
    };
    let to_resolved = match to_operand {
        Some(t) => match resolve_relative(t) {
            Ok(r) => Some(r),
            Err(msg) => return err_out(&format!("realpath: {msg}\n"), 1),
        },
        None => None,
    };
    let within_base = |base: &str, p: &str| -> bool {
        p == base || base == "/" || p.starts_with(&format!("{}/", base.trim_end_matches('/')))
    };
    let term = if zero { "\0" } else { "\n" };
    let mut out = String::new();
    let mut err_buf = String::new();
    let mut exit_code = 0;
    for a in targets {
        if a.is_empty() {
            if !quiet {
                err_buf.push_str("realpath: '': No such file or directory\n");
            }
            exit_code = 1;
            continue;
        }
        let raw = raw_for(&a);
        let resolved = match canonicalize_realpath_operand(&raw, mode, no_symlinks, logical, fs, budget) {
            Ok(r) => r,
            Err(msg) => {
                if !quiet {
                    err_buf.push_str(&format!("realpath: {msg}\n"));
                }
                exit_code = 1;
                continue;
            }
        };
        let display = if let Some(ref to_path) = to_resolved {
            let use_rel = match base_resolved {
                Some(ref rbase) => within_base(rbase, to_path) && within_base(rbase, &resolved),
                None => true,
            };
            if use_rel {
                relative_posix_path(to_path, &resolved)
            } else {
                resolved
            }
        } else {
            resolved
        };
        out.push_str(&format!("{display}{term}"));
    }
    BuiltinOutcome {
        stdout: out,
        stderr: err_buf,
        exit_code,
    }
}

pub(super) fn eval_chmod_mode_checked(
    spec: &str,
    current: u32,
    is_dir: bool,
    chmod_umask: Option<u32>,
) -> Result<(u32, u32), String> {
    if spec.is_empty() {
        return Err(format!("invalid mode: '{spec}'"));
    }
    let (num_op, num_digits) = if let Some(rest) = spec.strip_prefix('+') {
        (Some('+'), rest)
    } else if let Some(rest) = spec.strip_prefix('-') {
        (Some('-'), rest)
    } else if let Some(rest) = spec.strip_prefix('=') {
        (Some('='), rest)
    } else {
        (None, spec)
    };
    if !num_digits.is_empty() && num_digits.chars().all(|c| matches!(c, '0'..='7')) {
        let bits =
            u32::from_str_radix(num_digits, 8).map_err(|_| format!("invalid mode: '{spec}'"))?;
        if bits > 0o7777 {
            return Err(format!("invalid mode: '{spec}'"));
        }
        let cur = current & 0o7777;
        let mode = match num_op {
            Some('+') => cur | bits,
            Some('-') => cur & !bits,
            _ => {
                let preserve = if chmod_umask.is_some()
                    && is_dir
                    && num_op.is_none()
                    && num_digits.len() < 5
                {
                    cur & 0o6000
                } else {
                    0
                };
                bits | preserve
            }
        };
        let mask = if matches!(num_op, Some('+' | '-')) {
            bits
        } else {
            0o7777
        };
        return Ok((mode, mask));
    }
    let mut mask = 0;
    let mut mode = current & 0o7777;
    for clause in spec.split(',') {
        if clause.is_empty() {
            return Err(format!("invalid mode: '{spec}'"));
        }
        let mut chars = clause.chars().peekable();
        let mut who = String::new();
        while let Some(&c) = chars.peek() {
            if matches!(c, 'u' | 'g' | 'o' | 'a') {
                who.push(c);
                chars.next();
            } else {
                break;
            }
        }
        if chars.peek().is_none() {
            return Err(format!("invalid mode: '{spec}'"));
        }
        let all = who.is_empty() || who.contains('a');
        let users = (if all || who.contains('u') { 0o4700 } else { 0 })
            | (if all || who.contains('g') { 0o2070 } else { 0 })
            | (if all || who.contains('o') { 0o1007 } else { 0 });
        while let Some(op) = chars.next() {
            if !matches!(op, '+' | '-' | '=') {
                return Err(format!("invalid mode: '{spec}'"));
            }
            let mut perms = String::new();
            while let Some(&p) = chars.peek() {
                if matches!(p, '+' | '-' | '=') {
                    break;
                }
                if matches!(p, 'r' | 'w' | 'x' | 'X' | 's' | 't' | 'u' | 'g' | 'o') {
                    perms.push(p);
                    chars.next();
                } else {
                    return Err(format!("invalid mode: '{spec}'"));
                }
            }
            if perms.len() > 1 && perms.chars().any(|c| matches!(c, 'u' | 'g' | 'o')) {
                return Err(format!("invalid mode: '{spec}'"));
            }
            let mut bits = 0u32;
            if matches!(perms.as_str(), "u" | "g" | "o") {
                let shift = match perms.as_str() {
                    "u" => 6,
                    "g" => 3,
                    _ => 0,
                };
                let copied = (mode >> shift) & 7;
                bits = (copied << 6) | (copied << 3) | copied;
            } else {
                if perms.contains('r') {
                    bits |= 0o444;
                }
                if perms.contains('w') {
                    bits |= 0o222;
                }
                if perms.contains('x') || (perms.contains('X') && (is_dir || (mode & 0o111) != 0)) {
                    bits |= 0o111;
                }
                if perms.contains('s') {
                    bits |= 0o6000;
                }
                if perms.contains('t') {
                    bits |= 0o1000;
                }
            }
            bits &= users;
            if who.is_empty() {
                bits &= !chmod_umask.unwrap_or(0);
            }
            mask |= if op == '=' { users } else { bits };
            match op {
                '+' => mode |= bits,
                '-' => mode &= !bits,
                '=' => {
                    let preserve = if chmod_umask.is_some() && is_dir && !perms.contains('s') {
                        0o6000
                    } else {
                        0
                    };
                    mode = (mode & !(users & !preserve)) | bits;
                }
                _ => {}
            }
        }
    }
    Ok((mode, mask))
}

pub(super) fn format_perm_9(perm: u32) -> String {
    let ux = if perm & 0o4000 != 0 {
        if perm & 0o100 != 0 { 's' } else { 'S' }
    } else if perm & 0o100 != 0 {
        'x'
    } else {
        '-'
    };
    let gx = if perm & 0o2000 != 0 {
        if perm & 0o010 != 0 { 's' } else { 'S' }
    } else if perm & 0o010 != 0 {
        'x'
    } else {
        '-'
    };
    let ox = if perm & 0o1000 != 0 {
        if perm & 0o001 != 0 { 't' } else { 'T' }
    } else if perm & 0o001 != 0 {
        'x'
    } else {
        '-'
    };
    format!(
        "{}{}{}{}{}{}{}{}{}",
        if perm & 0o400 != 0 { 'r' } else { '-' },
        if perm & 0o200 != 0 { 'w' } else { '-' },
        ux,
        if perm & 0o040 != 0 { 'r' } else { '-' },
        if perm & 0o020 != 0 { 'w' } else { '-' },
        gx,
        if perm & 0o004 != 0 { 'r' } else { '-' },
        if perm & 0o002 != 0 { 'w' } else { '-' },
        ox,
    )
}

fn cmd_chmod(
    args: &[String],
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut recursive = false;
    let mut traversal = 'H';
    let mut no_dereference = false;
    let mut preserve_root = true;
    let mut verbose = false;
    let mut changes_only = false;
    let mut silent = false;
    let mut ref_file: Option<String> = None;
    let mut mode_options: Vec<String> = Vec::new();
    let mut positional: Vec<String> = Vec::new();
    let mut ended = false;
    let mut argv = args.iter();
    while let Some(a) = argv.next() {
        if ended || a == "-" || !a.starts_with('-') {
            positional.push(a.clone());
        } else if a == "--" {
            ended = true;
        } else if let Some(long) = a.strip_prefix("--") {
            let (name, value) = long
                .split_once('=')
                .map_or((long, None), |(k, v)| (k, Some(v)));
            if name == "reference" {
                let Some(file) = value.or_else(|| argv.next().map(String::as_str)) else {
                    return err_out("chmod: option '--reference' requires an argument\n", 1);
                };
                ref_file = Some(file.to_owned());
                continue;
            }
            match name {
                "preserve-root" | "no-preserve-root" if value.is_none() => {
                    preserve_root = name == "preserve-root"
                }
                "recursive" => recursive = true,
                "no-dereference" => no_dereference = true,
                "verbose" => verbose = true,
                "changes" => changes_only = true,
                "silent" | "quiet" => silent = true,
                _ => return err_out(&format!("chmod: unrecognized option '{a}'\n"), 1),
            }
            if value.is_some() {
                return err_out(
                    &format!("chmod: option '--{name}' does not take an argument\n"),
                    1,
                );
            }
        } else if "rwxXstugo01234567".contains(a.chars().nth(1).unwrap()) {
            mode_options.push(a.clone());
        } else {
            for ch in a[1..].chars() {
                match ch {
                    'R' => recursive = true,
                    'H' | 'L' | 'P' => traversal = ch,
                    'h' => no_dereference = true,
                    'v' => verbose = true,
                    'c' => changes_only = true,
                    'f' => silent = true,
                    _ => return err_out(&format!("chmod: invalid option -- '{ch}'\n"), 1),
                }
            }
        }
    }

    let umask_val = env
        .get("\0umask")
        .and_then(|s| u32::from_str_radix(s, 8).ok())
        .unwrap_or(0o022);

    let (mode_str, ref_mode, targets_slice): (String, Option<u32>, &[String]) =
        if let Some(rf) = ref_file {
            if !mode_options.is_empty() {
                return err_out("chmod: cannot combine mode and --reference options\n", 1);
            }
            if positional.is_empty() {
                return err_out("chmod: missing operand\n", 1);
            }
            if rf.is_empty() {
                return err_out("chmod: ENOENT: no such file or directory ''\n", 1);
            }
            let rp = absolute_operand(cwd, &rf);
            match operand_stat(fs, budget, &rp, true)
                .map_err(|e| copy_error(&e, "stat", &rp))
            {
                Ok(s) => (String::new(), Some(s.metadata.mode & 0o7777), &positional[..]),
                Err(e) => return err_out(&format!("chmod: {e}\n"), 1),
            }
        } else if !mode_options.is_empty() {
            if positional.is_empty() {
                return err_out("chmod: missing operand\n", 1);
            }
            (mode_options.join(","), None, &positional[..])
        } else if positional.len() >= 2 {
            (positional[0].clone(), None, &positional[1..])
        } else {
            return err_out("chmod: missing operand\n", 1);
        };

    if ref_mode.is_none()
        && let Err(msg) = eval_chmod_mode_checked(&mode_str, 0o644, false, Some(umask_val))
    {
        return err_out(&format!("chmod: {msg}\n"), 1);
    }

    enum Step<'a> {
        Visit(ResolvedFusePath<'a>, String),
        Traverse(ResolvedFusePath<'a>, String),
        Children {
            directory: ResolvedFusePath<'a>,
            display: String,
            names: std::vec::IntoIter<FuseDirectoryEntry>,
            deferred: Option<(u32, u32)>,
        },
    }
    let mut result = ok_out("");
    let change = |entry: &ResolvedFusePath<'_>, display: &str, old: u32, new: u32, result: &mut BuiltinOutcome| -> Result<(), String> {
        let options = budget.fuse_path_options(&absolute_operand(cwd, display))?;
        match run_fuse_future(fs.setattr(entry.entry.ino, &FuseAttributes { mode: Some(new), ..Default::default() }, None,
            &FuseSetattrOptions { mutation: FuseMutationOptions { operation: options.operation, ..Default::default() }, ..Default::default() })) {
            Err(error) if entry.entry.stat.metadata.kind == VfsEntryKind::Symlink && error.starts_with("ENOTSUP:") => {
                if verbose {
                    result.stdout.push_str(&format!("neither symbolic link '{display}' nor referent has been changed\n"));
                }
                return Ok(());
            }
            other => { other?; }
        }
        if verbose || (changes_only && old != new) {
            let permissions = format_perm_9(new);
            if old == new {
                result.stdout.push_str(&format!(
                    "mode of '{display}' retained as {new:04o} ({permissions})\n"
                ));
            } else {
                result.stdout.push_str(&format!("mode of '{display}' changed from {old:04o} ({}) to {new:04o} ({permissions})\n", format_perm_9(old)));
            }
        }
        if !mode_options.is_empty() {
            let directory = entry.entry.stat.metadata.kind == VfsEntryKind::Directory;
            let naive = eval_chmod_mode_checked(&mode_str, old, directory, Some(0))?.0;
            if new & !naive != 0 {
                result.exit_code = 1;
                // GNU reports these extra permissions even with --silent.
                result.stderr.push_str(&format!("chmod: '{display}': new permissions are {}, not {}\n", format_perm_9(new), format_perm_9(naive)));
            }
        }
        Ok(())
    };
    for operand in targets_slice {
        let path = absolute_operand(cwd, operand);
        let mut pending = Vec::new();
        let mut ancestors = std::collections::HashSet::new();
        match resolve_operand(fs, budget, &path, !no_dereference && (!recursive || traversal != 'P')) {
            Ok(entry) => pending.push(Step::Visit(entry, operand.clone())),
            Err(error) => {
                if verbose { result.stdout.push_str(&format!("'{operand}' could not be accessed\n")); }
                if !silent { result.stderr.push_str(&format!("chmod: {}\n", copy_error(&error, "stat", &path))); }
                result.exit_code = 1;
                continue;
            }
        }
        while let Some(step) = pending.pop() {
            let traverse_only = matches!(&step, Step::Traverse(..));
            let visit = (|| -> Result<(), String> {
                match step {
                    Step::Visit(mut entry, display) | Step::Traverse(mut entry, display) => {
                        let directory = entry.entry.stat.metadata.kind == VfsEntryKind::Directory;
                        if recursive && preserve_root && directory && entry.entry.ino == fs.root() {
                            return combine_cleanup(Err(format!("EBUSY: refusing recursive mode changes at virtual root, chmod '{display}'")), entry.forget());
                        }
                        if recursive && directory && ancestors.contains(&entry.entry.ino) {
                            return combine_cleanup(Err(format!("ELOOP: circular directory structure, chmod '{display}'")), entry.forget());
                        }
                        let old = entry.entry.stat.metadata.mode & 0o7777;
                        let prepared = (|| {
                            let new = if traverse_only {
                                old
                            } else {
                                match ref_mode {
                                    Some(mode) => mode,
                                    None => eval_chmod_mode_checked(&mode_str, old, directory, Some(umask_val))?.0,
                                }
                            };
                            let defer = recursive && directory && old & 0o777 & !new != 0;
                            if !defer && !traverse_only { change(&entry, &display, old, new, &mut result)?; }
                            if !recursive || !directory { return Ok(None); }
                            let names = retained_directory_entries(fs, budget, &entry.entry)?;
                            Ok(Some((names, defer.then_some((old, new)))))
                        })();
                        match prepared {
                            Ok(Some((names, deferred))) => {
                                ancestors.insert(entry.entry.ino);
                                pending.push(Step::Children { directory: entry, display, names: names.into_iter(), deferred });
                            }
                            Ok(None) if recursive && no_dereference && entry.entry.stat.metadata.kind == VfsEntryKind::Symlink
                                && (traversal == 'L' || traversal == 'H' && ancestors.is_empty()) => {
                                entry.forget()?;
                                // Traversal may visit a link's children without changing the target's mode.
                                match resolve_operand(fs, budget, &absolute_operand(cwd, &display), true) {
                                    Ok(followed) if followed.entry.stat.metadata.kind == VfsEntryKind::Directory => {
                                        pending.push(Step::Traverse(followed, display));
                                    }
                                    Ok(mut followed) => followed.forget()?,
                                    Err(error) if error.starts_with("ENOENT:") => (),
                                    Err(error) => return Err(error),
                                }
                            }
                            other => return combine_cleanup(other.map(|_| ()), entry.forget()),
                        }
                    }
                    Step::Children { mut directory, display, mut names, deferred } => {
                        if let Some(name) = names.next() {
                            let child = child_disp_path(&display, &bytes_to_stream_string(&name.name));
                            let acquired = (|| {
                                let mut options = budget.fuse_path_options(&absolute_operand(cwd, &child))?;
                                options.root = Some(directory.entry.ino);
                                options.follow_final = false;
                                resolve_fuse_path(fs, &name.name, &options)
                            })();
                            pending.push(Step::Children { directory, display, names, deferred });
                            let mut child_entry = acquired?;
                            if !no_dereference && child_entry.entry.stat.metadata.kind == VfsEntryKind::Symlink && traversal != 'P' {
                                child_entry.forget()?;
                                if traversal == 'L' {
                                    // A link may leave this directory while remaining inside the filesystem.
                                    let followed = resolve_operand(fs, budget, &absolute_operand(cwd, &child), true)?;
                                    pending.push(Step::Visit(followed, child));
                                } else if verbose {
                                    result.stdout.push_str(&format!("neither symbolic link '{child}' nor referent has been changed\n"));
                                }
                            } else { pending.push(Step::Visit(child_entry, child)); }
                        } else {
                            ancestors.remove(&directory.entry.ino);
                            let updated = deferred.map_or(Ok(()), |(old,new)| change(&directory, &display, old, new, &mut result));
                            return combine_cleanup(updated, directory.forget());
                        }
                    }
                }
                Ok(())
            })();
            if let Err(error) = visit {
                if !silent {
                    result.stderr.push_str(&format!("chmod: {error}\n"));
                }
                result.exit_code = 1;
            }
        }
    }
    result
}

fn epoch_days_to_civil(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = (if z >= 0 { z } else { z - 146096 }) / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    (y + if m <= 2 { 1 } else { 0 }, m, d)
}

// Use the decimal milliseconds reported by stat, before converting to seconds.
// Multiplication in binary floating point can change the last decimal places.
fn stat_seconds(ms: f64) -> (String, String) {
    let text = ms.abs().to_string();
    let (integer, fraction) = text.split_once('.').unwrap_or((&text, ""));
    let padded = format!("{integer:0>4}");
    let (seconds, millis) = padded.split_at(padded.len() - 3);
    (seconds.to_owned(), format!("{millis}{fraction}"))
}

pub(super) fn calendar_instant(ms: f64, nearest: bool) -> Option<(i64, u32)> {
    if !(-8_640_000_000_000_000.0..=8_640_000_000_000_000.0).contains(&ms) {
        return None;
    }
    let ns = if ms.fract() == 0.0 {
        ms as i128 * 1_000_000
    } else {
        let (seconds, frac) = stat_seconds(ms);
        let increment = if nearest {
            frac.as_bytes().get(9).is_some_and(|b| *b >= b'5')
        } else {
            ms < 0.0 && frac.bytes().skip(9).any(|b| b != b'0')
        };
        let value = seconds.parse::<i128>().ok()? * 1_000_000_000
            + format!("{:0<9}", &frac[..frac.len().min(9)])
                .parse::<i128>()
                .ok()?
            + i128::from(increment);
        if ms < 0.0 { -value } else { value }
    };
    Some((
        ns.div_euclid(1_000_000_000) as i64,
        ns.rem_euclid(1_000_000_000) as u32,
    ))
}

fn format_iso_stat_timestamp(ns: i128) -> Option<String> {
    if !(-8_640_000_000_000_000_000_000..=8_640_000_000_000_000_000_000).contains(&ns) {
        return None;
    }
    let secs = ns.div_euclid(1_000_000_000) as i64;
    let nanos = ns.rem_euclid(1_000_000_000);
    let (y, m, d) = epoch_days_to_civil(secs.div_euclid(86400));
    let rem = secs.rem_euclid(86400);
    let year = if (0..=9999).contains(&y) {
        format!("{y:04}")
    } else {
        format!("{y:+07}")
    };
    Some(format!(
        "{year}-{m:02}-{d:02} {:02}:{:02}:{:02}.{nanos:09} +0000",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    ))
}

fn format_ls_timestamp(
    ms: f64,
    now: f64,
    formats: (&str, &str),
    tz_env: Option<&str>,
    budget: &ExecutionBudget,
) -> Result<String, String> {
    let (seconds, nanos) = calendar_instant(ms, true).ok_or("EIO: invalid filesystem timestamp")?;
    // GNU ls uses half an average Gregorian year for recent timestamps.
    let format = if ms > now - 15_778_476_000.0 && ms <= now {
        formats.1
    } else {
        formats.0
    };
    let (offset, label) = super::coreutils::parse_tz_spec(tz_env, false, seconds);
    let mut date = super::coreutils::render_date_format(format, seconds, nanos, offset, &label, budget)?;
    date.pop();
    Ok(date)
}

fn format_epoch_stat(ns: i128, precision: usize) -> String {
    let magnitude = ns.unsigned_abs();
    let mut seconds = magnitude / 1_000_000_000;
    let frac = format!("{:09}", magnitude % 1_000_000_000);
    let fraction = &frac[..precision.min(9)];
    // GNU stat keeps the floor second when no negative fractional digits remain.
    if ns < 0 && fraction.bytes().all(|b| b == b'0') {
        seconds = ns.div_euclid(1_000_000_000).unsigned_abs();
    }
    let sign = if ns < 0 { "-" } else { "" };
    if precision == 0 {
        format!("{sign}{seconds}")
    } else {
        format!("{sign}{seconds}.{fraction:0<precision$}")
    }
}

fn quote_stat_name(text: &str, style: Option<&str>, unicode: bool) -> String {
    if style == Some("literal") {
        text.to_string()
    } else if matches!(style, Some("c" | "c-maybe" | "escape" | "locale" | "clocale")) {
        let nonprintable = |ch: char| {
            ch.is_control() || matches!(ch, '\u{2028}' | '\u{2029}') || (!unicode && !ch.is_ascii())
        };
        if style == Some("c-maybe") && !text.chars().any(|ch| ch == '"' || nonprintable(ch)) {
            return text.to_string();
        }
        let (open, close) = match style {
            Some("escape") => ("", ""),
            Some("locale" | "clocale") if unicode => ("‘", "’"),
            Some("locale") => ("'", "'"),
            _ => ("\"", "\""),
        };
        let mut out = open.to_string();
        for ch in text.chars() {
            match ch {
                '\\' => out.push_str("\\\\"),
                '\x07' => out.push_str("\\a"),
                '\x08' => out.push_str("\\b"),
                '\t' => out.push_str("\\t"),
                '\n' => out.push_str("\\n"),
                '\x0b' => out.push_str("\\v"),
                '\x0c' => out.push_str("\\f"),
                '\r' => out.push_str("\\r"),
                ch if nonprintable(ch) => {
                    for byte in ch.encode_utf8(&mut [0; 4]).bytes() {
                        out.push_str(&format!("\\{byte:03o}"));
                    }
                }
                ch => {
                    if close.starts_with(ch) {
                        out.push('\\');
                    }
                    out.push(ch);
                }
            }
        }
        out.push_str(close);
        out
    } else if style != Some("shell-always") && text.bytes().any(|b| b < 0x20 || b == 0x7f) {
        let mut out = String::from("$'");
        for ch in text.chars() {
            let code = ch as u32;
            if ch == '\\' || ch == '\'' {
                out.push('\\');
                out.push(ch);
            } else if ch == '\n' {
                out.push_str("\\n");
            } else if ch == '\r' {
                out.push_str("\\r");
            } else if ch == '\t' {
                out.push_str("\\t");
            } else if code < 0x20 || code == 0x7f {
                out.push_str(&format!("\\{:03o}", code));
            } else {
                out.push(ch);
            }
        }
        out.push('\'');
        out
    } else {
        format!("'{}'", text.replace('\'', "'\\''"))
    }
}

fn format_stat_field(
    mut text: String,
    code: &str,
    flags: &str,
    width: usize,
    precision: Option<usize>,
    numeric: bool,
    epoch: bool,
) -> Vec<u8> {
    if numeric {
        let nonzero = !text.chars().all(|c| c == '0');
        if !epoch && let Some(prec) = precision {
            text = if prec == 0 && !nonzero {
                String::new()
            } else if text.len() < prec {
                format!("{}{text}", "0".repeat(prec - text.len()))
            } else {
                text
            };
        }
        if flags.contains('#') {
            if code == "a" {
                if !text.starts_with('0') {
                    text = format!("0{text}");
                }
            } else if (code == "f" || code == "D") && nonzero {
                text = format!("0x{text}");
            }
        }
        if epoch && !text.starts_with('-') && (flags.contains('+') || flags.contains(' ')) {
            let pfx = if flags.contains('+') { "+" } else { " " };
            text = format!("{pfx}{text}");
        }
    }
    if epoch
        && let Some(prec) = precision
        && prec > 0
    {
        if let Some(dot_idx) = text.find('.') {
            let int_width = if width > prec + 2 && !flags.contains('-') {
                width - prec - 1
            } else {
                0
            };
            let mut int_part = format_stat_field(
                text[..dot_idx].to_string(),
                code,
                flags,
                int_width,
                None,
                true,
                false,
            );
            let trail = if int_part.len() < width && width - int_part.len() > 1 {
                (width as isize - int_part.len() as isize - 1 - prec as isize).unsigned_abs()
            } else {
                0
            };
            int_part.extend_from_slice(&text.as_bytes()[dot_idx..]);
            int_part.resize(int_part.len() + trail, b' ');
            return int_part;
        }
    }
    let mut sliced = text.into_bytes();
    if !numeric && let Some(prec) = precision {
        sliced.truncate(prec);
    }
    let pad = width.saturating_sub(sliced.len());
    if pad == 0 {
        return sliced;
    }
    if flags.contains('-') {
        sliced.resize(width, b' ');
        return sliced;
    }
    if numeric && flags.contains('0') && (epoch || precision.is_none()) {
        let prefix = if sliced.starts_with(b"0x") {
            2
        } else {
            usize::from(matches!(sliced.first(), Some(b'+' | b'-' | b' ')))
        };
        sliced.splice(prefix..prefix, std::iter::repeat_n(b'0', pad));
    } else {
        sliced.splice(..0, std::iter::repeat_n(b' ', pad));
    }
    sliced
}

fn cmd_stat(
    args: &[String],
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut fmt_spec = None;
    let mut is_printf = false;
    let mut is_bsd = false;
    let mut filesystem = false;
    let mut terse = false;
    let mut deref = false;
    let mut ended = false;
    let mut targets = Vec::new();
    let mut operands = args.iter().map(String::as_str).peekable();
    while let Some(a) = operands.next() {
        if ended || a == "-" || !a.starts_with('-') {
            targets.push(a.to_owned());
        } else if a == "--" {
            ended = true;
        } else if a.starts_with("--") {
            let (name, inline) = a.split_once('=').map_or((a, None), |(o, v)| (o, Some(v)));
            let options = [
                "--dereference", "--file-system", "--format", "--printf", "--cached", "--terse",
            ];
            let option = if options.contains(&name) {
                name
            } else {
                let matches: Vec<_> = options.into_iter().filter(|option| option.starts_with(name)).collect();
                match matches.as_slice() {
                    [option] => *option,
                    [] => return err_out(&format!("stat: unrecognized option '{a}'\n"), 1),
                    _ => return err_out(&format!("stat: option '{a}' is ambiguous; possibilities: '{}'\n", matches.join("' '")), 1),
                }
            };
            match (option, inline) {
                ("--dereference", None) => deref = true,
                ("--file-system", None) => filesystem = true,
                ("--terse", None) => terse = true,
                ("--cached", Some("never" | "always" | "default")) => {}
                ("--format" | "--printf", _) => {
                    let Some(value) = inline.or_else(|| operands.next()) else {
                        return err_out(&format!("stat: missing format for '{a}'\n"), 1);
                    };
                    fmt_spec = Some(value);
                    is_printf = option == "--printf";
                    is_bsd = false;
                }
                _ => return err_out(&format!("stat: unrecognized option '{a}'\n"), 1),
            }
        } else {
            let mut flags = a[1..].chars();
            while let Some(flag) = flags.next() {
                match flag {
                    'L' => deref = true,
                    't' => terse = true,
                    'c' => {
                        let rest = flags.as_str();
                        fmt_spec = if rest.is_empty() {
                            operands.next()
                        } else {
                            Some(rest)
                        };
                        if fmt_spec.is_none() {
                            return err_out("stat: missing format for '-c'\n", 1);
                        }
                        is_printf = false;
                        is_bsd = false;
                        break;
                    }
                    'f' if flags.as_str().is_empty()
                        && operands.len() >= 2
                        && operands.peek().is_some_and(|v| {
                            v.contains('%')
                                && !v.starts_with("-c")
                                && !v.starts_with("--")
                        }) =>
                    {
                        fmt_spec = operands.next();
                        is_bsd = true;
                        filesystem = false;
                        is_printf = false;
                    }
                    'f' => filesystem = true,
                    _ => return err_out(&format!("stat: unrecognized option '{a}'\n"), 1),
                }
            }
        }
    }
    if targets.is_empty() {
        return err_out("stat: missing operand\n", 1);
    }

    let terse = terse && fmt_spec.is_none();
    let limits = &budget.limits;
    let limit = limits
        .max_output_bytes
        .min(limits.max_memory_bytes)
        .min(isize::MAX as usize);
    let quoting_style = env.get("QUOTING_STYLE").map(|s| s.as_str());
    let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find_map(|key| env.get(key).filter(|value| !value.is_empty()))
        .map_or("C", String::as_str)
        .to_ascii_lowercase();
    let unicode = locale.contains("utf-8") || locale.contains("utf8");
    let mut out = Vec::new();
    let mut stderr = String::new();
    let mut code = 0;

    'operand: for t in targets {
        let path = absolute_operand(cwd, &t);
        let follow = deref || filesystem;
        let syscall = if follow { "stat" } else { "lstat" };
        match display_metadata(fs, budget, &path, follow) {
            Ok((p, stat)) => {
                let st = &stat.metadata;
                let perm = st.mode & 0o7777;
                let is_char_dev = (st.mode & 0o170000) == 0o020000;
                let ftype = match st.kind {
                    VfsEntryKind::File => {
                        if is_char_dev {
                            "character special file"
                        } else if st.size == 0 {
                            "regular empty file"
                        } else {
                            "regular file"
                        }
                    }
                    VfsEntryKind::Directory => "directory",
                    VfsEntryKind::Symlink => "symbolic link",
                    VfsEntryKind::Character => "character special file",
                    VfsEntryKind::Fifo => "fifo",
                    VfsEntryKind::Socket => "socket",
                };
                let type_ch = match st.kind {
                    VfsEntryKind::Directory => 'd',
                    VfsEntryKind::Symlink => 'l',
                    VfsEntryKind::Character => 'c',
                    VfsEntryKind::Fifo => 'p',
                    VfsEntryKind::Socket => 's',
                    VfsEntryKind::File => {
                        if is_char_dev {
                            'c'
                        } else {
                            '-'
                        }
                    }
                };
                let sym_perm = format!("{type_ch}{}", format_perm_9(perm));
                let raw_mode = match st.kind {
                    VfsEntryKind::Directory => 0o040000 | perm,
                    VfsEntryKind::Symlink => 0o120000 | perm,
                    VfsEntryKind::Character => 0o020000 | perm,
                    VfsEntryKind::Fifo => 0o010000 | perm,
                    VfsEntryKind::Socket => 0o140000 | perm,
                    VfsEntryKind::File => {
                        if is_char_dev {
                            0o020000 | perm
                        } else {
                            0o100000 | perm
                        }
                    }
                };
                if filesystem && terse {
                    stderr.push_str("stat: ENOTSUP: filesystem terse stat is unsupported\n");
                    code = 1;
                    continue;
                }
                let spec = fmt_spec.unwrap_or(if terse {
                    "%n %s %b %f %u %g %D %i %h %t %T %X %Y %Z %W %o"
                } else if filesystem {
                    "  File: %n\n  Type: %T"
                } else {
                    "  File: %N\n  Size: %s\tType: %F\n  Mode: %a (%A)\nAccess: %x\nModify: %y\nChange: %z\n Birth: %w"
                });

                let bytes = spec.as_bytes();
                let mut idx = 0usize;
                let mut rendered = Vec::new();
                let error = loop {
                    if rendered.len() > limit.saturating_sub(out.len()) {
                        break Some("EFBIG: stat format output limit exceeded".into());
                    }
                    if idx == bytes.len() {
                        if !is_printf && rendered.len() == limit.saturating_sub(out.len()) {
                            break Some("EFBIG: metadata output limit exceeded".into());
                        }
                        break None;
                    }
                    if is_printf && bytes[idx] == b'\\' {
                        let next_ch = bytes.get(idx + 1).copied().unwrap_or(0) as char;
                        let named = match next_ch {
                            'a' => Some('\x07'),
                            'b' => Some('\x08'),
                            'e' => Some('\x1b'),
                            'f' => Some('\x0c'),
                            'n' => Some('\n'),
                            'r' => Some('\r'),
                            't' => Some('\t'),
                            'v' => Some('\x0b'),
                            '\\' => Some('\\'),
                            '"' => Some('"'),
                            _ => None,
                        };
                        if let Some(ch) = named {
                            rendered.push(ch as u8);
                            idx += 2;
                            continue;
                        }
                        let radix = if next_ch == 'x' { 16u32 } else { 8u32 };
                        let start = idx + if radix == 16 { 2 } else { 1 };
                        let end = bytes.len().min(start + if radix == 16 { 2 } else { 3 });
                        let mut off = start;
                        let mut val = 0u32;
                        while off < end {
                            let c = bytes[off] as char;
                            if let Some(d) = c.to_digit(radix) {
                                val = val * radix + d;
                                off += 1;
                            } else {
                                break;
                            }
                        }
                        if off == start {
                            if let Some(ch) = spec[idx + 1..].chars().next() {
                                let literal =
                                    crate::vfs::stream_string_to_bytes(ch.encode_utf8(&mut [0; 4]));
                                stderr.push_str("stat: warning: unrecognized escape '\\");
                                stderr.push_str(&crate::vfs::bytes_to_stream_string(&literal[..1]));
                                stderr.push_str("'\n");
                                rendered.extend(literal);
                                idx += 1 + ch.len_utf8();
                            } else {
                                stderr.push_str("stat: warning: backslash at end of format\n");
                                rendered.push(b'\\');
                                idx += 1;
                            }
                        } else {
                            rendered.push(val as u8);
                            idx = off;
                        }
                        continue;
                    }
                    if bytes[idx] != b'%' || !is_bsd && idx + 1 == bytes.len() {
                        let ch = spec[idx..].chars().next().unwrap();
                        rendered.extend_from_slice(&bytes[idx..idx + ch.len_utf8()]);
                        idx += ch.len_utf8();
                        continue;
                    }
                    let mut p_idx = idx + 1;
                    let flags_start = p_idx;
                    while p_idx < bytes.len() && b"-+ #0".contains(&bytes[p_idx]) {
                        p_idx += 1;
                    }
                    let flags = &spec[flags_start..p_idx];
                    let width_start = p_idx;
                    while p_idx < bytes.len() && bytes[p_idx].is_ascii_digit() {
                        p_idx += 1;
                    }
                    let width_str = &spec[width_start..p_idx];
                    let mut prec_str: Option<&str> = None;
                    if p_idx < bytes.len() && bytes[p_idx] == b'.' {
                        p_idx += 1;
                        let ps = p_idx;
                        while p_idx < bytes.len() && bytes[p_idx].is_ascii_digit() {
                            p_idx += 1;
                        }
                        prec_str = Some(&spec[ps..p_idx]);
                    }
                    let Some(ch) = spec[p_idx..].chars().next() else {
                        break Some("invalid stat format directive".into());
                    };
                    let single = &spec[p_idx..p_idx + ch.len_utf8()];
                    let (dir_code, consumed_code) = if is_bsd {
                        let rem = &spec[p_idx..];
                        if rem.starts_with("Lp") {
                            ("a", 2usize)
                        } else if rem.starts_with("Sp") {
                            ("A", 2)
                        } else if rem.starts_with("Su") {
                            ("U", 2)
                        } else if rem.starts_with("Sg") {
                            ("G", 2)
                        } else if rem.starts_with("HT") {
                            ("bsdType", 2)
                        } else {
                            let mapped = match single {
                                "z" => "s",
                                "N" => "n",
                                "m" => "Y",
                                "a" => "X",
                                "c" => "Z",
                                "B" => "W",
                                "u" => "u",
                                "g" => "g",
                                "i" => "i",
                                "l" => "h",
                                "Y" => "bsdTarget",
                                "%" => "%",
                                _ => {
                                    let reported = if ch.len_utf16() == 1 {
                                        ch
                                    } else {
                                        char::REPLACEMENT_CHARACTER
                                    };
                                    break Some(format!(
                                        "unsupported BSD stat format: %{reported}"
                                    ));
                                }
                            };
                            (mapped, 1)
                        }
                    } else {
                        if !ch.is_ascii_graphic() || ".*-+#0123456789".contains(ch) {
                            break Some("invalid stat format directive".into());
                        }
                        (single, 1usize)
                    };
                    let start = idx;
                    idx = p_idx + consumed_code;

                    let epoch_code = !filesystem && matches!(dir_code, "X" | "Y" | "Z" | "W");
                    let width = if width_str.is_empty() {
                        0
                    } else {
                        width_str.parse::<usize>().unwrap_or(usize::MAX)
                    };
                    if width > limit {
                        break Some("EFBIG: stat format width limit exceeded".into());
                    }
                    let precision = prec_str.map(|ps| {
                        if ps.is_empty() {
                            if epoch_code { 9 } else { 0 }
                        } else {
                            ps.parse::<usize>().unwrap_or(usize::MAX)
                        }
                    });

                    if precision.is_some_and(|n| n > limit) {
                        break Some("EFBIG: stat format precision limit exceeded".into());
                    }
                    if dir_code == "%" && idx - start != 2 {
                        break Some("invalid stat format directive".into());
                    }

                    let mut link_text: Option<String> = None;
                    let mut numeric = false;
                    if filesystem && !matches!(dir_code, "%" | "n" | "T") {
                        if !matches!(dir_code, "a" | "b" | "c" | "d" | "f" | "i" | "l" | "s" | "S" | "t") {
                            rendered.push(b'?');
                            continue;
                        }
                        break Some(format!(
                            "ENOTSUP: unsupported filesystem stat format: %{dir_code}"
                        ));
                    }
                    let val_text = match dir_code {
                        "X" | "Y" | "Z" | "W" | "x" | "y" | "z" | "w" => {
                            let ns = match dir_code {
                                "X" | "x" => stat.atime_ns,
                                "Y" | "y" => stat.mtime_ns,
                                "Z" | "z" => stat.ctime_ns,
                                _ => stat.birthtime_ns,
                            };
                            match ns {
                                Some(ns) if epoch_code => {
                                    numeric = true;
                                    format_epoch_stat(ns, precision.unwrap_or(0))
                                }
                                Some(ns) => match format_iso_stat_timestamp(ns) {
                                    Some(value) => value,
                                    None => break Some("EIO: invalid filesystem timestamp".into()),
                                },
                                None if dir_code == "w" => "-".into(),
                                None if terse => "?".into(),
                                None => {
                                    break Some(format!(
                                        "ENOTSUP: filesystem does not expose {dir_code}, stat"
                                    ));
                                }
                            }
                        }
                        "bsdType" if is_char_dev => "Character Device".into(),
                        "bsdType" => match st.kind {
                            VfsEntryKind::Directory => "Directory".to_string(),
                            VfsEntryKind::Symlink => "Symbolic Link".to_string(),
                            VfsEntryKind::File => "Regular File".to_string(),
                            VfsEntryKind::Character => "Character Device".to_string(),
                            VfsEntryKind::Fifo => "Fifo".to_string(),
                            VfsEntryKind::Socket => "Socket".to_string(),
                        },
                        "bsdTarget" => {
                            if st.kind == VfsEntryKind::Symlink {
                                match read_link_operand(fs, budget, &p) {
                                    Ok(target) => target,
                                    Err(error) => break Some(copy_error(&error, "readlink", &p)),
                                }
                            } else {
                                String::new()
                            }
                        }
                        "n" => t.clone(),
                        "N" => {
                            if st.kind == VfsEntryKind::Symlink {
                                match read_link_operand(fs, budget, &p) {
                                    Ok(target) => link_text = Some(quote_stat_name(&target, quoting_style, unicode)),
                                    Err(error) => break Some(copy_error(&error, "readlink", &p)),
                                }
                            }
                            quote_stat_name(&t, quoting_style, unicode)
                        }
                        "%" => "%".to_string(),
                        "A" => sym_perm.clone(),
                        "a" => {
                            numeric = true;
                            format!("{perm:o}")
                        }
                        "f" => {
                            numeric = true;
                            format!("{raw_mode:x}")
                        }
                        "s" => {
                            numeric = true;
                            st.size.to_string()
                        }
                        "F" => ftype.to_string(),
                        "T" if filesystem => match st.filesystem_type.as_deref() {
                            Some("") => break Some("EIO: invalid filesystem type, stat".into()),
                            Some(name) => name.to_owned(),
                            None => {
                                break Some(
                                    "ENOTSUP: filesystem does not expose its type, stat".into(),
                                );
                            }
                        },
                        "U" | "G" => {
                            let (id, field) = if dir_code == "U" {
                                (st.uid, "u")
                            } else {
                                (st.gid, "g")
                            };
                            match id {
                                Some(0) => "root".to_owned(),
                                Some(id) => id.to_string(),
                                None => {
                                    break Some(format!(
                                        "ENOTSUP: filesystem does not expose {field}, stat"
                                    ));
                                }
                            }
                        }
                        "b" | "o" | "i" | "h" | "d" | "D" | "t" | "T" | "u" | "g" => {
                            let value = match dir_code {
                                "b" => st.allocated_bytes.map(|v| v.div_ceil(512)),
                                "o" => st.io_block_size,
                                "u" => st.uid.map(u64::from),
                                "g" => st.gid.map(u64::from),
                                "h" => st.nlink.map(|n| n as u64),
                                "i" => st.identity.as_ref().map(|id| match id {
                                    EntryIdentity::Unix(_, ino)
                                    | EntryIdentity::Memory(_, ino)
                                    | EntryIdentity::Host { ino, .. }
                                    | EntryIdentity::OverlayDirectory { ino, .. } => *ino,
                                }),
                                "d" | "D" => st.identity.as_ref().map(|id| match id {
                                    EntryIdentity::Unix(dev, _)
                                    | EntryIdentity::Memory(dev, _)
                                    | EntryIdentity::Host { dev, .. }
                                    | EntryIdentity::OverlayDirectory { dev, .. } => *dev,
                                }),
                                _ => None,
                            };
                            match value {
                                Some(value) => {
                                    numeric = true;
                                    if dir_code == "D" {
                                        format!("{value:x}")
                                    } else {
                                        value.to_string()
                                    }
                                }
                                None if terse => "?".into(),
                                None => {
                                    break Some(format!(
                                        "ENOTSUP: filesystem does not expose {dir_code}, stat"
                                    ));
                                }
                            }
                        }
                        "B" => {
                            numeric = true;
                            "512".to_string()
                        }
                        "m" => "/".to_string(),
                        "C" | "r" | "R" => break Some(format!("ENOTSUP: unsupported stat format: %{dir_code}")),
                        _ => {
                            rendered.push(b'?');
                            continue;
                        }
                    };

                    rendered.extend(format_stat_field(
                        val_text, dir_code, flags, width, precision, numeric, epoch_code,
                    ));
                    if let Some(lt) = link_text {
                        rendered.extend_from_slice(b" -> ");
                        rendered.extend(format_stat_field(
                            lt, dir_code, flags, width, precision, false, false,
                        ));
                    }
                };
                if let Some(reason) = error {
                    stderr.push_str(&format!("stat: {reason}\n"));
                    code = 1;
                    if reason.starts_with("EFBIG:") {
                        break 'operand;
                    }
                    continue;
                }
                out.extend(rendered);
                if !is_printf {
                    out.push(b'\n');
                }
            }
            Err(e) => {
                let reason = if path.is_empty() {
                    "ENOENT: no such file or directory ''".to_owned()
                } else if e.starts_with("ENOTDIR: not a directory '")
                    || e.contains(", resolve '")
                    || (e.starts_with("EACCES:") || e.starts_with("ENAMETOOLONG:"))
                        && e.contains(", lstat '")
                    || e.ends_with(&format!(", {syscall} '{path}'"))
                {
                    e
                } else {
                    copy_error(&e, syscall, &path)
                };
                stderr.push_str(&format!("stat: {reason}\n"));
                code = 1;
            }
        }
    }
    BuiltinOutcome {
        stdout: crate::vfs::bytes_to_stream_string(&out),
        stderr,
        exit_code: code,
    }
}

enum DuFormat {
    Blocks(u64, String),
    Human(u64),
}

const DU_MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

fn parse_du_size(value: &str, allow_zero: bool) -> Result<DuFormat, String> {
    match value {
        "human-readable" => return Ok(DuFormat::Human(1024)),
        "si" => return Ok(DuFormat::Human(1000)),
        "" => return Err("invalid block size ''".into()),
        _ => {}
    }
    // Thresholds permit zero and use base-zero integers; block sizes stay decimal.
    let (number, radix) = if allow_zero && (value.starts_with("0x") || value.starts_with("0X")) {
        (&value[2..], 16)
    } else if allow_zero && value.starts_with('0') {
        (value, 8)
    } else {
        (value, 10)
    };
    let digits = number
        .bytes()
        .take_while(|b| (*b as char).is_digit(radix))
        .count();
    if radix == 16 && digits == 0 {
        return Err(format!("invalid block size '{value}'"));
    }
    let suffix = &number[digits..];
    let (base, power) = if suffix.is_empty() {
        (1u64, 0)
    } else {
        let mut chars = suffix.chars();
        let letter = chars.next().unwrap();
        let rank = "KMGTPEZYRQ".find(match letter {
            'k' => 'K',
            'm' => 'M',
            other => other,
        });
        let base = match chars.as_str() {
            "" | "iB" => 1024u64,
            "B" => 1000,
            _ => 0,
        };
        match rank {
            Some(i) if base != 0 => (base, i as u32 + 1),
            _ => return Err(format!("invalid block size '{value}'")),
        }
    };
    let multiplier = if digits == 0 {
        1
    } else {
        u64::from_str_radix(&number[..digits], radix)
            .map_err(|_| format!("invalid block size '{value}'"))?
    };
    let unit = if multiplier == 0 {
        Some(0)
    } else {
        base.checked_pow(power)
            .and_then(|n| n.checked_mul(multiplier))
    };
    let Some(unit) = unit.filter(|n| *n > 0 || allow_zero) else {
        return Err(format!("invalid block size '{value}'"));
    };
    let label = if digits != 0 {
        String::new()
    } else {
        let letter = suffix[..1].to_ascii_uppercase();
        if &suffix[1..] == "B" && letter == "K" {
            "kB".to_owned()
        } else {
            letter + &suffix[1..]
        }
    };
    Ok(DuFormat::Blocks(unit, label))
}

fn format_du_amount(bytes: u64, format: &DuFormat) -> String {
    let base = match format {
        DuFormat::Blocks(unit, suffix) => return format!("{}{suffix}", bytes.div_ceil(*unit)),
        DuFormat::Human(base) => *base as u128,
    };
    let bytes = u128::from(bytes);
    let mut unit = 1;
    let mut exp = 0;
    while bytes >= unit * base {
        unit *= base;
        exp += 1;
    }
    if exp == 0 {
        return bytes.to_string();
    }
    if bytes.div_ceil(unit) >= base {
        unit *= base;
        exp += 1;
    }
    let tenths = (bytes * 10).div_ceil(unit);
    let number = if tenths < 100 {
        format!("{}.{}", tenths / 10, tenths % 10)
    } else {
        bytes.div_ceil(unit).to_string()
    };
    let symbols = if base == 1000 {
        b"kMGTPEZYRQ"
    } else {
        b"KMGTPEZYRQ"
    };
    format!("{number}{}", symbols[exp - 1] as char)
}

mod du_exclude;

fn cmd_du(
    args: &[String],
    mut stdin: CommandInput,
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut apparent = false;
    let mut all = false;
    let mut summary_only = false;
    let mut show_total = false;
    let mut inodes = false;
    let mut separate = false;
    let mut count_links = false;
    let mut one_fs = false;
    let mut deref_mode = 'P';
    let mut null_output = false;
    let mut max_depth: Option<i64> = None;
    let mut format = None;
    let mut time_key = None;
    let mut time_style = env.get("TIME_STYLE").map_or("long-iso", String::as_str);
    let mut threshold: Option<i64> = None;
    let mut excludes: Vec<String> = Vec::new();
    let mut exclude_files: Vec<String> = Vec::new();
    let mut files0_from = None;
    let mut targets: Vec<String> = Vec::new();
    let mut ended = false;
    if args.iter().any(|a| a.contains('\0')) {
        return err_out("du: NUL in argument\n", 1);
    }
    let mut help = false;
    let mut argv = args.iter().map(String::as_str);
    while let Some(arg) = argv.next() {
        if ended || arg == "-" || !arg.starts_with('-') {
            targets.push(arg.into());
            continue;
        }
        if arg == "--" {
            ended = true;
            continue;
        }
        let long = arg.starts_with("--");
        let mut rest = if long { &arg[2..] } else { &arg[1..] };
        loop {
            let (flag, attached) = if long {
                let (name, attached) = rest
                    .split_once('=')
                    .map_or((rest, None), |(f, v)| (f, Some(v)));
                // Include unsupported GNU names so their prefixes remain
                // ambiguous rather than selecting a different option.
                let options = [
                    "all", "apparent-size", "block-size", "bytes", "count-links",
                    "dereference", "dereference-args", "exclude", "exclude-from",
                    "files0-from", "help", "human-readable", "inodes", "max-depth",
                    "no-dereference", "null", "one-file-system", "separate-dirs",
                    "si", "summarize", "threshold", "time", "time-style", "total",
                    "version",
                ];
                let flag = if options.contains(&name) {
                    name
                } else {
                    let mut matches = options.into_iter().filter(|option| option.starts_with(name));
                    match (matches.next(), matches.next()) {
                        (Some(option), None) => option,
                        (None, _) => return err_out(&format!("du: unrecognized option '{arg}'\n"), 1),
                        _ => return err_out(&format!("du: option '{arg}' is ambiguous\n"), 1),
                    }
                };
                (flag, attached)
            } else {
                let (flag, after) = rest.split_at(rest.chars().next().unwrap().len_utf8());
                rest = after;
                (flag, None)
            };
            let takes_value = if long {
                matches!(
                    flag,
                    "block-size"
                        | "max-depth"
                        | "exclude"
                        | "exclude-from"
                        | "threshold"
                        | "time-style"
                        | "files0-from"
                )
            } else {
                matches!(flag, "B" | "d" | "t" | "X")
            };
            if takes_value {
                let Some(v) = attached
                    .or_else(|| (!long && !rest.is_empty()).then_some(rest))
                    .or_else(|| argv.next())
                else {
                    return err_out(
                        &format!(
                            "du: option '{}{flag}' requires an argument\n",
                            if long { "--" } else { "-" }
                        ),
                        1,
                    );
                };
                match flag {
                    "B" | "block-size" => match parse_du_size(v, false) {
                        Ok(f) => format = Some(f),
                        Err(e) => return err_out(&format!("du: {e}\n"), 1),
                    },
                    "t" | "threshold" => {
                        let raw = v.strip_prefix(['+', '-']).unwrap_or(v);
                        let invalid =
                            || err_out(&format!("du: invalid --threshold argument '{v}'\n"), 1);
                        if raw.starts_with(['+', '-']) {
                            return invalid();
                        }
                        match parse_du_size(raw, true) {
                            Ok(DuFormat::Blocks(n, _))
                                if n <= DU_MAX_SAFE_INTEGER && (n != 0 || !v.starts_with('-')) =>
                            {
                                threshold = Some(if v.starts_with('-') {
                                    -(n as i64)
                                } else {
                                    n as i64
                                })
                            }
                            Ok(_) => return invalid(),
                            Err(e) => return err_out(&format!("du: {e}\n"), 1),
                        }
                    }
                    "time-style" => time_style = v,
                    "exclude" => excludes.push(v.into()),
                    "X" | "exclude-from" => exclude_files.push(v.into()),
                    "files0-from" => files0_from = Some(v),
                    _ => {
                        let Some(n) = v.parse::<i64>().ok().filter(|n| {
                            n.unsigned_abs() <= DU_MAX_SAFE_INTEGER
                        }) else {
                            return err_out(&format!("du: invalid maximum depth '{v}'\n"), 1);
                        };
                        max_depth = Some(n);
                    }
                }
                break;
            }
            if long && flag == "time" {
                time_key = Some(if let Some(value) = attached {
                    let mut keys = [
                        (["atime", "access", "use"].as_slice(), "atime"),
                        (["ctime", "status"].as_slice(), "ctime"),
                    ]
                    .into_iter()
                    .filter(|(names, _)| names.iter().any(|name| name.starts_with(value)))
                    .map(|(_, key)| key);
                    match (keys.next(), keys.next()) {
                        (Some(key), None) => key,
                        _ => {
                            return err_out(
                                &format!("du: invalid argument '{value}' for '--time'\n"),
                                1,
                            );
                        }
                    }
                } else {
                    "mtime"
                });
                break;
            }
            if attached.is_some() {
                return err_out(
                    &format!("du: option '--{flag}' does not accept an argument\n"),
                    1,
                );
            }
            match flag {
                "a" | "all" => all = true,
                "s" | "summarize" => summary_only = true,
                "c" | "total" => show_total = true,
                "h" | "human-readable" => format = Some(DuFormat::Human(1024)),
                "si" => format = Some(DuFormat::Human(1000)),
                "k" | "m" => {
                    format = Some(DuFormat::Blocks(
                        if flag == "k" { 1024 } else { 1048576 },
                        String::new(),
                    ))
                }
                "b" | "bytes" => {
                    apparent = true;
                    format = Some(DuFormat::Blocks(1, String::new()));
                }
                "apparent-size" => apparent = true,
                "l" | "count-links" => count_links = true,
                "0" | "null" => null_output = true,
                "inodes" => inodes = true,
                "D" | "H" | "dereference-args" => deref_mode = 'H',
                "L" | "dereference" => deref_mode = 'L',
                "P" | "no-dereference" => deref_mode = 'P',
                "S" | "separate-dirs" => separate = true,
                "x" | "one-file-system" => one_fs = true,
                "help" => help = true,
                _ => {
                    return err_out(
                        &format!(
                            "du: unrecognized option '{}{flag}'\n",
                            if flag.chars().count() == 1 { "-" } else { "--" }
                        ),
                        1,
                    );
                }
            }
            if long || rest.is_empty() {
                break;
            }
        }
    }
    if all && summary_only {
        return err_out("du: cannot combine --all and --summarize\n", 1);
    }
    if summary_only && max_depth.is_some_and(|d| d != 0) {
        return err_out("du: --summarize conflicts with --max-depth\n", 1);
    }
    if help {
        return ok_out(concat!(
            "Usage: du [OPTION]... [--] [FILE]...\n",
            "Report provider allocation; unknown allocation is an error, never logical size.\n",
            "  -a, --all                 report files as well as directories\n",
            "  -s, --summarize           report each operand only\n",
            "  -c, --total               report a complete grand total\n",
            "  -h, --human-readable      upward-rounded base-1024 units\n",
            "      --si                 upward-rounded base-1000 units\n",
            "  -k / -m                  report 1024 / 1048576 byte units\n",
            "  -B, --block-size=SIZE     positive integer with optional K/M/G/T/P suffix\n",
            "  -b, --bytes               apparent size in bytes\n",
            "      --apparent-size      file/link lengths, zero directory contribution\n",
            "  -d, --max-depth=N         reporting depth only; traversal still bounded\n",
            "  -l, --count-links         count every file and directory alias\n",
            "  -0, --null                terminate records with NUL instead of newline\n",
            "      --inodes             count entries instead of bytes\n",
            "      --exclude=PATTERN    exclude matching paths\n",
            "  -X, --exclude-from=FILE   read newline-separated exclusion patterns\n",
            "      --files0-from=FILE    read NUL-separated operands (- for stdin)\n",
            "  -D, -H, --dereference-args follow operand symlinks\n",
            "  -L, --dereference         follow all symlinks\n",
            "  -P, --no-dereference      count symlinks themselves (default)\n",
            "  -S, --separate-dirs       omit subdirectory usage from directory rows\n",
            "  -t, --threshold=SIZE      report sizes >= SIZE, or <= abs(negative SIZE)\n",
            "  -x, --one-file-system     skip directories on other devices\n",
            "      --time[=WORD]         newest included mtime, or atime/access/use/ctime/status\n",
            "      --time-style=STYLE    full-iso, long-iso, iso, or +strftime format\n",
            "No mutation calls by this command; content reads only for operand/exclusion lists.\n",
            "Incomplete totals are suppressed. Unknown identities count independently.\n",
            "Traversal and output limits apply; adapters may have their own side effects.\n",
        ));
    }
    if files0_from.is_some() && !targets.is_empty() {
        return err_out("du: file operands cannot be combined with --files0-from\n", 1);
    }
    let time_format = if time_key.is_some() {
        if let Some(format) = time_style.strip_prefix('+') {
            format
        } else {
            let mut styles = ["full-iso", "long-iso", "iso"]
                .into_iter()
                .filter(|style| style.starts_with(time_style));
            match (styles.next(), styles.next()) {
                (Some("full-iso"), None) => "%F %T.%N %z",
                (Some("long-iso"), None) => "%F %H:%M",
                (Some("iso"), None) => "%F",
                _ => {
                    return err_out(
                        &format!("du: invalid argument '{time_style}' for '--time-style'\n"),
                        1,
                    );
                }
            }
        }
    } else {
        ""
    };
    let format = format.unwrap_or_else(|| {
        ["DU_BLOCK_SIZE", "BLOCK_SIZE", "BLOCKSIZE"]
            .iter()
            .find_map(|k| env.get(*k))
            .and_then(|v| parse_du_size(v, false).ok())
            .unwrap_or_else(|| {
                DuFormat::Blocks(
                    if env.contains_key("POSIXLY_CORRECT") {
                        512
                    } else {
                        1024
                    },
                    String::new(),
                )
            })
    });

    for xf in &exclude_files {
        let p = absolute_operand(cwd, xf);
        let input = if xf == "-" {
            if crate::vfs::stream_byte_len(stdin.text) > budget.limits.max_input_bytes {
                Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                    "maxInputBytes", budget.limits.max_input_bytes,
                )))
            } else {
                let mut bytes = Vec::new();
                stdin.file.as_ref().map_or(Ok(()), |source| source.admit_bounded_read())
                    .and_then(|()| stdin.append_bytes(&mut bytes))
                    .map(|()| bytes)
            }
        } else {
            collect_operand(fs, budget, &p)
        };
        let bytes = match input {
            Ok(bytes) => bytes,
            Err(e) => {
                if p.is_empty() {
                    return err_out("du: no such file or directory ''\n", 1);
                }
                let error = copy_error(&e, "readFile", &p);
                return err_out(
                    &format!(
                        "du: {}\n",
                        error
                            .split_once(": ")
                            .map_or(error.as_str(), |(_, msg)| msg)
                    ),
                    1,
                );
            }
        };
        let text = String::from_utf8_lossy(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes));
        excludes.extend(text.split_terminator('\n').map(str::to_owned));
    }

    let excludes: Vec<_> = excludes
        .iter()
        .map(|s| du_exclude::Pattern::new(&stream_string_to_bytes(s)))
        .collect();
    let input_memory = budget.alloc_guard.scope();
    let names = if let Some(source) = files0_from {
        let mut read = || -> Result<String, String> {
            let limit = budget.limits.max_input_bytes;
            let too_large = || {
                budget.record_exceeded(crate::ShellLimits::limit_error("maxInputBytes", limit))
            };
            let bytes = if source == "-" {
                let mut bytes = Vec::new();
                let mut chunk = Vec::new();
                loop {
                    budget.check_cancelled()?;
                    stdin.next_stdin_chunk(&mut chunk)?;
                    if chunk.is_empty() {
                        break;
                    }
                    if chunk.len() > limit.saturating_sub(bytes.len()) {
                        return Err(too_large());
                    }
                    input_memory
                        .reserve(chunk.len().saturating_mul(4))
                        .map_err(|e| budget.record_exceeded(e))?;
                    bytes.extend_from_slice(&chunk);
                }
                bytes
            } else {
                let bytes = collect_operand(fs, budget, &absolute_operand(cwd, source))?;
                input_memory
                    .reserve(bytes.len().saturating_mul(4))
                    .map_err(|e| budget.record_exceeded(e))?;
                bytes
            };
            Ok(bytes_to_stream_string(&bytes))
        };
        match read() {
            Ok(names) => Some(names),
            Err(error) => return err_out(&format!("du: {error}\n"), 1),
        }
    } else {
        None
    };
    if targets.is_empty() && names.is_none() {
        targets.push(".".to_string());
    }
    let eff_depth = if summary_only { Some(0) } else { max_depth };
    let term = if null_output { "\0" } else { "\n" };

    let output_memory = budget.alloc_guard.scope();
    let emit_line = |amt: u64,
                     time: Option<i128>,
                     disp: &str,
                     out: &mut String|
     -> Result<(), String> {
        if let Some(th) = threshold {
            let signed = amt as i64;
            if th >= 0 {
                if signed < th {
                    return Ok(());
                }
            } else if signed > -th {
                return Ok(());
            }
        }
        let val = if inodes {
            amt.to_string()
        } else {
            format_du_amount(amt, &format)
        };
        let mut date = String::new();
        if time_key.is_some() {
            let ns = time.unwrap_or(0);
            let seconds = i64::try_from(ns.div_euclid(1_000_000_000))
                .map_err(|_| "du: invalid filesystem timestamp".to_string())?;
            let (offset, label) =
                super::coreutils::parse_tz_spec(env.get("TZ").map(String::as_str), false, seconds);
            date = super::coreutils::render_date_format(
                time_format,
                seconds,
                ns.rem_euclid(1_000_000_000) as u32,
                offset,
                &label,
                budget,
            )?;
            date.pop();
            date.push('\t');
        }
        let row_bytes = val
            .len()
            .saturating_add(date.len())
            .saturating_add(disp.len())
            .saturating_add(2);
        if row_bytes > budget.remaining_output_bytes().saturating_sub(out.len()) {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        let needed = out.len() + row_bytes;
        if needed > out.capacity() {
            let capacity = out.capacity().saturating_mul(2)
                .min(budget.remaining_output_bytes())
                .min(out.capacity().saturating_add(output_memory.remaining_bytes()))
                .max(needed);
            output_memory.reserve(capacity - out.capacity())
                .map_err(|e| budget.record_exceeded(e))?;
            out.try_reserve_exact(capacity - out.len())
                .map_err(|_| "du: cannot allocate output".to_string())?;
        }
        out.push_str(&val);
        out.push('\t');
        out.push_str(&date);
        out.push_str(disp);
        out.push_str(term);
        Ok(())
    };

    // Space comes from metadata. Deduplication uses a provider-qualified storage identity.
    enum Visit {
        Entry(String, String),
        Finish(String, Option<crate::vfs::fuse::FuseStorageIdentity>),
    }
    let mut out = String::new();
    let mut stderr = String::new();
    let mut seen = std::collections::HashSet::new();
    #[derive(Clone, Copy)]
    struct Usage {
        amount: Option<u64>,
        time: Option<i128>,
    }
    let mut total = Usage {
        amount: Some(0),
        time: None,
    };
    const MAX_AMOUNT: u64 = (1 << 53) - 1;
    let add = |amount: &mut Usage, child: Usage, disp: &str, errors: &mut String| {
        amount.time = amount.time.max(child.time);
        amount.amount = match (amount.amount, child.amount) {
            (Some(a), Some(b)) if a <= MAX_AMOUNT - b => Some(a + b),
            (Some(_), Some(_)) => {
                errors.push_str(&format!(
                    "du: {}: aggregate exceeds safe integer range; total suppressed\n",
                    tree_json_escape(disp)
                ));
                None
            }
            _ => None,
        };
    };
    let check_output = |out: &str, errors: &str| -> Result<(), String> {
        budget.check_cancelled()?;
        if out.len().saturating_add(errors.len()) > budget.remaining_output_bytes()
            && crate::vfs::stream_byte_len(out)
                .saturating_add(crate::vfs::stream_byte_len(errors))
                > budget.remaining_output_bytes()
        {
            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                "maxOutputBytes",
                budget.limits.max_output_bytes,
            )));
        }
        Ok(())
    };
    // Split lazily: even a list containing only NULs does not allocate a name vector.
    for operand in targets.iter().map(String::as_str).chain(
        names.as_deref().into_iter().flat_map(|s| s.split_terminator('\0')),
    ) {
        if let Err(error) = check_output(&out, &stderr) {
            return err_out(&error, 1);
        }
        if operand.is_empty() {
            stderr.push_str("du: invalid zero-length file name\n");
            total.amount = None;
            continue;
        }
        if files0_from == Some("-") && operand == "-" {
            stderr.push_str("du: '-' cannot name a file when reading names from standard input\n");
            total.amount = None;
            continue;
        }
        let mut pending = vec![Visit::Entry(
            absolute_operand(cwd, operand),
            operand.into(),
        )];
        let mut ancestors = std::collections::HashSet::new();
        let mut dirs: Vec<(Usage, Usage)> = Vec::new(); // recursive total and direct children
        let mut root_device = None;
        while let Some(visit) = pending.pop() {
            if let Err(error) = check_output(&out, &stderr) {
                return err_out(&error, 1);
            }
            let (disp, amount, own, is_dir) = match visit {
                Visit::Finish(disp, id) => {
                    if let Some(id) = id {
                        ancestors.remove(&id);
                    }
                    let (amount, own) = dirs.pop().unwrap();
                    (disp, amount, own, true)
                }
                Visit::Entry(full, disp) => {
                    if !excludes.is_empty() {
                        let units = stream_string_to_bytes(&disp);
                        if excludes.iter().any(|pat| pat.matches(&units)) {
                            continue;
                        }
                    }
                    let depth = dirs.len();
                    let inspect = |follow, syscall| {
                        let mut options = budget.fuse_path_options(&full)?;
                        options.follow_final = follow;
                        let mut entry =
                            resolve_fuse_path(fs, &stream_string_to_bytes(&full), &options)
                                .map_err(|e| copy_error(&e, syscall, &full))?;
                        let identity = fs.storage_identity(entry.entry.ino, &options.operation);
                        let identity = combine_cleanup(identity, entry.forget())?;
                        Ok::<_, String>((identity, entry.entry.stat))
                    };
                    let stat = inspect(false, "lstat").and_then(|entry| {
                        if entry.1.metadata.kind == crate::vfs::VfsEntryKind::Symlink
                            && (deref_mode == 'L' || deref_mode == 'H' && depth == 0)
                        {
                            inspect(true, "stat")
                        } else {
                            Ok(entry)
                        }
                    });
                    let mut failure = |message: &str| {
                        stderr.push_str(&format!("du: {}: {message}\n", tree_json_escape(&disp)));
                    };
                    let (identity, stat) = match stat {
                        Ok(s) => s,
                        Err(err) => {
                            failure(err.split_once(": ").map_or(err.as_str(), |(_, msg)| msg));
                            if let Some((amount, own)) = dirs.last_mut() {
                                amount.amount = None;
                                own.amount = None;
                            }
                            total.amount = None;
                            continue;
                        }
                    };
                    let time = match time_key {
                        Some("atime") => stat.atime_ns,
                        Some("ctime") => stat.ctime_ns,
                        Some(_) => stat.mtime_ns,
                        None => None,
                    };
                    let stat = stat.metadata;
                    let is_dir = stat.kind == crate::vfs::VfsEntryKind::Directory;
                    if one_fs && is_dir {
                        if depth == 0 {
                            root_device = stat.identity.clone();
                        }
                        let Some((root, device)) = root_device.as_ref().zip(stat.identity.as_ref())
                        else {
                            failure(
                                "device identity unknown; cannot restrict traversal to one filesystem",
                            );
                            if let Some((amount, _)) = dirs.last_mut() {
                                amount.amount = None;
                            }
                            total.amount = None;
                            continue;
                        };
                        if !root.same_filesystem(device) {
                            continue;
                        }
                    }
                    if is_dir && identity.as_ref().is_some_and(|id| ancestors.contains(id)) {
                        failure("directory cycle detected");
                        if let Some((amount, own)) = dirs.last_mut() {
                            amount.amount = None;
                            own.amount = None;
                        }
                        total.amount = None;
                        continue;
                    }
                    let bytes = if inodes {
                        Some(1)
                    } else if apparent {
                        Some(if is_dir { 0 } else { stat.size })
                    } else {
                        stat.allocated_bytes
                    };
                    let mut amount = bytes.filter(|v| *v <= MAX_AMOUNT);
                    if amount.is_none() {
                        failure(&format!(
                            "{} {}; total suppressed",
                            if apparent {
                                "apparent size"
                            } else {
                                "allocated bytes"
                            },
                            if bytes.is_some() {
                                "invalid"
                            } else {
                                "unknown"
                            }
                        ));
                    }
                    if time_key.is_some() && time.is_none() {
                        failure("timestamp unavailable; total suppressed");
                        amount = None;
                    }
                    if !count_links
                        && let Some(id) = &identity
                        && !seen.insert(id.clone())
                    {
                        if amount.is_none() {
                            if let Some((amount, own)) = dirs.last_mut() {
                                amount.amount = None;
                                own.amount = None;
                            }
                            total.amount = None;
                        }
                        continue;
                    }
                    let amount = Usage { amount, time };
                    if is_dir {
                        let listing = directory_entries(fs, budget, &full)
                            .map(|mut entries| {
                                entries.sort_unstable_by(|a, b| a.name.cmp(&b.name));
                                entries
                                    .into_iter()
                                    .map(|entry| bytes_to_stream_string(&entry.name))
                                    .collect::<Vec<_>>()
                            })
                            .map_err(|e| copy_error(&e, "readdir", &full))
                            .and_then(|names| {
                                if names.iter().any(|n| {
                                    matches!(n.as_str(), "" | "." | "..")
                                        || n.contains(['/', '\0'])
                                }) || names.windows(2).any(|pair| pair[0] == pair[1])
                                {
                                    return Err("invalid or duplicate directory entry name".into());
                                }
                                Ok(names)
                            });
                        match listing {
                            Ok(names) => {
                                if let Some(id) = &identity {
                                    ancestors.insert(id.clone());
                                }
                                pending.push(Visit::Finish(disp.clone(), identity));
                                dirs.push((amount, amount));
                                for name in names.into_iter().rev() {
                                    let child = |parent: &str| {
                                        format!(
                                            "{parent}{}{name}",
                                            if parent.ends_with('/') { "" } else { "/" }
                                        )
                                    };
                                    pending.push(Visit::Entry(child(&full), child(&disp)));
                                }
                                continue;
                            }
                            Err(err) => {
                                failure(err.split_once(": ").map_or(err.as_str(), |(_, msg)| msg));
                                if let Some((amount, _)) = dirs.last_mut() {
                                    amount.amount = None;
                                }
                                total.amount = None;
                                continue;
                            }
                        }
                    }
                    (disp, amount, amount, false)
                }
            };
            let depth = dirs.len();
            let reported = if separate { own } else { amount };
            if (depth == 0 || (eff_depth.is_none_or(|d| (depth as i64) <= d) && (is_dir || all)))
                && let Some(n) = reported.amount
                && let Err(e) = emit_line(n, reported.time, &disp, &mut out)
            {
                return err_out(&format!("du: {e}\n"), 1);
            }
            if let Some((sum, direct)) = dirs.last_mut() {
                add(sum, amount, &disp, &mut stderr);
                if separate && !is_dir {
                    add(direct, amount, &disp, &mut stderr);
                }
            } else if show_total {
                add(&mut total, amount, "total", &mut stderr);
            }
        }
    }
    if show_total
        && let Some(n) = total.amount
        && let Err(e) = emit_line(n, total.time, "total", &mut out)
    {
        return err_out(&format!("du: {e}\n"), 1);
    }
    if let Err(error) = check_output(&out, &stderr) {
        return err_out(&error, 1);
    }
    BuiltinOutcome {
        stdout: out,
        exit_code: i32::from(!stderr.is_empty()),
        stderr,
    }
}

fn parse_df_block_size(spec: &str) -> Option<(u64, String)> {
    let cleaned = spec.trim().strip_prefix('\'').unwrap_or(spec.trim());
    if cleaned.is_empty() {
        return None;
    }
    let bytes = cleaned.as_bytes();
    let mut idx = 0usize;
    while idx < bytes.len() && bytes[idx].is_ascii_digit() {
        idx += 1;
    }
    let digits = &cleaned[..idx];
    let rest = &cleaned[idx..];
    let mut unit_char: Option<char> = None;
    let mut suffix = "";
    if !rest.is_empty() {
        let mut chars = rest.chars();
        let first = chars.next().unwrap();
        let up = first.to_ascii_uppercase();
        if "KMGTPE".contains(up) {
            unit_char = Some(up);
            suffix = chars.as_str();
        } else {
            return None;
        }
    }
    if digits.is_empty() && unit_char.is_none() {
        return None;
    }
    let suffix_lower = suffix.to_ascii_lowercase();
    if !matches!(suffix_lower.as_str(), "" | "b" | "ib") {
        return None;
    }
    let count: u64 = if digits.is_empty() {
        1
    } else {
        digits.parse().ok().filter(|&n| n >= 1)?
    };
    let base: u64 = if suffix_lower == "b" { 1000 } else { 1024 };
    let exp: u32 = match unit_char {
        None => 0,
        Some('K') => 1,
        Some('M') => 2,
        Some('G') => 3,
        Some('T') => 4,
        Some('P') => 5,
        Some('E') => 6,
        _ => return None,
    };
    let factor = base.checked_pow(exp)?;
    let size = count.checked_mul(factor)?;
    if size == 0 {
        return None;
    }
    let label = if let Some(u) = unit_char {
        format!(
            "{count}{u}{}-blocks",
            if suffix_lower == "b" { "B" } else { "" }
        )
    } else {
        format!("{size}-blocks")
    };
    Some((size, label))
}

fn format_df_human(bytes: u64, base: u64) -> String {
    if bytes == 0 {
        return "0".to_string();
    }
    let units = if base == 1024 {
        ["B", "K", "M", "G", "T", "P"]
    } else {
        ["B", "k", "M", "G", "T", "P"]
    };
    let mut val = bytes as f64;
    let base_f = base as f64;
    let mut u = 0usize;
    while val >= base_f && u + 1 < units.len() {
        val /= base_f;
        u += 1;
    }
    if u == 0 {
        format!("{}", val.ceil() as u64)
    } else if val < 10.0 {
        format!("{val:.1}{}", units[u])
    } else {
        format!("{}{}", val.ceil() as u64, units[u])
    }
}

#[cfg(test)]
mod df_static_output;

fn compute_df_vfs_usage(
    root_path: &str,
    mount_targets: &[&str],
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<(u64, u64), String> {
    let mut used_bytes: u64 = 4096;
    let mut used_inodes: u64 = 1;
    if root_path == "/tmp" {
        match operand_stat(fs, budget, root_path, true) {
            // The synthetic mount exists even before its directory is created.
            Err(error) if error.starts_with("ENOENT:") => return Ok((used_bytes, used_inodes)),
            Err(error) => return Err(error),
            Ok(_) => {}
        }
    }
    let mut queue = std::collections::VecDeque::new();
    queue.push_back(root_path.to_string());
    while let Some(cur) = queue.pop_front() {
        let mut entries = directory_entries(fs, budget, &cur)?;
        entries.sort_by(|a, b| a.name.cmp(&b.name));
        for entry in entries {
            let name = bytes_to_stream_string(&entry.name);
            let child = if cur == "/" {
                format!("/{name}")
            } else {
                format!("{cur}/{name}")
            };
            if mount_targets.contains(&child.as_str()) {
                continue;
            }
            let st = operand_stat(fs, budget, &child, false)?.metadata;
            used_inodes += 1;
            if st.kind == VfsEntryKind::Directory {
                used_bytes += 4096;
                queue.push_back(child);
            } else {
                used_bytes += st.size;
            }
        }
    }
    Ok((used_bytes, used_inodes))
}

fn cmd_df(
    args: &[String],
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    const VALID_FIELDS: &[&str] = &[
        "source", "fstype", "itotal", "iused", "iavail", "ipcent", "size", "used", "avail",
        "pcent", "file", "target",
    ];
    let posixly_correct = env.contains_key("POSIXLY_CORRECT");
    let mut show_all = false;
    let mut scale_mode = "blocks";
    let mut block_size: u64 = if posixly_correct { 512 } else { 1024 };
    let mut block_header = if posixly_correct {
        "512-blocks".to_string()
    } else {
        "1K-blocks".to_string()
    };
    let mut show_inodes = false;
    let mut portability = false;
    let mut print_type = false;
    let mut show_total = false;
    let mut output_fields: Option<Vec<String>> = None;
    let mut include_types: Vec<String> = Vec::new();
    let mut exclude_types: Vec<String> = Vec::new();
    let mut operands: Vec<String> = Vec::new();
    let mut end_of_options = false;

    if let Some(env_block) = env
        .get("DF_BLOCK_SIZE")
        .or_else(|| env.get("BLOCK_SIZE"))
        .or_else(|| env.get("BLOCKSIZE"))
        && !env_block.is_empty()
    {
        if env_block == "human-readable" {
            scale_mode = "human-1024";
        } else if env_block == "si" {
            scale_mode = "human-1000";
        } else if let Some((sz, lbl)) = parse_df_block_size(env_block) {
            block_size = sz;
            block_header = lbl;
        }
    }

    let output_conflict = |flag| {
        err_out(
            &format!(
                "df: options -{flag} and --output are mutually exclusive\nTry 'df --help' for more information.\n"
            ),
            1,
        )
    };
    let mut i = 0usize;
    while i < args.len() {
        let arg = match args[i].as_str() {
            "--inodes" if !end_of_options => "-i",
            "--portability" if !end_of_options => "-P",
            "--print-type" if !end_of_options => "-T",
            arg => arg,
        };
        if !end_of_options && arg == "--" {
            end_of_options = true;
            i += 1;
            continue;
        }
        if !end_of_options && arg == "--help" {
            return ok_out(concat!(
                "Usage: df [OPTION]... [FILE]...\n",
                "Show information about the file system on which each FILE resides,\n",
                "or all file systems by default (Sandbox VFS-ish/GNU).\n\n",
                "  -a, --all             include pseudo, duplicate, inaccessible file systems\n",
                "  -B, --block-size=SIZE  scale sizes by SIZE before printing them\n",
                "  -h, --human-readable  print sizes in powers of 1024 (e.g., 1023M)\n",
                "  -H, --si              print sizes in powers of 1000 (e.g., 1.1G)\n",
                "  -i, --inodes          list inode information instead of block usage\n",
                "  -k                    like --block-size=1K\n",
                "  -l, --local           limit listing to local file systems\n",
                "  -m                    like --block-size=1M\n",
                "      --no-sync         do not invoke sync before getting usage info (default)\n",
                "      --output[=FIELD_LIST]  use the output format defined by FIELD_LIST\n",
                "  -P, --portability     use the POSIX output format\n",
                "      --sync            invoke sync before getting usage info\n",
                "      --total           elide all entries insignificant to available space,\n",
                "                          and produce a grand total\n",
                "  -t, --type=TYPE       limit listing to file systems of type TYPE\n",
                "  -T, --print-type      print file system type\n",
                "  -x, --exclude-type=TYPE   limit listing to file systems not of type TYPE\n",
                "      --help            display this help and exit\n",
                "      --version         output version information and exit\n",
            ));
        }
        if !end_of_options && arg == "--version" {
            return ok_out(
                "df (Sandbox VFS-ish/GNU coreutils) 9.7\nPackaged by Safe-Bash (Sandbox VFS-ish/GNU runtime)\n",
            );
        }
        if !end_of_options && arg.starts_with("--") && arg.len() > 2 {
            if arg == "--all" {
                show_all = true;
            } else if arg == "--human-readable" {
                scale_mode = "human-1024";
            } else if arg == "--si" {
                scale_mode = "human-1000";
            } else if arg == "--local" || arg == "--sync" || arg == "--no-sync" {
            } else if arg == "--total" {
                show_total = true;
            } else if arg == "--output" || arg.starts_with("--output=") {
                if show_inodes || portability || print_type {
                    return output_conflict(if show_inodes {
                        'i'
                    } else if portability {
                        'P'
                    } else {
                        'T'
                    });
                }
                let fields = output_fields.get_or_insert_with(Vec::new);
                if let Some(list) = arg.strip_prefix("--output=") {
                    for field in list.split(',') {
                        let reason = if !VALID_FIELDS.contains(&field) {
                            "unknown"
                        } else if fields.iter().any(|f| f == field) {
                            "used more than once"
                        } else {
                            fields.push(field.to_owned());
                            continue;
                        };
                        let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
                            .iter()
                            .find_map(|k| env.get(*k).filter(|v| !v.is_empty()));
                        let quoted = super::coreutils::fmt_quote::quote(
                            field,
                            false,
                            matches!(locale.map(String::as_str), Some("C.UTF-8" | "C.utf8")),
                        );
                        return err_out(
                            &format!(
                                "df: option --output: field {quoted} {reason}\nTry 'df --help' for more information.\n"
                            ),
                            1,
                        );
                    }
                }
            } else if arg == "--block-size" || arg.starts_with("--block-size=") {
                let val = if arg == "--block-size" {
                    i += 1;
                    args.get(i).map(|s| s.as_str())
                } else {
                    Some(&arg["--block-size=".len()..])
                };
                let Some((sz, lbl)) = val.and_then(parse_df_block_size) else {
                    return err_out(
                        &format!(
                            "df: invalid --block-size argument '{}'\n",
                            val.unwrap_or("")
                        ),
                        1,
                    );
                };
                scale_mode = "blocks";
                block_size = sz;
                block_header = lbl;
            } else if arg == "--type" || arg.starts_with("--type=") {
                let val = if arg == "--type" {
                    i += 1;
                    args.get(i).map(|s| s.as_str())
                } else {
                    Some(&arg["--type=".len()..])
                };
                let Some(v) = val.filter(|s| !s.is_empty()) else {
                    return err_out("df: option '--type' requires an argument\n", 1);
                };
                if !include_types.contains(&v.to_string()) {
                    include_types.push(v.to_string());
                }
            } else if arg == "--exclude-type" || arg.starts_with("--exclude-type=") {
                let val = if arg == "--exclude-type" {
                    i += 1;
                    args.get(i).map(|s| s.as_str())
                } else {
                    Some(&arg["--exclude-type=".len()..])
                };
                let Some(v) = val.filter(|s| !s.is_empty()) else {
                    return err_out("df: option '--exclude-type' requires an argument\n", 1);
                };
                if !exclude_types.contains(&v.to_string()) {
                    exclude_types.push(v.to_string());
                }
            } else {
                return err_out(&format!("df: unrecognized option '{arg}'\n"), 1);
            }
            i += 1;
            continue;
        }
        if !end_of_options && arg.starts_with('-') && arg.len() > 1 {
            let chars: Vec<char> = arg[1..].chars().collect();
            let mut j = 0usize;
            while j < chars.len() {
                if output_fields.is_some() && matches!(chars[j], 'i' | 'P' | 'T') {
                    return output_conflict(chars[j]);
                }
                match chars[j] {
                    'a' => show_all = true,
                    'h' => scale_mode = "human-1024",
                    'H' => scale_mode = "human-1000",
                    'i' => show_inodes = true,
                    'k' => {
                        scale_mode = "blocks";
                        block_size = 1024;
                        block_header = if portability {
                            "1024-blocks".to_string()
                        } else {
                            "1K-blocks".to_string()
                        };
                    }
                    'm' => {
                        scale_mode = "blocks";
                        block_size = 1024 * 1024;
                        block_header = "1M-blocks".to_string();
                    }
                    'l' => {}
                    'P' => {
                        portability = true;
                        if block_size == 1024 && !posixly_correct {
                            block_header = "1024-blocks".to_string();
                        }
                    }
                    'T' => print_type = true,
                    'B' => {
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            Some(rest)
                        } else {
                            i += 1;
                            args.get(i).cloned()
                        };
                        let Some((sz, lbl)) = val.as_deref().and_then(parse_df_block_size) else {
                            return err_out(
                                &format!(
                                    "df: invalid -B argument '{}'\n",
                                    val.as_deref().unwrap_or("")
                                ),
                                1,
                            );
                        };
                        scale_mode = "blocks";
                        block_size = sz;
                        block_header = lbl;
                        break;
                    }
                    't' => {
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            Some(rest)
                        } else {
                            i += 1;
                            args.get(i).cloned()
                        };
                        let Some(v) = val.filter(|s| !s.is_empty()) else {
                            return err_out("df: option requires an argument -- 't'\n", 1);
                        };
                        if !include_types.contains(&v) {
                            include_types.push(v);
                        }
                        break;
                    }
                    'x' => {
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            Some(rest)
                        } else {
                            i += 1;
                            args.get(i).cloned()
                        };
                        let Some(v) = val.filter(|s| !s.is_empty()) else {
                            return err_out("df: option requires an argument -- 'x'\n", 1);
                        };
                        if !exclude_types.contains(&v) {
                            exclude_types.push(v);
                        }
                        break;
                    }
                    ch => return err_out(&format!("df: invalid option -- '{ch}'\n"), 1),
                }
                j += 1;
            }
            i += 1;
            continue;
        }
        operands.push(arg.to_owned());
        i += 1;
    }

    for t in &include_types {
        if exclude_types.contains(t) {
            return err_out(
                &format!("df: file system type '{t}' both selected and excluded\n"),
                1,
            );
        }
    }

    let is_custom_output = output_fields.is_some();
    let active_fields: Vec<String> = if let Some(cols) = output_fields {
        if cols.is_empty() {
            VALID_FIELDS.iter().map(|s| (*s).to_string()).collect()
        } else {
            cols
        }
    } else if show_inodes {
        if print_type {
            vec![
                "source", "fstype", "itotal", "iused", "iavail", "ipcent", "target",
            ]
        } else {
            vec!["source", "itotal", "iused", "iavail", "ipcent", "target"]
        }
        .into_iter()
        .map(String::from)
        .collect()
    } else if print_type {
        vec![
            "source", "fstype", "size", "used", "avail", "pcent", "target",
        ]
        .into_iter()
        .map(String::from)
        .collect()
    } else {
        vec!["source", "size", "used", "avail", "pcent", "target"]
            .into_iter()
            .map(String::from)
            .collect()
    };

    #[derive(Clone)]
    struct DfMount {
        source: &'static str,
        fstype: &'static str,
        target: &'static str,
        total_bytes: u64,
        used_bytes: u64,
        total_inodes: u64,
        used_inodes: u64,
        pseudo: bool,
    }

    let mount_targets = ["/", "/tmp", "/proc"];
    let ((root_used_b, root_used_i), (tmp_used_b, tmp_used_i)) = if active_fields.iter().any(|field| {
        matches!(field.as_str(), "used" | "avail" | "pcent" | "iused" | "iavail" | "ipcent")
    }) {
        let root = match compute_df_vfs_usage("/", &mount_targets, fs, budget) {
            Ok(usage) => usage,
            Err(error) => return err_out(&format!("df: {error}\n"), 1),
        };
        let tmp = match compute_df_vfs_usage("/tmp", &mount_targets, fs, budget) {
            Ok(usage) => usage,
            Err(error) => return err_out(&format!("df: {error}\n"), 1),
        };
        (root, tmp)
    } else {
        // Static columns (including totals) never display these usage counters.
        ((0, 0), (0, 0))
    };
    let root_total_b: u64 = 1024 * 1024 * 1024;
    let root_total_i: u64 = 1_048_576;
    let tmp_total_b: u64 = 256 * 1024 * 1024;
    let tmp_total_i: u64 = 262_144;

    let mounts = [
        DfMount {
            source: "sandbox-vfs",
            fstype: "vfs",
            target: "/",
            total_bytes: root_total_b,
            used_bytes: root_used_b.min(root_total_b),
            total_inodes: root_total_i,
            used_inodes: root_used_i.min(root_total_i),
            pseudo: false,
        },
        DfMount {
            source: "tmpfs",
            fstype: "tmpfs",
            target: "/tmp",
            total_bytes: tmp_total_b,
            used_bytes: tmp_used_b.min(tmp_total_b),
            total_inodes: tmp_total_i,
            used_inodes: tmp_used_i.min(tmp_total_i),
            pseudo: false,
        },
        DfMount {
            source: "proc",
            fstype: "proc",
            target: "/proc",
            total_bytes: 0,
            used_bytes: 0,
            total_inodes: 0,
            used_inodes: 0,
            pseudo: true,
        },
    ];

    let mut stderr = String::new();
    let mut exit_code = 0;
    let mut selected: Vec<(DfMount, String)> = Vec::new();

    if !operands.is_empty() {
        for op in &operands {
            let resolved = resolve_posix_path(cwd, op);
            let needs_walk = op.len() > 1
                && (op.ends_with('/') || op.ends_with("/.") || op.contains("/./"))
                || op.split('/').any(|part| part == "..");
            let entry = if op.is_empty() {
                Err("ENOENT: empty path".into())
            } else if !needs_walk && mounts.iter().any(|m| m.target == resolved) {
                Ok(resolved)
            } else {
                display_metadata(fs, budget, &absolute_operand(cwd, op), true)
                    .map(|(path, _)| path)
            };
            let resolved = match entry {
                Ok(path) => path,
                Err(error) => {
                    let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
                        .iter()
                        .find_map(|k| env.get(*k).filter(|v| !v.is_empty()));
                    let name = super::coreutils::fmt_quote::filename(
                        op,
                        matches!(locale.map(String::as_str), Some("C.UTF-8" | "C.utf8")),
                    );
                    let reason = super::coreutils::file_error_reason(&error);
                    stderr.push_str(&format!("df: {name}: {reason}\n"));
                    exit_code = 1;
                    continue;
                }
            };
            let mut best = mounts[0].clone();
            for m in &mounts {
                if resolved == m.target
                    || (m.target != "/" && resolved.starts_with(&format!("{}/", m.target)))
                {
                    if m.target.len() >= best.target.len() {
                        best = m.clone();
                    }
                }
            }
            selected.push((best, op.clone()));
        }
    } else {
        for m in &mounts {
            if !show_all && m.pseudo {
                continue;
            }
            selected.push((m.clone(), m.target.to_string()));
        }
    }

    let filtered: Vec<(DfMount, String)> = selected
        .into_iter()
        .filter(|(m, _)| {
            (include_types.is_empty() || include_types.iter().any(|t| t == m.fstype))
                && !exclude_types.iter().any(|t| t == m.fstype)
        })
        .collect();

    if filtered.is_empty() {
        if exit_code == 0 {
            stderr.push_str("df: no file systems processed\n");
            exit_code = 1;
        }
        return BuiltinOutcome {
            stdout: String::new(),
            stderr,
            exit_code,
        };
    }

    let format_size = |bytes: u64| -> String {
        if scale_mode == "human-1024" {
            format_df_human(bytes, 1024)
        } else if scale_mode == "human-1000" {
            format_df_human(bytes, 1000)
        } else {
            bytes.div_ceil(block_size).to_string()
        }
    };

    let format_pct = |used: u64, total: u64| -> String {
        if total == 0 {
            "-".to_string()
        } else {
            let pct = ((used as f64 / total as f64) * 100.0).ceil() as u64;
            let clamped = pct.clamp(if used > 0 { 1 } else { 0 }, 100);
            format!("{clamped}%")
        }
    };

    let header_row: Vec<String> = active_fields
        .iter()
        .map(|f| match f.as_str() {
            "source" => "Filesystem".to_string(),
            "fstype" => "Type".to_string(),
            "itotal" => "Inodes".to_string(),
            "iused" => "IUsed".to_string(),
            "iavail" => "IFree".to_string(),
            "ipcent" => "IUse%".to_string(),
            "size" => {
                if scale_mode == "human-1024" || scale_mode == "human-1000" {
                    "Size".to_string()
                } else {
                    block_header.clone()
                }
            }
            "used" => "Used".to_string(),
            "avail" => {
                if portability && !is_custom_output {
                    "Available".to_string()
                } else {
                    "Avail".to_string()
                }
            }
            "pcent" => {
                if portability && !is_custom_output {
                    "Capacity".to_string()
                } else {
                    "Use%".to_string()
                }
            }
            "file" => "File".to_string(),
            "target" => "Mounted on".to_string(),
            other => other.to_string(),
        })
        .collect();

    let mut data_rows: Vec<Vec<String>> = Vec::new();
    let mut sum_total_b: u64 = 0;
    let mut sum_used_b: u64 = 0;
    let mut sum_avail_b: u64 = 0;
    let mut sum_total_i: u64 = 0;
    let mut sum_used_i: u64 = 0;
    let mut sum_avail_i: u64 = 0;

    for (m, file_op) in &filtered {
        let used_b = m.used_bytes;
        let avail_b = m.total_bytes.saturating_sub(used_b);
        let used_i = m.used_inodes;
        let avail_i = m.total_inodes.saturating_sub(used_i);
        sum_total_b += m.total_bytes;
        sum_used_b += used_b;
        sum_avail_b += avail_b;
        sum_total_i += m.total_inodes;
        sum_used_i += used_i;
        sum_avail_i += avail_i;

        let row: Vec<String> = active_fields
            .iter()
            .map(|f| match f.as_str() {
                "source" => m.source.to_string(),
                "fstype" => m.fstype.to_string(),
                "itotal" => {
                    if scale_mode == "blocks" {
                        m.total_inodes.to_string()
                    } else {
                        format_size(m.total_inodes)
                    }
                }
                "iused" => {
                    if scale_mode == "blocks" {
                        used_i.to_string()
                    } else {
                        format_size(used_i)
                    }
                }
                "iavail" => {
                    if scale_mode == "blocks" {
                        avail_i.to_string()
                    } else {
                        format_size(avail_i)
                    }
                }
                "ipcent" => format_pct(used_i, m.total_inodes),
                "size" => format_size(m.total_bytes),
                "used" => format_size(used_b),
                "avail" => format_size(avail_b),
                "pcent" => format_pct(used_b, m.total_bytes),
                "file" => file_op.clone(),
                "target" => m.target.to_string(),
                _ => String::new(),
            })
            .collect();
        data_rows.push(row);
    }

    if show_total {
        let row: Vec<String> = active_fields
            .iter()
            .map(|f| match f.as_str() {
                "source" => "total".to_string(),
                "target" if !active_fields.iter().any(|f| f == "source") => "total".to_string(),
                "fstype" => "-".to_string(),
                "itotal" => {
                    if scale_mode == "blocks" {
                        sum_total_i.to_string()
                    } else {
                        format_size(sum_total_i)
                    }
                }
                "iused" => {
                    if scale_mode == "blocks" {
                        sum_used_i.to_string()
                    } else {
                        format_size(sum_used_i)
                    }
                }
                "iavail" => {
                    if scale_mode == "blocks" {
                        sum_avail_i.to_string()
                    } else {
                        format_size(sum_avail_i)
                    }
                }
                "ipcent" => format_pct(sum_used_i, sum_total_i),
                "size" => format_size(sum_total_b),
                "used" => format_size(sum_used_b),
                "avail" => format_size(sum_avail_b),
                "pcent" => format_pct(sum_used_b, sum_total_b),
                _ => "-".to_string(),
            })
            .collect();
        data_rows.push(row);
    }

    let widths: Vec<usize> = header_row
        .iter()
        .enumerate()
        .map(|(col, h)| {
            let mut max_w = h.len().max(match active_fields[col].as_str() {
                "source" => 14,
                "size" | "used" => 5,
                _ => 0,
            });
            for r in &data_rows {
                max_w = max_w.max(r[col].len());
            }
            max_w
        })
        .collect();

    let is_right_aligned = |f: &str| {
        matches!(
            f,
            "itotal" | "iused" | "iavail" | "ipcent" | "size" | "used" | "avail" | "pcent"
        )
    };

    let format_table_row = |cells: &[String]| -> String {
        cells
            .iter()
            .enumerate()
            .map(|(idx, cell)| {
                let w = widths[idx];
                if is_right_aligned(&active_fields[idx]) {
                    format!("{cell:>w$}")
                } else if idx + 1 == cells.len() {
                    cell.clone()
                } else {
                    format!("{cell:<w$}")
                }
            })
            .collect::<Vec<_>>()
            .join(" ")
    };

    let mut out = format!("{}\n", format_table_row(&header_row));
    for r in &data_rows {
        out.push_str(&format!("{}\n", format_table_row(r)));
    }
    BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code,
    }
}

fn cmd_mktemp(
    args: &[String],
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut is_dir = false;
    let mut dry_run = false;
    let mut quiet = false;
    let mut use_tmpdir = false;
    let mut deprecated_tmpdir = false;
    let mut tmpdir: Option<String> = None;
    let mut suffix: Option<String> = None;
    let mut ended = false;
    let mut operands: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if ended || a == "-" || !a.starts_with('-') {
            operands.push(a.clone());
            ended |= env.contains_key("POSIXLY_CORRECT");
            i += 1;
        } else if a == "--" {
            ended = true;
            i += 1;
        } else if a.starts_with("--") {
            let (name, inline) = a.split_once('=').map_or((a.as_str(), None), |(name, value)| (name, Some(value)));
            let options = ["--directory", "--dry-run", "--quiet", "--tmpdir", "--suffix", "--help", "--version"];
            let option = if options.contains(&name) {
                name
            } else {
                let matches: Vec<_> = options.into_iter().filter(|option| option.starts_with(name)).collect();
                match matches.as_slice() {
                    [option] => *option,
                    [] => return err_out(&format!("mktemp: unrecognized option '{a}'\n"), 1),
                    _ => return err_out(&format!("mktemp: option '{a}' is ambiguous; possibilities: '{}'\n", matches.join("' '")), 1),
                }
            };
            if inline.is_some() && !matches!(option, "--tmpdir" | "--suffix") {
                return err_out(&format!("mktemp: option '{name}' doesn't allow an argument\n"), 1);
            }
            match option {
                "--directory" => is_dir = true,
                "--dry-run" => dry_run = true,
                "--quiet" => quiet = true,
                "--tmpdir" => {
                    use_tmpdir = true;
                    tmpdir = Some(inline.unwrap_or("").to_owned());
                }
                "--suffix" => {
                    let value = match inline {
                        Some(value) => value,
                        None => {
                            i += 1;
                            let Some(value) = args.get(i) else {
                                return err_out(&format!("mktemp: option '{name}' requires an argument\n"), 1);
                            };
                            value
                        }
                    };
                    suffix = Some(value.to_owned());
                }
                "--help" | "--version" => return super::coreutils::gnu_information_sync(
                    "mktemp", &[option.to_owned()], false,
                ).expect("mktemp supports information options"),
                _ => unreachable!(),
            }
            i += 1;
        } else {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut j = 0usize;
            while j < chars.len() {
                match chars[j] {
                    'd' => is_dir = true,
                    'u' => dry_run = true,
                    'q' => quiet = true,
                    't' => {
                        use_tmpdir = true;
                        deprecated_tmpdir = true;
                    }
                    'V' => {
                        return super::coreutils::gnu_information_sync(
                            "mktemp",
                            &["--version".to_string()],
                            false,
                        )
                        .expect("mktemp supports version information");
                    }
                    'p' => {
                        let rest: String = chars[j + 1..].iter().collect();
                        if !rest.is_empty() {
                            tmpdir = Some(rest);
                        } else if i + 1 < args.len() {
                            i += 1;
                            tmpdir = Some(args[i].clone());
                        } else {
                            return err_out("mktemp: option requires an argument -- 'p'\n", 1);
                        }
                        use_tmpdir = true;
                        break;
                    }
                    ch => {
                        return err_out(&format!("mktemp: invalid option -- '{ch}'\n"), 1);
                    }
                }
                j += 1;
            }
            i += 1;
        }
    }
    if operands.len() > 1 {
        return err_out("mktemp: too many templates\n", 1);
    }
    if operands.is_empty() {
        use_tmpdir = true;
    }
    let mut tpl = operands
        .first()
        .cloned()
        .unwrap_or_else(|| "tmp.XXXXXXXXXX".to_string());
    if deprecated_tmpdir && !tpl.contains("XXX") {
        tpl.push_str(".XXXXXXXXXX");
    }
    if deprecated_tmpdir && tpl.contains('/') {
        return err_out(
            "mktemp: invalid template, contains directory separator\n",
            1,
        );
    }
    if let Some(ref sf) = suffix
        && (sf.contains('/') || !tpl.ends_with('X'))
    {
        return err_out(
            "mktemp: with --suffix, template must end in X and suffix must not contain '/'\n",
            1,
        );
    }
    let last_comp = tpl.rsplit('/').next().unwrap_or(&tpl);
    let end = last_comp.rfind('X').map(|idx| idx + 1).unwrap_or(0);
    let mut start = end;
    let comp_bytes = last_comp.as_bytes();
    while start > 0 && comp_bytes[start - 1] == b'X' {
        start -= 1;
    }
    let x_count = end - start;
    if x_count < 3 {
        return err_out(
            "mktemp: template must contain at least three consecutive X characters in its last component\n",
            1,
        );
    }
    if use_tmpdir && tpl.starts_with('/') {
        return err_out(
            &format!("mktemp: invalid template, '{tpl}', must not be absolute\n"),
            1,
        );
    }
    let prefix_len = tpl.len() - last_comp.len() + start;
    let tpl_prefix = &tpl[..prefix_len];
    let tpl_tail = suffix.as_deref().unwrap_or(&last_comp[end..]);
    let parent_dir = if deprecated_tmpdir {
        env.get("TMPDIR")
            .filter(|s| !s.is_empty())
            .cloned()
            .or_else(|| tmpdir.clone().filter(|s| !s.is_empty()))
            .unwrap_or_else(|| "/tmp".to_string())
    } else {
        tmpdir
            .clone()
            .filter(|s| !s.is_empty())
            .or_else(|| env.get("TMPDIR").filter(|s| !s.is_empty()).cloned())
            .unwrap_or_else(|| "/tmp".to_string())
    };
    let default_parent = use_tmpdir
        && parent_dir == "/tmp"
        && tmpdir.as_deref().unwrap_or("").is_empty()
        && env.get("TMPDIR").is_none_or(String::is_empty);
    let umask = env
        .get("\0umask")
        .and_then(|s| u32::from_str_radix(s, 8).ok())
        .unwrap_or(0o022);
    let mode = (if is_dir { 0o700 } else { 0o600 }) & !umask;
    let make_name = |middle: &str| {
        let base = format!("{tpl_prefix}{middle}{tpl_tail}");
        if use_tmpdir {
            format!("{}/{base}", parent_dir.trim_end_matches('/'))
        } else {
            base
        }
    };
    let failed = |error: &str| {
        if quiet {
            return err_out("", 1);
        }
        let name = make_name(&"X".repeat(x_count));
        let locale = ["LC_ALL", "LC_CTYPE", "LANG"]
            .into_iter()
            .find_map(|key| env.get(key).filter(|value| !value.is_empty()))
            .map_or("C", String::as_str);
        let quoted = super::coreutils::fmt_quote::quote(
            &name,
            false,
            matches!(locale, "C.utf8" | "C.UTF-8"),
        );
        err_out(
            &format!(
                "mktemp: failed to create {} via template {}: {}\n",
                if is_dir { "directory" } else { "file" },
                quoted,
                super::coreutils::file_error_reason(error)
            ),
            1,
        )
    };
    if crate::vfs::stream_byte_len(last_comp)
        + suffix.as_deref().map_or(0, crate::vfs::stream_byte_len)
        > 255
    {
        return failed("File name too long");
    }
    let alphabet = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
    for _ in 0..10000 {
        let mut middle = String::with_capacity(x_count);
        let mut bytes = [0; 32];
        // Rejection sampling keeps every character equally likely. A broken entropy
        // provider must not leave the command looping forever.
        for _ in 0..128 {
            if let Err(e) = crate::vfs::memory::fill_random(&mut bytes) {
                return if quiet {
                    err_out("", 1)
                } else {
                    err_out(&format!("mktemp: {e}\n"), 1)
                };
            }
            for &byte in &bytes {
                if let Some(&c) = alphabet.get(usize::from(byte & 63)) {
                    middle.push(char::from(c));
                    if middle.len() == x_count {
                        break;
                    }
                }
            }
            if middle.len() == x_count {
                break;
            }
        }
        if middle.len() != x_count {
            return failed("host entropy source unavailable");
        }
        let display = make_name(&middle);
        let path = absolute_operand(cwd, &display);
        if dry_run {
            match operand_stat(fs, budget, &path, false) {
                Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => {
                    return ok_out(&format!("{display}\n"));
                }
                Ok(_) => continue,
                Err(e) => return failed(&e),
            }
        }
        let create = || {
            let options = budget.fuse_path_options(&path)?;
            if is_dir {
                let mut parent = resolve_fuse_parent(fs, &stream_string_to_bytes(&path), &options)?;
                let result = (|| {
                    if !fs.getattr(parent.path.entry.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.operation.clone(), expected: None })?.permissions {
                        return Err("ENOTSUP: private creation permissions unavailable".into());
                    }
                    let created = run_fuse_future(fs.mkdir(parent.path.entry.ino, &parent.name, Some(mode), &FuseMkdirOptions {
                        mutation: FuseMutationOptions { operation: options.operation.clone(), ..Default::default() },
                        ..Default::default()
                    }))?;
                    fs.forget(created.entry.ino, 1)
                })();
                combine_cleanup(result, parent.path.forget())
            } else {
                let mut opened = run_fuse_future(open_fuse_output_checked(fs, &stream_string_to_bytes(&path), &OpenFuseOutputOptions {
                    resolution: options.clone(), mode: Some(mode), flag: FuseCreateFlag::WriteExclusive, ..Default::default()
                }, |parent, _| {
                    if !fs.getattr(parent, None, &crate::vfs::fuse::FuseGetattrOptions { operation: options.operation.clone(), expected: None })?.permissions {
                        return Err("ENOTSUP: private creation permissions unavailable".into());
                    }
                    Ok(Some(mode))
                }))?;
                opened.release(&Default::default())
            }
        };
        let mut result = create();
        if default_parent
            && result
                .as_ref()
                .is_err_and(|e| e.starts_with("ENOENT:") || e.ends_with("(os error 2)"))
            && operand_stat(fs, budget, "/tmp", false)
                .is_err_and(|e| e.starts_with("ENOENT:") || e.ends_with("(os error 2)"))
        {
            let resolution = match budget.fuse_path_options("/tmp") {Ok(value) => value, Err(error) => return failed(&error)};
            let prepare = (|| {
                let mut parent = resolve_fuse_parent(fs, b"/tmp", &resolution)?;
                let result = (|| {
                    if !fs.getattr(parent.path.entry.ino, None, &crate::vfs::fuse::FuseGetattrOptions { operation: resolution.operation.clone(), expected: None })?.permissions {
                        return Err("ENOTSUP: private creation permissions unavailable".into());
                    }
                    match run_fuse_future(fs.mkdir(parent.path.entry.ino, &parent.name, Some(0o777), &FuseMkdirOptions {
                        mutation: FuseMutationOptions { operation: resolution.operation.clone(), ..Default::default() },
                        ..Default::default()
                    })) {
                        Ok(created) => fs.forget(created.entry.ino, 1),
                        Err(error) if error.starts_with("EEXIST:") => Ok(()),
                        Err(error) => Err(error),
                    }
                })();
                combine_cleanup(result, parent.path.forget())
            })();
            if let Err(error) = prepare { return failed(&error); }
            result = create();
        }
        match result {
            Ok(()) => return ok_out(&format!("{display}\n")),
            Err(e) if e.starts_with("EEXIST:") => continue,
            Err(e) => return failed(&e),
        }
    }
    failed("File exists")
}

mod tree_fromfile;
mod tree_info;

mod tree_ignore;

fn detect_tree_utf8(
    explicit_charset: Option<&str>,
    env: &std::collections::BTreeMap<String, String>,
) -> bool {
    if let Some(cs) = explicit_charset {
        let up = cs.to_ascii_uppercase();
        return up == "UTF-8" || up == "UTF8";
    }
    if let Some(tc) = env.get("TREE_CHARSET") {
        let up = tc.to_ascii_uppercase();
        return up == "UTF-8" || up == "UTF8";
    }
    tree_locale_utf8(env)
}

fn tree_locale_utf8(env: &std::collections::BTreeMap<String, String>) -> bool {
    for key in ["LC_ALL", "LC_CTYPE", "LANG"] {
        if let Some(loc) = env.get(key)
            && !loc.is_empty()
        {
            let before_mod = loc.split('@').next().unwrap_or(loc);
            if let Some((_, enc)) = before_mod.split_once('.') {
                let up = enc.to_ascii_uppercase();
                return up == "UTF-8" || up == "UTF8";
            }
            return false;
        }
    }
    false
}

fn tree_version_cmp(left: &[u8], right: &[u8]) -> std::cmp::Ordering {
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum State {
        Normal,
        Integer,
        Fraction,
        Zeros,
    }
    let is_digit = |b: Option<u8>| b.map(|x| x.is_ascii_digit()).unwrap_or(false);
    let mut state = State::Normal;
    let mut idx = 0usize;
    while idx < left.len() && idx < right.len() && left[idx] == right[idx] {
        let b = left[idx];
        idx += 1;
        if !b.is_ascii_digit() {
            state = State::Normal;
        } else if state == State::Normal {
            state = if b == b'0' {
                State::Zeros
            } else {
                State::Integer
            };
        } else if state == State::Zeros && b != b'0' {
            state = State::Fraction;
        }
    }
    let a = left.get(idx).copied().unwrap_or(0);
    let b = right.get(idx).copied().unwrap_or(0);
    if a == b {
        return std::cmp::Ordering::Equal;
    }
    if state == State::Zeros {
        if !is_digit(Some(a)) && is_digit(Some(b)) {
            return std::cmp::Ordering::Greater;
        }
        if is_digit(Some(a)) && !is_digit(Some(b)) {
            return std::cmp::Ordering::Less;
        }
    }
    if state == State::Integer {
        if is_digit(Some(a)) && !is_digit(Some(b)) {
            return std::cmp::Ordering::Greater;
        }
        if !is_digit(Some(a)) && is_digit(Some(b)) {
            return std::cmp::Ordering::Less;
        }
    }
    if is_digit(Some(a))
        && is_digit(Some(b))
        && (state == State::Integer || (state == State::Normal && a != b'0' && b != b'0'))
    {
        let mut end_a = idx + 1;
        let mut end_b = idx + 1;
        while is_digit(left.get(end_a).copied()) {
            end_a += 1;
        }
        while is_digit(right.get(end_b).copied()) {
            end_b += 1;
        }
        if end_a != end_b {
            return end_a.cmp(&end_b);
        }
    }
    a.cmp(&b)
}

fn tree_matches_pattern(pat: &str, name: &str, ignore_case: bool) -> bool {
    // tree negates bracket expressions only with ^. Quote literal bangs before
    // using the shell matcher, preserving any existing backslash escapes.
    let mut quoted;
    let pat = if pat.contains('!') {
        quoted = String::with_capacity(pat.len());
        let mut chars = pat.chars();
        while let Some(ch) = chars.next() {
            if ch == '!' {
                quoted.push('\\');
            }
            quoted.push(ch);
            if ch == '\\' && let Some(next) = chars.next() {
                quoted.push(next);
            }
        }
        quoted.as_str()
    } else {
        pat
    };
    pat.split('|')
        .any(|alt| crate::shell::expand::glob_match_ext(alt, name, ignore_case))
}

fn tree_json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 || (0x7f..=0x9f).contains(&(c as u32)) => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn tree_xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c => out.push(c),
        }
    }
    out
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TreeFormat {
    Text,
    Json,
    Xml,
    Html,
}

fn write_tree_html_name(out: &mut String, base: &str, entry: &TreeEntry, name: &str, nolinks: bool) {
    if !nolinks {
        let mut href = base.to_string();
        let path = if entry.display == "." { "" } else {
            entry.display.strip_prefix("./").unwrap_or(&entry.display)
        };
        for byte in stream_string_to_bytes(path) {
            if byte.is_ascii_alphanumeric() || b"-._~/".contains(&byte) {
                href.push(byte as char);
            } else {
                href.push_str(&format!("%{byte:02X}"));
            }
        }
        if entry.is_dir && !href.ends_with('/') {
            href.push('/');
        }
        out.push_str(&format!("<a href=\"{}\">", tree_xml_escape(&href)));
    }
    out.push_str(&tree_xml_escape(name));
    if !nolinks {
        out.push_str("</a>");
    }
}

#[derive(Clone, Default)]
struct TreeEntry {
    path: String,
    display: String,
    name: String,
    is_symlink: bool,
    is_dir: bool,
    mode: u32,
    size: u64,
    identity: Option<EntryIdentity>,
    mtime_ns: Option<i128>,
    target: Option<String>,
    cycle: bool,
    limited: Option<String>,
    matched_dir: bool,
    listed_children: Option<Vec<TreeEntry>>,
    children: Option<Vec<TreeEntry>>,
}

fn inspect_tree_entry(
    path: String,
    display: String,
    name: String,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> TreeEntry {
    let target = read_link_operand(fs, budget, &path).ok();
    let is_symlink = target.is_some();
    let stat = operand_stat(fs, budget, &path, false).ok();
    let mode = stat.as_ref().map_or(0, |stat| stat.metadata.mode);
    let size = stat.as_ref().map_or(0, |e| e.metadata.size);
    let stat = if is_symlink { operand_stat(fs, budget, &path, true).ok() } else { stat };
    let is_dir = stat.as_ref().is_some_and(|e| e.metadata.kind == VfsEntryKind::Directory);
    let mtime_ns = stat.as_ref().and_then(|e| e.mtime_ns);
    let identity = stat.and_then(|e| e.metadata.identity);
    TreeEntry {
        path,
        display,
        name,
        is_symlink,
        is_dir,
        mode,
        size,
        identity,
        mtime_ns,
        target,
        cycle: false,
        limited: None,
        matched_dir: false,
        listed_children: None,
        children: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn collect_tree_children(
    entry: &mut TreeEntry,
    ancestors: &[String],
    observed_dirs: &mut Vec<String>,
    depth: usize,
    max_depth: Option<usize>,
    show_all: bool,
    dirs_only: bool,
    prune: bool,
    matchdirs: bool,
    follow_links: bool,
    root_filesystem: Option<&EntryIdentity>,
    dirs_first: Option<bool>,
    sort_mode: &str,
    reverse: bool,
    filelimit: Option<usize>,
    ignore_case: bool,
    include_pats: &[String],
    exclude_pats: &[String],
    gitignore: bool,
    ignores: &mut Vec<tree_ignore::IgnoreFile>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Vec<TreeEntry> {
    if let Some(children) = entry.children.take() {
        return children;
    }
    if !entry.is_dir || (depth > 0 && entry.is_symlink && !follow_links) {
        return Vec::new();
    }
    if root_filesystem.is_some_and(|root| {
        entry.identity.as_ref().is_none_or(|identity| !root.same_filesystem(identity))
    }) {
        return Vec::new();
    }
    let canon = if entry.listed_children.is_some() {
        entry.path.clone()
    } else {
        canonicalize_posix_path(&entry.path, 'e', false, fs, budget)
            .unwrap_or_else(|_| normalize_posix_path(&entry.path))
    };
    let check_set: &[String] = if entry.is_symlink {
        observed_dirs.as_slice()
    } else {
        ancestors
    };
    let fromfile = entry.listed_children.is_some();
    if !fromfile && check_set.iter().any(|a| a == &canon) {
        entry.cycle = true;
        return Vec::new();
    }
    if follow_links {
        observed_dirs.push(canon.clone());
    }
    if let Some(md) = max_depth
        && depth >= md
    {
        return Vec::new();
    }
    if gitignore && !fromfile
        && let Some(file) = tree_ignore::IgnoreFile::directory(&entry.path, depth == 0, fs, budget)
    {
        ignores.push(file);
    }
    let selected_name = |name: &str| {
        (fromfile || (name != "." && name != ".."))
            && ((fromfile && depth == 0) || show_all || !name.starts_with('.'))
    };
    let candidates = if let Some(listed) = entry.listed_children.as_mut() {
        std::mem::take(listed).into_iter().filter(|child| selected_name(&child.name)).collect::<Vec<_>>()
    } else {
        let Ok(listing) = directory_entries(fs, budget, &entry.path) else {
            return Vec::new();
        };
        listing.into_iter()
            .map(|entry| bytes_to_stream_string(&entry.name))
            .filter(|name| selected_name(name))
            .map(|name| {
                let path = resolve_posix_path(&entry.path, &name);
                let display = format!("{}/{name}", entry.display.trim_end_matches('/'));
                inspect_tree_entry(path, display, name, fs, budget)
            }).collect()
    };
    let mut children = Vec::new();
    for mut child in candidates {
        let item_name = &child.name;
        if exclude_pats
            .iter()
            .flat_map(|p| p.split('|'))
            .any(|p| {
                let pattern = match p.strip_suffix('/') {
                    Some(pattern) if child.is_dir => pattern,
                    Some(_) => return false,
                    None => p,
                };
                tree_matches_pattern(pattern, item_name, ignore_case)
            })
        {
            continue;
        }
        if tree_ignore::ignored(ignores, &child, ignore_case, budget) {
            continue;
        }
        if dirs_only && !child.is_dir {
            continue;
        }
        child.matched_dir = matchdirs
            && child.is_dir
            && include_pats.iter().flat_map(|p| p.split('|')).any(|p| {
                tree_matches_pattern(
                    p.strip_suffix('/').unwrap_or(p),
                    &item_name,
                    ignore_case,
                )
            });
        let include_dir = (child.is_dir && !child.is_symlink) || (follow_links && child.is_dir);
        if !include_dir
            && !child.matched_dir
            && (!entry.matched_dir || entry.is_symlink)
            && !include_pats.is_empty()
            && !include_pats
                .iter()
                .any(|p| tree_matches_pattern(p, &item_name, ignore_case))
        {
            continue;
        }
        children.push(child);
    }
    if let Some(limit) = filelimit
        && !fromfile
        && limit > 0
        && children.len() > limit
    {
        entry.limited = Some(format!(
            "{} entries exceeds filelimit, not opening dir",
            children.len()
        ));
        return Vec::new();
    }
    if fromfile && sort_mode == "none" {
        children.sort_by(|a, b| a.name.as_bytes().cmp(b.name.as_bytes()));
    }
    if sort_mode != "none" {
        children.sort_by(|a, b| {
            let grouping = dirs_first.map_or(std::cmp::Ordering::Equal, |dirs_first| {
                (a.is_dir != dirs_first).cmp(&(b.is_dir != dirs_first))
            });
            if !grouping.is_eq() {
                return grouping;
            }
            let ord = match sort_mode {
                "version" => tree_version_cmp(a.name.as_bytes(), b.name.as_bytes()),
                "size" => b.size.cmp(&a.size).then_with(|| a.name.cmp(&b.name)),
                "mtime" => a.mtime_ns.unwrap_or(0)
                    .cmp(&b.mtime_ns.unwrap_or(0))
                    .then_with(|| a.name.as_bytes().cmp(b.name.as_bytes())),
                _ => a.name.as_bytes().cmp(b.name.as_bytes()),
            };
            if reverse { ord.reverse() } else { ord }
        });
    }
    if prune {
        let mut next_ancestors = ancestors.to_vec();
        next_ancestors.push(canon);
        children.retain_mut(|child| {
            let ignore_depth = ignores.len();
            let descendants = collect_tree_children(
                child,
                &next_ancestors,
                observed_dirs,
                depth + 1,
                max_depth,
                show_all,
                dirs_only,
                prune,
                matchdirs,
                follow_links,
                root_filesystem,
                dirs_first,
                sort_mode,
                reverse,
                filelimit,
                ignore_case,
                include_pats,
                exclude_pats,
                gitignore,
                ignores,
                fs,
                budget,
            );
            ignores.truncate(ignore_depth);
            if child.is_dir
                && !child.matched_dir
                && descendants.is_empty()
                && child.limited.is_none()
            {
                return false;
            }
            // Rendering reuses this traversal instead of scanning directories again.
            child.children = Some(descendants);
            true
        });
    }
    children
}

fn write_tree_name(out: &mut String, name: &str, quote: bool, question: bool, literal: bool, utf8: bool) {
    if literal {
        if quote {
            out.push('"');
        }
        out.push_str(name);
        if quote {
            out.push('"');
        }
        return;
    }
    if quote && !question {
        write_display_name(out, name, true);
        return;
    }
    if quote {
        out.push('"');
    }
    // C locale escapes individual bytes; UTF-8 keeps printable characters.
    // Named control escapes and backslash escaping still take precedence.
    let bytes = crate::vfs::stream_string_to_bytes(name);
    for (unit, ch) in ls_quote::units(&bytes, utf8) {
        match ch {
            Some('"') if quote => out.push_str("\\\""),
            Some(' ') if question && !quote => out.push_str("\\ "),
            Some('\x07') => out.push_str("\\a"),
            Some('\x08') => out.push_str("\\b"),
            Some('\t') => out.push_str("\\t"),
            Some('\n') => out.push_str("\\n"),
            Some('\x0b') => out.push_str("\\v"),
            Some('\x0c') => out.push_str("\\f"),
            Some('\r') => out.push_str("\\r"),
            Some('\\') => out.push_str("\\\\"),
            Some(ch) if !ch.is_control() && !matches!(ch, '\u{2028}' | '\u{2029}') => {
                out.push_str(&crate::vfs::bytes_to_stream_string(unit));
            }
            _ if question => out.push('?'),
            _ => {
                for byte in unit {
                    out.push_str(&format!("\\{byte:03o}"));
                }
            }
        }
    }
    if quote {
        out.push('"');
    }
}

fn tree_human_size(size: u64, base: u64) -> String {
    let mut divisor = 1;
    let mut unit = 0;
    while size / divisor >= base {
        divisor *= base;
        unit += 1;
    }
    if unit == 0 {
        return size.to_string();
    }
    let suffix = if base == 1000 { b" kMGTPE" } else { b" KMGTPE" }[unit] as char;
    let value = size as f64 / divisor as f64;
    if value < 10.0 {
        format!("{value:.1}{suffix}")
    } else {
        format!("{value:.0}{suffix}")
    }
}

#[allow(clippy::too_many_arguments)]
fn visit_tree_entry(
    mut entry: TreeEntry,
    ancestors: &[String],
    observed_dirs: &mut Vec<String>,
    prefix: &str,
    last: bool,
    depth: usize,
    max_depth: Option<usize>,
    show_all: bool,
    dirs_only: bool,
    prune: bool,
    matchdirs: bool,
    follow_links: bool,
    root_filesystem: Option<&EntryIdentity>,
    full_path: bool,
    classify: bool,
    permissions: bool,
    show_size: bool,
    human_size_base: Option<u64>,
    timefmt: Option<&str>,
    quote_names: bool,
    question_names: bool,
    literal_names: bool,
    utf8_names: bool,
    indent: bool,
    format: TreeFormat,
    html_base: &str,
    nolinks: bool,
    dirs_first: Option<bool>,
    sort_mode: &str,
    reverse: bool,
    filelimit: Option<usize>,
    branches: &[String; 3],
    ansi: bool,
    ignore_case: bool,
    include_pats: &[String],
    exclude_pats: &[String],
    gitignore: bool,
    ignores: &mut Vec<tree_ignore::IgnoreFile>,
    show_info: bool,
    info_files: &mut Vec<tree_info::InfoFile>,
    fs: &dyn FuseFileSystem,
    dir_count: &mut usize,
    file_count: &mut usize,
    out: &mut String,
    budget: &ExecutionBudget,
) -> bool {
    let comments = match tree_info::comments(info_files, &entry, depth, ignore_case, budget) {
        Ok(comments) => comments,
        Err(error) => {
            budget.record_exceeded(error);
            return true;
        }
    };
    let ignore_depth = ignores.len();
    let children = collect_tree_children(
        &mut entry,
        ancestors,
        observed_dirs,
        depth,
        max_depth,
        show_all,
        dirs_only,
        prune,
        matchdirs,
        follow_links,
        root_filesystem,
        dirs_first,
        sort_mode,
        reverse,
        filelimit,
        ignore_case,
        include_pats,
        exclude_pats,
        gitignore,
        ignores,
        fs,
        budget,
    );
    let info_count = info_files.len();
    if show_info && entry.listed_children.is_none() && !children.is_empty() {
        match tree_info::InfoFile::load(&entry.path, &entry.display, Some(depth), fs, budget) {
            Ok(Some(file)) => info_files.push(file),
            Ok(None) => {}
            Err(error) => {
                budget.record_exceeded(error);
                return true;
            }
        }
    }
    // tree reports nested filelimit failures, but a limited root succeeds.
    let mut failed = format == TreeFormat::Xml && depth > 0 && entry.limited.is_some();
    if entry.is_dir {
        if depth > 0 || !children.is_empty() || entry.limited.is_some() || entry.listed_children.is_some() {
            *dir_count += 1;
        }
    } else {
        *file_count += 1;
    }

    let shown_name = if depth == 0 || full_path {
        &entry.display
    } else {
        &entry.name
    };
    let canon = if entry.listed_children.is_some() {
        entry.path.clone()
    } else {
        canonicalize_posix_path(&entry.path, 'e', false, fs, budget)
            .unwrap_or_else(|_| normalize_posix_path(&entry.path))
    };
    let mut next_ancestors = ancestors.to_vec();
    next_ancestors.push(canon);

    let prot = if permissions {
        let kind = if entry.is_symlink { 'l' } else if entry.is_dir { 'd' } else { '-' };
        format!("{kind}{}", format_perm_9(entry.mode))
    } else {
        String::new()
    };

    if matches!(format, TreeFormat::Json | TreeFormat::Xml) {
        let nl = if indent { "\n" } else { "" };
        let pad = |d: usize| {
            if indent {
                "  ".repeat(d)
            } else {
                String::new()
            }
        };
        let type_str = if entry.is_symlink {
            "link"
        } else if entry.is_dir {
            "directory"
        } else {
            "file"
        };
        out.push_str(&pad(depth + 1));
        let error = if entry.cycle {
            Some("recursive, not followed")
        } else {
            entry.limited.as_deref()
        };
        if format == TreeFormat::Json {
            out.push_str(&format!(
                "{{\"type\":\"{type_str}\",\"name\":{}",
                tree_json_escape(shown_name)
            ));
            if let Some(ref comments) = comments {
                out.push_str(&format!(
                    ",\"info\":{}",
                    tree_json_escape(&comments.join("\n"))
                ));
            }
            if let Some(ref target) = entry.target
                && depth > 0
            {
                out.push_str(&format!(",\"target\":{}", tree_json_escape(target)));
            }
            if permissions {
                out.push_str(&format!(",\"mode\":\"{:04o}\",\"prot\":\"{prot}\"", entry.mode & 0o7777));
            }
            if let Some(base) = human_size_base {
                out.push_str(&format!(",\"size\":\"{}\"", tree_human_size(entry.size, base)));
            } else if show_size {
                out.push_str(&format!(",\"size\":{}", entry.size));
            }
            if let Some(timefmt) = timefmt {
                out.push_str(&format!(",\"time\":{}", tree_json_escape(timefmt)));
            }
            if let Some(error) = error {
                out.push_str(&format!(
                    ",\"contents\":[{{\"error\":{}}}]",
                    tree_json_escape(error)
                ));
            } else if !children.is_empty() {
                out.push_str(&format!(",\"contents\":[{nl}"));
            }
        } else {
            out.push_str(&format!(
                "<{type_str} name=\"{}\"",
                tree_xml_escape(shown_name)
            ));
            if let Some(ref comments) = comments {
                out.push_str(&format!(
                    " info=\"{}\"",
                    tree_xml_escape(&comments.join("\n"))
                ));
            }
            if let Some(ref target) = entry.target
                && depth > 0
            {
                out.push_str(&format!(" target=\"{}\"", tree_xml_escape(target)));
            }
            if permissions {
                out.push_str(&format!(" mode=\"{:04o}\" prot=\"{prot}\"", entry.mode & 0o7777));
            }
            if show_size {
                out.push_str(&format!(" size=\"{}\"", entry.size));
            }
            if let Some(timefmt) = timefmt {
                out.push_str(&format!(" time=\"{}\"", tree_xml_escape(timefmt)));
            }
            out.push('>');
            if let Some(error) = error.or_else(|| {
                (depth == 0 && !entry.is_dir).then_some("error opening dir")
            }) {
                out.push_str(&format!("<error>{}</error>", tree_xml_escape(error)));
            }
            // tree retains these newlines even with -i, including empty roots.
            if depth == 0 || !children.is_empty() {
                out.push('\n');
            }
        }
        if error.is_none() && !children.is_empty() {
            let len = children.len();
            for (idx, ch) in children.into_iter().enumerate() {
                if format == TreeFormat::Json && idx > 0 {
                    out.push_str(&format!(",{nl}"));
                }
                failed |= visit_tree_entry(
                    ch,
                    &next_ancestors,
                    observed_dirs,
                    "",
                    idx + 1 == len,
                    depth + 1,
                    max_depth,
                    show_all,
                    dirs_only,
                    prune,
                    matchdirs,
                    follow_links,
                    root_filesystem,
                    full_path,
                    classify,
                    permissions,
                    show_size,
                    human_size_base,
                    timefmt,
                    quote_names,
                    question_names,
                    literal_names,
                    utf8_names,
                    indent,
                    format,
                    html_base,
                    nolinks,
                    dirs_first,
                    sort_mode,
                    reverse,
                    filelimit,
                    branches,
                    ansi,
                    ignore_case,
                    include_pats,
                    exclude_pats,
                    gitignore,
                    ignores,
                    show_info,
                    info_files,
                    fs,
                    dir_count,
                    file_count,
                    out,
                    budget,
                );
            }
            if format == TreeFormat::Json {
                out.push_str(&format!("{nl}{}]", pad(depth + 1)));
            } else {
                out.push_str(&pad(depth + 1));
            }
        } else if format == TreeFormat::Xml && (depth == 0 || entry.cycle) {
            out.push_str(&pad(depth + 1));
        }
        if format == TreeFormat::Json {
            out.push('}');
        } else {
            out.push_str(&format!("</{type_str}>{nl}"));
        }
    } else {
        let branch = if indent && depth > 0 {
            if ansi {
                format!("\x1b(0{prefix}{}qq \x1b(B", if last { 'm' } else { 't' })
            } else {
                let connector = if last { &branches[1] } else { &branches[0] };
                format!("{prefix}{connector}")
            }
        } else {
            String::new()
        };
        let annot = if entry.cycle {
            Some("recursive, not followed")
        } else {
            entry.limited.as_deref()
        };
        let annot_str = match annot {
            Some(a) => format!("  [{a}]"),
            None => String::new(),
        };
        if format == TreeFormat::Html {
            out.push_str(&tree_xml_escape(&branch).replace(' ', "&nbsp;"));
        } else {
            out.push_str(&branch);
        }
        let metadata_start = out.len();
        if permissions || show_size || timefmt.is_some() {
            out.push('[');
            if permissions {
                out.push_str(&prot);
                if show_size {
                    out.push(' ');
                }
            }
            if let Some(base) = human_size_base {
                out.push_str(&format!("{:>4}", tree_human_size(entry.size, base)));
            } else if show_size {
                out.push_str(&format!("{:>11}", entry.size));
            }
            if let Some(timefmt) = timefmt {
                if permissions || show_size {
                    out.push(' ');
                }
                out.push_str(timefmt);
            }
            out.push_str("]  ");
        }
        if format == TreeFormat::Html {
            let metadata = out.split_off(metadata_start);
            out.push_str(&tree_xml_escape(&metadata));
            write_tree_html_name(out, html_base, &entry, shown_name, nolinks);
        } else {
            write_tree_name(out, shown_name, quote_names, question_names, literal_names, utf8_names);
        }
        if let Some(ref target) = entry.target
            && depth > 0
        {
            if format == TreeFormat::Html {
                out.push_str(" -&gt; ");
                out.push_str(&tree_xml_escape(target));
            } else {
                out.push_str(" -> ");
                write_tree_name(out, target, quote_names, question_names, literal_names, utf8_names);
            }
        }
        if classify && !dirs_only && entry.is_dir {
            out.push('/');
        }
        if format == TreeFormat::Html {
            out.push_str(&tree_xml_escape(&annot_str));
            out.push_str("<br>\n");
        } else {
            out.push_str(&annot_str);
            out.push('\n');
        }
        if let Some(ref comments) = comments {
            let start = out.len();
            tree_info::write_comments(out, comments, prefix, last, branches, ansi);
            if format == TreeFormat::Html {
                let comments = out.split_off(start);
                out.push_str(&tree_xml_escape(&comments).replace(' ', "&nbsp;").replace('\n', "<br>\n"));
            }
        }
        let child_prefix = if depth == 0 {
            String::new()
        } else {
            let seg = if last {
                "    "
            } else if ansi {
                "x   "
            } else {
                &branches[2]
            };
            format!("{prefix}{seg}")
        };
        let len = children.len();
        for (idx, ch) in children.into_iter().enumerate() {
            failed |= visit_tree_entry(
                ch,
                &next_ancestors,
                observed_dirs,
                &child_prefix,
                idx + 1 == len,
                depth + 1,
                max_depth,
                show_all,
                dirs_only,
                prune,
                matchdirs,
                follow_links,
                root_filesystem,
                full_path,
                classify,
                permissions,
                show_size,
                human_size_base,
                timefmt,
                quote_names,
                question_names,
                literal_names,
                utf8_names,
                indent,
                format,
                html_base,
                nolinks,
                dirs_first,
                sort_mode,
                reverse,
                filelimit,
                branches,
                ansi,
                ignore_case,
                include_pats,
                exclude_pats,
                gitignore,
                ignores,
                show_info,
                info_files,
                fs,
                dir_count,
                file_count,
                out,
                budget,
            );
        }
    }
    info_files.truncate(info_count);
    ignores.truncate(ignore_depth);
    failed
}

fn cmd_tree(
    args: &[String],
    mut stdin: CommandInput,
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut format = TreeFormat::Text;
    let mut output_file = None;
    let mut html_base = String::new();
    let mut html_title = "Directory Tree".to_string();
    let mut nolinks = false;
    let mut fromfile = false;
    let mut fromtabfile = false;
    let mut show_all = false;
    let mut show_info = false;
    let mut info_files = Vec::new();
    let mut dirs_only = false;
    let mut prune = false;
    let mut matchdirs = false;
    let mut follow_links = false;
    let mut one_filesystem = false;
    let mut full_path = false;
    let mut classify = false;
    let mut permissions = false;
    let mut show_size = false;
    let mut human_size_base = None;
    let mut timefmt = None;
    let mut quote_names = false;
    let mut question_names = false;
    let mut literal_names = false;
    let mut indent = true;
    let mut report = true;
    let mut reverse = false;
    let mut dirs_first = None;
    let mut sort_mode = "name".to_string();
    let mut filelimit: Option<usize> = None;
    let mut max_depth: Option<usize> = None;
    let mut ignore_case = false;
    let mut include_pats: Vec<String> = Vec::new();
    let mut exclude_pats: Vec<String> = Vec::new();
    let mut gitignore = false;
    let mut gitfiles = Vec::new();
    let mut explicit_charset: Option<String> = None;
    let mut ansi = false;
    let mut operands: Vec<String> = Vec::new();
    let mut ended = false;
    let mut i = 0usize;
    while i < args.len() {
        let a = &args[i];
        if ended || !a.starts_with('-') || a == "-" {
            operands.push(a.clone());
            i += 1;
            continue;
        }
        if a == "--" {
            ended = true;
            i += 1;
            continue;
        }
        if a == "--timefmt" || a.starts_with("--timefmt=") {
            let value = if let Some(value) = a.strip_prefix("--timefmt=") {
                (!value.is_empty()).then_some(value)
            } else {
                i += 1;
                args.get(i).map(String::as_str)
            };
            let Some(value) = value else {
                return err_out(&format!("tree: Missing argument to {a}\n"), 1);
            };
            if value.contains('%') {
                return err_out("tree: --timefmt supports only literal formats without '%'\n", 2);
            }
            timefmt = Some(value);
            i += 1;
            continue;
        }
        if a == "--info" {
            show_info = true;
            i += 1;
            continue;
        }
        if a == "--infofile" || a.starts_with("--infofile=") {
            let value = if let Some(value) = a.strip_prefix("--infofile=") {
                Some(value)
            } else {
                i += 1;
                args.get(i).map(String::as_str)
            };
            let Some(value) = value.filter(|value| !value.is_empty()) else {
                return err_out(&format!("tree: Missing argument to {a}\n"), 1);
            };
            match tree_info::InfoFile::load(&resolve_posix_path(cwd, value), value, None, fs, budget) {
                Ok(Some(file)) => info_files.push(file),
                Ok(None) => return err_out("tree: Could not load infofile\n", 1),
                Err(error) => return err_out(&format!("tree: {error}\n"), 1),
            }
            show_info = true;
            i += 1;
            continue;
        }
        if a == "--help" {
            return ok_out(concat!(
                "Usage: tree [-adxlfirnpshJXvUtqQNFS] [-L depth] [-P pattern] [-I pattern] [--dirsfirst|--filesfirst]\n",
                "            [--sort=name|version|size|mtime|none] [--filelimit=number] [--ignore-case] [--prune] [--matchdirs]\n",
                "            [--gitignore] [--gitfile=file] [--fromfile|--fromtabfile]\n",
                "            [--charset=ASCII|US-ASCII|UTF-8|UTF8|IBM437|CP437] [--noreport] [--] [path ...]\n",
                "            [--info] [--infofile=file] [--timefmt=literal]\n",
                "Virtual filesystem tree; no native processes or implicit host access.\n",
                "-o filename writes the listing to a virtual file instead of stdout.\n",
                "--fromfile reads path lists from virtual files; . (the default) reads stdin.\n",
                "--fromtabfile reads tab-indented names, with children marking directories.\n",
                "--info reads scoped .info comments; --infofile also reads an explicit virtual file.\n",
                "Default: visible entries, no symlink traversal, C/UTF-8-byte name order,\n",
                "escaped filenames. Branch charset: --charset, TREE_CHARSET, virtual locale,\n",
                "then ASCII; UTF-8 changes branches only. -l follows directory links; ancestor\n",
                "cycles are skipped. -P includes files; -I excludes files and directories.\n",
                "Basename patterns: *, ?, bracket ranges, | alternatives, backslash literals.\n",
                "--ignore-case ignores ASCII case in -P, -I and ignore-file patterns.\n",
                "--gitfile reads explicit virtual ignore files and enables local .gitignore rules.\n",
                "Ignore-file exceptions override exclusions; trailing / selects directories.\n",
                "--gitignore reads scoped virtual .gitignore rules, including negations.\n",
                "--prune removes directories without selected descendants; -d disables pruning.\n",
                "--matchdirs applies -P patterns to directories (trailing / is allowed), retains\n",
                "matching directories with --prune, and includes their immediate files.\n",
                "-J emits JSON; -X emits XML; -H baseHREF emits HTML; the last format flag wins.\n",
                "-T title sets the HTML title; --nolinks omits HTML links.\n",
                "-p shows permissions; JSON and XML include octal mode and symbolic prot fields.\n",
                "--timefmt adds a literal time field; formats containing % are unsupported.\n",
                "-s shows exact byte sizes; -h uses binary units and --si uses decimal units.\n",
                "Human-readable JSON sizes are strings; XML sizes remain exact bytes.\n",
                "-i removes text branches or structured-output indentation.\n",
                "-Q quotes and escapes text filenames and symlink targets.\n",
                "-N prints literal text names and targets, retaining -Q quotes and overriding -q.\n",
                "-q replaces non-printable bytes with ?; named escapes remain; combines with -Q.\n",
                "-x lists mount points without descending into other filesystems.\n",
                "-A uses ANSI line graphics for text branches.\n",
                "-S selects CP437 branch bytes (equivalent to --charset=IBM437).\n",
                "-F appends / to text directory labels and link targets; -d suppresses it.\n",
                "Grouping keeps files or directories first even with -r; the last grouping wins.\n",
                "-t and --sort=mtime order oldest first, with name ties; -r reverses the order.\n",
                "--sort=size orders largest first, with name ties; -r reverses the order.\n",
                "-U and --sort=none disable grouping and reversal.\n",
                "Unsupported options are rejected before VFS I/O.\n",
            ));
        }
        if a == "--version" {
            return ok_out("tree (virtual-bash bounded profile) 1\n");
        }
        if a == "--gitfile" || a.starts_with("--gitfile=") {
            let filename = if let Some(filename) = a.strip_prefix("--gitfile=") {
                filename
            } else {
                i += 1;
                let Some(filename) = args.get(i) else {
                    return err_out("tree: Missing argument to --gitfile\n", 1);
                };
                filename
            };
            gitfiles.push(resolve_posix_path(cwd, filename));
            gitignore = true;
            i += 1;
        } else if a == "--fromfile" || a == "--fromtabfile" {
            fromfile = true;
            fromtabfile = a == "--fromtabfile";
            i += 1;
        } else if a == "--gitignore" {
            gitignore = true;
            i += 1;
        } else if a == "--prune" {
            prune = true;
            i += 1;
        } else if a == "--matchdirs" {
            matchdirs = true;
            i += 1;
        } else if a == "--si" {
            show_size = true;
            human_size_base = Some(1000);
            i += 1;
        } else if a == "--noreport" {
            report = false;
            i += 1;
        } else if a == "--nolinks" {
            nolinks = true;
            i += 1;
        } else if a == "--ignore-case" {
            ignore_case = true;
            i += 1;
        } else if a == "--dirsfirst" || a == "--filesfirst" {
            dirs_first = Some(a == "--dirsfirst");
            i += 1;
        } else if a == "--sort" || a.starts_with("--sort=") {
            let value = if let Some(value) = a.strip_prefix("--sort=") {
                Some(value)
            } else {
                i += 1;
                args.get(i).map(String::as_str)
            };
            let Some(value) = value.filter(|value| !value.is_empty()) else {
                return err_out(&format!("tree: Missing argument to {a}\n"), 1);
            };
            if value.eq_ignore_ascii_case("ctime") {
                return err_out("tree: unsupported sort mode: ctime\n", 2);
            }
            let Some(mode) = ["name", "version", "size", "mtime", "none"]
                .into_iter()
                .find(|mode| mode.eq_ignore_ascii_case(value))
            else {
                return BuiltinOutcome {
                    stdout: "name,version,size,mtime,ctime,none\n".to_string(),
                    stderr: format!("tree: Sort type '{value}' not valid, should be one of: "),
                    exit_code: 1,
                };
            };
            sort_mode = mode.to_string();
            i += 1;
        } else if let Some(fl) = a.strip_prefix("--filelimit=") {
            filelimit = fl.parse().ok();
            i += 1;
        } else if a == "--filelimit" && i + 1 < args.len() {
            filelimit = args[i + 1].parse().ok();
            i += 2;
        } else if let Some(cs) = a.strip_prefix("--charset=") {
            explicit_charset = Some(cs.to_string());
            i += 1;
        } else if a == "--charset" && i + 1 < args.len() {
            explicit_charset = Some(args[i + 1].clone());
            i += 2;
        } else if !a.starts_with("--") {
            let chars: Vec<char> = a[1..].chars().collect();
            let mut j = 0usize;
            while j < chars.len() {
                match chars[j] {
                    'a' => show_all = true,
                    'd' => dirs_only = true,
                    'l' => follow_links = true,
                    'x' => one_filesystem = true,
                    'f' => full_path = true,
                    'F' => classify = true,
                    'p' => permissions = true,
                    's' => show_size = true,
                    'h' => {
                        show_size = true;
                        human_size_base.get_or_insert(1024);
                    }
                    'Q' => quote_names = true,
                    'q' => question_names = true,
                    'N' => literal_names = true,
                    'A' => ansi = true,
                    'S' => explicit_charset = Some("IBM437".to_string()),
                    'i' => indent = false,
                    'J' => format = TreeFormat::Json,
                    'X' => format = TreeFormat::Xml,
                    'r' => reverse = true,
                    'v' => sort_mode = "version".to_string(),
                    't' => sort_mode = "mtime".to_string(),
                    'U' => sort_mode = "none".to_string(),
                    'n' => {}
                    'L' | 'P' | 'I' | 'H' | 'T' | 'o' => {
                        let flag = chars[j];
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            // tree accepts a leading '+' only in a separate depth argument.
                            if flag == 'L' && !chars[j + 1].is_ascii_digit() {
                                return err_out("tree: -L must be between 1 and Infinity\n", 1);
                            }
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return err_out(
                                &format!("tree: option requires an argument -- '{flag}'\n"),
                                2,
                            );
                        };
                        match flag {
                            'L' => match val.parse::<isize>() {
                                Ok(n) if n >= 1 => max_depth = Some(n as usize),
                                _ => {
                                    return err_out("tree: -L must be between 1 and Infinity\n", 1);
                                }
                            },
                            'P' => include_pats.push(val),
                            'I' => exclude_pats.push(val),
                            'o' => output_file = Some(val),
                            'H' => {
                                html_base = val;
                                format = TreeFormat::Html;
                            }
                            'T' => html_title = val,
                            _ => {}
                        }
                        break;
                    }
                    other => {
                        return err_out(&format!("tree: unsupported option: -{other}\n"), 2);
                    }
                }
                j += 1;
            }
            i += 1;
        } else {
            return err_out(&format!("tree: unsupported option: {a}\n"), 2);
        }
    }
    if operands.is_empty() {
        operands.push(".".to_string());
    }
    if format == TreeFormat::Html {
        ansi = false;
    }
    let mut ignores = Vec::new();
    for path in gitfiles {
        match tree_ignore::IgnoreFile::read(&path, fs, budget) {
            Ok(file) => ignores.push(file),
            Err(_) => return err_out("tree: Could not load gitignore file\n", 1),
        }
    }
    if gitignore && let Some(gitdir) = env.get("GIT_DIR")
        && let Ok(file) = tree_ignore::IgnoreFile::read(
            &resolve_posix_path(&resolve_posix_path(cwd, gitdir), "info/exclude"), fs, budget,
        )
    {
        ignores.push(file);
    }
    // Branch charset overrides do not change the locale used to display names.
    let utf8_names = tree_locale_utf8(env);
    let charset = explicit_charset.as_deref().or_else(|| env.get("TREE_CHARSET").map(String::as_str));
    let branches: [&[u8]; 3] = if charset.is_some_and(|cs| cs.eq_ignore_ascii_case("IBM437") || cs.eq_ignore_ascii_case("CP437")) {
        [b"\xc3\xc4\xc4 ", b"\xc0\xc4\xc4 ", b"\xb3   "]
    } else if detect_tree_utf8(explicit_charset.as_deref(), env) {
        ["├── ".as_bytes(), "└── ".as_bytes(), "│   ".as_bytes()]
    } else {
        [b"|-- ", b"`-- ", b"|   "]
    };
    let branches = branches.map(bytes_to_stream_string);
    let nl = if indent { "\n" } else { "" };
    let pad1 = if indent { "  " } else { "" };
    let mut out = String::new();
    let mut err_buf = String::new();
    let mut exit_code = 0;
    if format == TreeFormat::Json {
        out.push_str(&format!("[{nl}"));
    } else if format == TreeFormat::Xml {
        out.push_str("<?xml version=\"1.0\"");
        if let Some(charset) = explicit_charset.as_deref() {
            out.push_str(&format!(" encoding=\"{}\"", tree_xml_escape(charset)));
        }
        out.push_str(&format!("?>{nl}<tree>{nl}"));
    } else if format == TreeFormat::Html {
        let title = tree_xml_escape(&html_title);
        out.push_str(&format!(
            "<!DOCTYPE html>\n<html>\n<head>\n<meta charset=\"UTF-8\">\n<title>{title}</title>\n</head>\n<body>\n<h1>{title}</h1>\n"
        ));
    }
    let mut dir_count = 0usize;
    let mut file_count = 0usize;
    for (idx, op) in operands.iter().enumerate() {
        if format == TreeFormat::Json && idx > 0 {
            out.push_str(&format!(",{nl}"));
        }
        let root_path = resolve_posix_path(cwd, op);
        if !fromfile && operand_stat(fs, budget, &root_path, false).is_err() {
            let msg = format!("no such file or directory, lstat '{root_path}'");
            if format == TreeFormat::Json {
                out.push_str(&format!(
                    "{pad1}{{\"type\":\"unknown\",\"name\":{},\"error\":{}}}",
                    tree_json_escape(op),
                    tree_json_escape(&msg)
                ));
            } else if format == TreeFormat::Xml {
                out.push_str(&format!(
                    "{pad1}<unknown name=\"{}\"><error>error opening dir</error>\n{pad1}</unknown>{nl}",
                    tree_xml_escape(op)
                ));
                exit_code = 2;
                continue;
            } else if format == TreeFormat::Html {
                out.push_str(&format!("{}  [{}]<br>\n", tree_xml_escape(op), tree_xml_escape(&msg)));
            } else {
                write_tree_name(&mut out, op, quote_names, question_names, literal_names, utf8_names);
                out.push_str(&format!("  [{msg}]\n"));
            }
            err_buf.push_str(&format!("tree: {op}: {msg}\n"));
            exit_code = 1;
            continue;
        }
        let list_memory = budget.alloc_guard.scope();
        let entry = if fromfile {
            match tree_fromfile::read(op, &root_path, &mut stdin, fromtabfile, fs, budget, &list_memory) {
                Ok(entry) => entry,
                Err(error) => return err_out(&format!("tree: {op}: {error}\n"), 1),
            }
        } else {
            inspect_tree_entry(root_path, op.clone(), op.clone(), fs, budget)
        };
        let root_identity = entry.identity.clone();
        if one_filesystem && !fromfile && entry.is_dir && root_identity.is_none() {
            return err_out("tree: device identity unknown; cannot restrict traversal to one filesystem\n", 2);
        }
        let root_filesystem = if one_filesystem { root_identity.as_ref() } else { None };
        let mut observed_dirs = Vec::new();
        if visit_tree_entry(
            entry,
            &[],
            &mut observed_dirs,
            "",
            true,
            0,
            max_depth,
            show_all,
            dirs_only,
            prune && !dirs_only,
            matchdirs,
            follow_links,
            root_filesystem,
            full_path,
            classify,
            permissions,
            show_size,
            human_size_base,
            timefmt,
            quote_names,
            question_names,
            literal_names,
            utf8_names,
            indent,
            format,
            &html_base,
            nolinks,
            dirs_first,
            &sort_mode,
            reverse,
            filelimit,
            &branches,
            ansi,
            ignore_case,
            &include_pats,
            &exclude_pats,
            gitignore,
            &mut ignores,
            show_info,
            &mut info_files,
            fs,
            &mut dir_count,
            &mut file_count,
            &mut out,
            budget,
        ) {
            exit_code = 2;
        }
    }
    if report {
        if format == TreeFormat::Json {
            if dirs_only {
                out.push_str(&format!(
                    ",{nl}{pad1}{{\"type\":\"report\",\"directories\":{dir_count}}}"
                ));
            } else {
                out.push_str(&format!(
                    ",{nl}{pad1}{{\"type\":\"report\",\"directories\":{dir_count},\"files\":{file_count}}}"
                ));
            }
        } else if format == TreeFormat::Xml {
            out.push_str(&format!(
                "{pad1}<report>{nl}{pad1}{pad1}<directories>{dir_count}</directories>{nl}"
            ));
            if !dirs_only {
                out.push_str(&format!("{pad1}{pad1}<files>{file_count}</files>{nl}"));
            }
            out.push_str(&format!("{pad1}</report>{nl}"));
        } else {
            if format == TreeFormat::Html {
                out.push_str("<p>");
            }
            let dir_word = if dir_count == 1 {
                "directory"
            } else {
                "directories"
            };
            if dirs_only {
                out.push_str(&format!("\n{dir_count} {dir_word}\n"));
            } else {
                let file_word = if file_count == 1 { "file" } else { "files" };
                out.push_str(&format!(
                    "\n{dir_count} {dir_word}, {file_count} {file_word}\n"
                ));
            }
            if format == TreeFormat::Html {
                out.push_str("</p>\n");
            }
        }
    }
    if format == TreeFormat::Json {
        out.push_str(&format!("{nl}]\n"));
    } else if format == TreeFormat::Xml {
        out.push_str("</tree>\n");
    } else if format == TreeFormat::Html {
        out.push_str("</body>\n</html>\n");
    }
    if let Some(filename) = output_file {
        let path = match command_operand(cwd, &filename) {
            Ok(path) => path,
            Err(error) => return err_out(&format!("tree: {filename}: {error}\n"), 1),
        };
        if let Err(error) = super::write_operand(
            fs,
            budget,
            &path,
            &stream_string_to_bytes(&out),
            FuseCreateFlag::Write,
        ) {
            err_buf.push_str(&format!("tree: {filename}: {error}\n"));
            exit_code = 1;
        }
        out.clear();
    }
    BuiltinOutcome {
        stdout: out,
        stderr: err_buf,
        exit_code,
    }
}

fn is_csv_text(text: &str) -> bool {
    let mut records = 0usize;
    let mut columns = 0usize;
    let mut fields = 1usize;
    let mut record_start = 0usize;
    #[derive(Clone, Copy, PartialEq, Eq)]
    enum CsvState {
        Start,
        Unquoted,
        Quoted,
        Closed,
    }
    let mut state = CsvState::Start;
    let bytes = text.as_bytes();
    let mut idx = 0usize;
    while idx < bytes.len() {
        let ch = bytes[idx];
        if state == CsvState::Quoted {
            if ch == b'"' {
                if bytes.get(idx + 1) == Some(&b'"') {
                    idx += 2;
                    continue;
                }
                state = CsvState::Closed;
            }
            idx += 1;
            continue;
        }
        if ch == b',' {
            fields += 1;
            state = CsvState::Start;
        } else if ch == b'\n' {
            if fields < 2 || (records > 0 && fields != columns) {
                return false;
            }
            records += 1;
            columns = fields;
            fields = 1;
            state = CsvState::Start;
            record_start = idx + 1;
        } else if ch == b'\r' && bytes.get(idx + 1) == Some(&b'\n') {
            // handled on \n
        } else if ch == b'"' && state == CsvState::Start {
            state = CsvState::Quoted;
        } else {
            if ch == b'"' || ch == b'\r' || state == CsvState::Closed {
                return false;
            }
            state = CsvState::Unquoted;
        }
        idx += 1;
    }
    if record_start < bytes.len() {
        if state == CsvState::Quoted || fields < 2 || (records > 0 && fields != columns) {
            return false;
        }
        records += 1;
    }
    records >= 2
}

fn detect_text_format(text: &str) -> Option<(&'static str, &'static str)> {
    if let Some(line_end) = text.find('\n')
        && text.starts_with("#!")
    {
        let header = text[2..line_end].trim().replace('\t', " ");
        let words: Vec<&str> = header.split(' ').filter(|w| !w.is_empty()).collect();
        let first = words.first().copied().unwrap_or("");
        let name = first.rsplit('/').next().unwrap_or(first);
        let interp = if name == "env" {
            words.get(1).copied().unwrap_or("")
        } else {
            name
        };
        if matches!(
            interp,
            "sh" | "bash" | "ash" | "ksh" | "zsh" | "csh" | "tcsh"
        ) {
            return Some(("shell script", "text/x-shellscript"));
        }
        if interp == "perl" {
            return Some(("Perl script", "text/x-perl"));
        }
        if interp == "python"
            || (interp.starts_with("python")
                && interp.len() > 6
                && interp.as_bytes()[6].is_ascii_digit()
                && interp[6..].chars().all(|c| c.is_ascii_digit() || c == '.'))
        {
            return Some(("Python script", "text/x-script.python"));
        }
    }
    // file 5.45's make rule searches line-start all: targets in the first 100 lines.
    if text.split('\n').take(100).any(|line| line.starts_with("all:")) {
        return Some(("makefile script", "text/x-makefile"));
    }
    let svg = if let Some(xml) = text.strip_prefix("<?xml") {
        xml.find("<svg").map(|offset| &xml[offset..])
    } else {
        Some(text)
    };
    if let Some(suffix) = svg.and_then(|text| text.strip_prefix("<svg"))
        && matches!(
            suffix.as_bytes().first(),
            Some(b' ' | b'\t' | b'\r' | b'\n' | b'/' | b'>')
        )
    {
        return Some(("SVG image", "image/svg+xml"));
    }
    let lower = text.to_ascii_lowercase();
    if lower.starts_with("<?xml")
        && lower
            .as_bytes()
            .get(5)
            .map(|b| matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
            .unwrap_or(false)
    {
        return Some(("XML document", "text/xml"));
    }
    for marker in ["<!doctype html", "<html", "<head", "<title"] {
        let mut search_from = 0usize;
        while let Some(rel) = lower[search_from..].find(marker) {
            let off = search_from + rel;
            let after = lower
                .as_bytes()
                .get(off + marker.len())
                .copied()
                .unwrap_or(0);
            if matches!(after, b' ' | b'\t' | b'\r' | b'\n' | b'\x0c' | b'>') {
                return Some(("HTML document", "text/html"));
            }
            search_from = off + marker.len();
        }
    }
    // Match file's include directive rule within its 8 KiB source search window.
    let prefix = &text.as_bytes()[..text.len().min(8192)];
    if prefix
        .split(|&byte| byte == b'\n')
        .any(|line| line.starts_with(b"#include"))
    {
        return Some(("C source", "text/x-c"));
    }
    None
}

fn classify_file_bytes(bytes: &[u8], fmt: &FileFormatOpts) -> (String, &'static str, &'static str) {
    let exclude = &fmt.exclude;
    let soft = !exclude.contains("soft");
    if bytes.is_empty() {
        return ("empty".to_string(), "inode/x-empty", "binary");
    }
    if soft && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return ("PNG image data".to_string(), "image/png", "binary");
    }
    if soft && (bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a")) {
        return ("GIF image data".to_string(), "image/gif", "binary");
    }
    if soft && bytes.starts_with(b"\xff\xd8\xff") {
        return ("JPEG image data".to_string(), "image/jpeg", "binary");
    }
    if soft && bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return ("WebP image data".to_string(), "image/webp", "binary");
    }
    if soft && bytes.len() >= 12
        && bytes.starts_with(b"RIFF")
        && &bytes[8..12] == b"WAVE"
        && u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) >= 4
    {
        return ("RIFF WAVE audio".to_string(), "audio/x-wav", "binary");
    }
    if soft && (bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*")) {
        return ("TIFF image data".to_string(), "image/tiff", "binary");
    }
    if soft && bytes.len() >= 26
        && &bytes[0..2] == b"BM"
        && matches!(
            u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]),
            12 | 40 | 52 | 56 | 108 | 124
        )
    {
        return ("PC bitmap image data".to_string(), "image/bmp", "binary");
    }
    if soft && bytes.len() >= 22
        && &bytes[0..4] == b"\x00\x00\x01\x00"
        && u16::from_le_bytes([bytes[4], bytes[5]]) > 0
    {
        return (
            "MS Windows icon resource".to_string(),
            "image/vnd.microsoft.icon",
            "binary",
        );
    }
    if soft && bytes.starts_with(b"%PDF-") {
        return ("PDF document".to_string(), "application/pdf", "binary");
    }
    if soft && bytes.starts_with(b"\x1f\x8b") {
        return (
            "gzip compressed data".to_string(),
            "application/gzip",
            "binary",
        );
    }
    if soft && bytes.starts_with(b"BZh") {
        return (
            "bzip2 compressed data".to_string(),
            "application/x-bzip2",
            "binary",
        );
    }
    if soft && bytes.starts_with(b"\xfd7zXZ\x00") {
        return (
            "XZ compressed data".to_string(),
            "application/x-xz",
            "binary",
        );
    }
    if soft && bytes.starts_with(b"\x28\xb5\x2f\xfd") {
        return (
            "Zstandard compressed data".to_string(),
            "application/zstd",
            "binary",
        );
    }
    if soft && (bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06")) {
        if let Ok((members, _)) = super::codecs::zip_directory(bytes.len(), |range| {
            Ok(std::borrow::Cow::Borrowed(&bytes[range]))
        }) && members.iter().any(|member| member.name == "xl/workbook.xml")
        {
            return (
                "Microsoft Excel 2007+".to_string(),
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "binary",
            );
        }
        return ("Zip archive data".to_string(), "application/zip", "binary");
    }
    if soft && bytes.starts_with(b"7z\xbc\xaf\x27\x1c") {
        return (
            "7-zip archive data".to_string(),
            "application/x-7z-compressed",
            "binary",
        );
    }
    if soft && ((bytes.len() >= 14 && bytes.starts_with(b"Rar!\x1a\x07\x00"))
        || (bytes.len() >= 16 && bytes.starts_with(b"Rar!\x1a\x07\x01\x00")))
    {
        return (
            "RAR archive data".to_string(),
            "application/x-rar",
            "binary",
        );
    }
    if !exclude.contains("tar") && bytes.len() >= 262 && &bytes[257..262] == b"ustar" {
        return (
            "POSIX tar archive".to_string(),
            "application/x-tar",
            "binary",
        );
    }
    if soft && bytes.len() >= 52
        && bytes.starts_with(b"\x7fELF")
        && matches!(bytes[4], 1 | 2)
        && matches!(bytes[5], 1 | 2)
        && bytes[6] == 1
        && (bytes[4] == 1 || bytes.len() >= 64)
    {
        let elf_type = if bytes[5] == 1 {
            u16::from_le_bytes([bytes[16], bytes[17]])
        } else {
            u16::from_be_bytes([bytes[16], bytes[17]])
        };
        let mime = match elf_type {
            1 => "application/x-object",
            2 => "application/x-executable",
            3 => "application/x-sharedlib",
            _ => "application/octet-stream",
        };
        let bits = if bytes[4] == 1 { "32" } else { "64" };
        let kind = match elf_type {
            2 => "executable",
            3 => "shared object",
            _ => "object",
        };
        return (format!("ELF {bits}-bit {kind}"), mime, "binary");
    }
    if soft && bytes.len() >= 64 && &bytes[0..2] == b"MZ" {
        let offset = u32::from_le_bytes([bytes[60], bytes[61], bytes[62], bytes[63]]) as usize;
        if offset >= 64 && offset + 24 <= bytes.len() && &bytes[offset..offset + 4] == b"PE\x00\x00"
        {
            return (
                "PE executable".to_string(),
                "application/vnd.microsoft.portable-executable",
                "binary",
            );
        }
        return (
            "DOS executable".to_string(),
            "application/x-dosexec",
            "binary",
        );
    }
    if soft && bytes.starts_with(b"\x00asm") {
        return (
            "WebAssembly binary module".to_string(),
            "application/wasm",
            "binary",
        );
    }
    if soft && bytes.starts_with(b"SQLite format 3\x00") {
        return (
            "SQLite 3.x database".to_string(),
            "application/vnd.sqlite3",
            "binary",
        );
    }
    if !exclude.contains("cdf") && bytes.len() >= 512
        && bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
        && bytes[28..30] == [0xfe, 0xff]
    {
        return (
            "OLE Compound Document".to_string(),
            "application/x-ole-storage",
            "binary",
        );
    }
    let mut encoding = "utf-8";
    let mut bom = 0usize;
    if bytes.starts_with(&[0xff, 0xfe, 0x00, 0x00]) {
        encoding = "utf-32le";
        bom = 4;
    } else if bytes.starts_with(&[0x00, 0x00, 0xfe, 0xff]) {
        encoding = "utf-32be";
        bom = 4;
    } else if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        bom = 3;
    } else if bytes.starts_with(&[0xff, 0xfe]) {
        encoding = "utf-16le";
        bom = 2;
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        encoding = "utf-16be";
        bom = 2;
    }

    let text: String = if encoding == "utf-32le" || encoding == "utf-32be" {
        let payload = &bytes[bom..];
        let (units, remainder) = payload.as_chunks::<4>();
        if !remainder.is_empty() {
            return ("data".to_string(), "application/octet-stream", "binary");
        }
        // Each four-byte scalar needs at most four UTF-8 bytes.
        let mut text = String::with_capacity(payload.len());
        for &unit in units {
            let code = if encoding == "utf-32le" {
                u32::from_le_bytes(unit)
            } else {
                u32::from_be_bytes(unit)
            };
            let Some(ch) = char::from_u32(code) else {
                return ("data".to_string(), "application/octet-stream", "binary");
            };
            text.push(ch);
        }
        text
    } else if encoding == "utf-16le" || encoding == "utf-16be" {
        let payload = &bytes[bom..];
        if payload.len() % 2 != 0 {
            return ("data".to_string(), "application/octet-stream", "binary");
        }
        let units: Vec<u16> = payload
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| {
                if encoding == "utf-16le" {
                    u16::from_le_bytes([c[0], c[1]])
                } else {
                    u16::from_be_bytes([c[0], c[1]])
                }
            })
            .collect();
        match String::from_utf16(&units) {
            Ok(s) => s,
            Err(_) => return ("data".to_string(), "application/octet-stream", "binary"),
        }
    } else {
        match std::str::from_utf8(&bytes[bom..]) {
            Ok(s) => s.to_string(),
            Err(_) => {
                if bom > 0 {
                    return ("data".to_string(), "application/octet-stream", "binary");
                }
                encoding = "iso-8859-1";
                bytes.iter().map(|&b| b as char).collect()
            }
        }
    };

    if text.is_empty() && bytes.len() > bom {
        return ("data".to_string(), "application/octet-stream", "binary");
    }
    for ch in text.chars() {
        let code = ch as u32;
        if (code < 32 && !matches!(code, 8 | 9 | 10 | 12 | 13 | 27))
            || ((127..=159).contains(&code) && code != 0x85)
        {
            return ("data".to_string(), "application/octet-stream", "binary");
        }
    }
    if bom == 0 && bytes.iter().all(|&b| b < 128 || b == 0x85) {
        encoding = "us-ascii";
    }
    let base_desc = match encoding {
        "us-ascii" => "ASCII text",
        "iso-8859-1" => "ISO-8859 text",
        "utf-8" => "Unicode text, UTF-8",
        "utf-16le" => "Unicode text, UTF-16, little-endian",
        "utf-16be" => "Unicode text, UTF-16, big-endian",
        "utf-32le" => "Unicode text, UTF-32, little-endian",
        "utf-32be" => "Unicode text, UTF-32, big-endian",
        _ => "ASCII text",
    };
    let (mut crlf, mut cr, mut lf, mut nel) = (false, false, false, false);
    let mut previous = '\0';
    for character in text.chars() {
        if character == '\u{85}' {
            nel = true;
        }
        if character == '\n' {
            if previous == '\r' {
                crlf = true;
            } else {
                lf = true;
            }
        } else if previous == '\r' {
            cr = true;
        }
        previous = character;
    }
    let endings: Vec<&str> = [(crlf, "CRLF"), (cr, "CR"), (lf, "LF"), (nel, "NEL")]
        .into_iter()
        .filter_map(|(present, name)| present.then_some(name))
        .collect();
    // file's UTF-32 BOM description does not include a line-terminator suffix.
    let terminators = if encoding.starts_with("utf-32") {
        String::new()
    } else if endings.is_empty() {
        ", with no line terminators".to_string()
    } else if crlf || cr || nel {
        format!(", with {} line terminators", endings.join(", "))
    } else {
        String::new()
    };
    let trimmed = text.trim_start_matches([' ', '\t', '\r', '\n']);
    let output_encoding = if exclude.contains("encoding") { "binary" } else { encoding };
    if !exclude.contains("json") && (trimmed.starts_with('{') || trimmed.starts_with('['))
        && mcp_protocol_rust::json::parse(
            text.as_bytes(),
            mcp_protocol_rust::json::Limits::default(),
        )
        .is_ok()
    {
        let mut desc = "JSON text data".to_string();
        if fmt.keep_going && (exclude.contains("text") || exclude.contains("ascii")) {
            desc.push_str("\n- data");
        } else if fmt.keep_going {
            let unicode_text = if encoding.starts_with("utf-") {
                " text"
            } else {
                ""
            };
            desc.push_str(&format!("\n- , {base_desc}{unicode_text}{terminators}"));
        }
        return (desc, "application/json", output_encoding);
    }
    if !exclude.contains("csv") && !exclude.contains("encoding") && is_csv_text(&text) {
        return (format!("CSV text, {base_desc}{terminators}"), "text/csv", output_encoding);
    }
    if soft && text.starts_with("{\\rtf") && text.as_bytes().get(5).is_some_and(u8::is_ascii_digit) {
        let ansi = if text[6..].starts_with("\\ansi") { ", ANSI" } else { "" };
        return (
            format!("Rich Text Format data, version {}{ansi}", text.as_bytes()[5] as char),
            "text/rtf",
            output_encoding,
        );
    }
    if exclude.contains("text") || exclude.contains("ascii") {
        return ("data".to_string(), "application/octet-stream", output_encoding);
    }
    if soft && text.starts_with("%!PS-Adobe-3.0") {
        return (
            "PostScript document text conforming DSC level 3.0".to_string(),
            "application/postscript",
            output_encoding,
        );
    }
    if soft && let Some((fmt_desc, fmt_mime)) = detect_text_format(&text) {
        (format!("{fmt_desc}, {base_desc}{terminators}"), fmt_mime, output_encoding)
    } else {
        (format!("{base_desc}{terminators}"), "text/plain", output_encoding)
    }
}

// The portable filename profile keeps printable Unicode regardless of locale.
// Escape bytes, not code points, so the original spelling remains recoverable.
fn render_file_name(
    name: &str,
    raw: bool,
    budget: &ExecutionBudget,
) -> Result<(String, usize), String> {
    use std::fmt::Write;

    let limit = budget
        .remaining_output_bytes()
        .min(budget.limits.max_memory_bytes);
    let exceeded = || {
        let (name, maximum) = if limit == budget.remaining_output_bytes() {
            ("maxOutputBytes", budget.limits.max_output_bytes)
        } else {
            ("maxMemoryBytes", budget.limits.max_memory_bytes)
        };
        budget.record_exceeded(crate::ShellLimits::limit_error(name, maximum))
    };
    budget.check_cancelled()?;
    if crate::vfs::stream_byte_len(name) > limit {
        return Err(exceeded());
    }
    let bytes = stream_string_to_bytes(name);
    let mut out = String::new();
    let mut width = 0usize;
    for chunk in bytes.utf8_chunks() {
        for ch in chunk.valid().chars() {
            budget.tick_loop()?;
            let dangerous = ch.is_control()
                || matches!(ch, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{206f}');
            if !raw && dangerous {
                for byte in ch.encode_utf8(&mut [0; 4]).bytes() {
                    write!(out, "\\{byte:03o}").unwrap();
                    width += 4;
                }
            } else {
                out.push_str(&crate::vfs::shell_text(ch.encode_utf8(&mut [0; 4])));
                width += super::coreutils::fold_char_width(ch as u32).max(1);
            }
            if out.len() > limit {
                return Err(exceeded());
            }
        }
        for &byte in chunk.invalid() {
            budget.tick_loop()?;
            if raw {
                out.push_str(&bytes_to_stream_string(&[byte]));
                width += 1;
            } else {
                write!(out, "\\{byte:03o}").unwrap();
                width += 4;
            }
            if out.len() > limit {
                return Err(exceeded());
            }
        }
    }
    Ok((out, width))
}

#[derive(Clone)]
struct FileFormatOpts {
    exclude: std::collections::BTreeSet<&'static str>,
    bytes: Option<usize>,
    brief: bool,
    raw: bool,
    no_pad: bool,
    no_buffer: bool,
    preserve_date: bool,
    follow: bool,
    error: bool,
    padding: usize,
    mime_type: bool,
    mime_encoding: bool,
    apple: bool,
    keep_going: bool,
    extension: bool,
    separator: String,
    print0: usize,
}

impl FileFormatOpts {
    fn format_classification(&self, desc: String, mime: &str, encoding: &str) -> String {
        if self.extension {
            return if mime == "image/png" { "png" } else { "???" }.to_string();
        }
        if self.apple {
            let code = if mime == "image/gif" { "8BIMGIFf" } else { "UNKNUNKN" };
            return if self.mime_encoding {
                format!("{code}; charset={encoding}")
            } else {
                code.to_string()
            };
        }
        let keep_json = self.keep_going && mime == "application/json";
        let content = if self.mime_type {
            let mut content = mime.to_string();
            if keep_json {
                content.push_str(if self.exclude.contains("text") || self.exclude.contains("ascii") {
                    "\n- application/octet-stream"
                } else {
                    "\n- text/plain"
                });
            }
            if self.mime_encoding {
                content.push_str(&format!("; charset={encoding}"));
            }
            content
        } else if self.mime_encoding {
            if keep_json {
                format!("\n- {encoding}")
            } else {
                encoding.to_string()
            }
        } else {
            desc
        };
        if keep_json && !self.raw {
            content.replace('\n', "\\012")
        } else {
            content
        }
    }
}

fn cmd_file(
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
    write: &mut super::CommandWriter<'_>,
) -> BuiltinOutcome {
    // Include unsupported file/libmagic options so their prefixes stay ambiguous.
    const LONG_OPTIONS: &[&str] = &[
        "--apple", "--brief", "--checking-printout", "--compile", "--debug", "--dereference",
        "--error", "--exclude", "--exclude-quiet", "--extension", "--files-from", "--help",
        "--keep-going", "--list", "--magic-file", "--mime", "--mime-encoding", "--mime-type",
        "--no-buffer", "--no-dereference", "--no-pad", "--no-sandbox", "--parameter",
        "--preserve-date", "--print0", "--raw", "--separator", "--special-files",
        "--uncompress", "--uncompress-noreport", "--version",
    ];
    let mut fmt = FileFormatOpts {
        exclude: Default::default(),
        bytes: None,
        brief: false,
        raw: false,
        no_pad: false,
        no_buffer: false,
        preserve_date: false,
        follow: env.contains_key("POSIXLY_CORRECT"),
        error: false,
        padding: 0,
        mime_type: false,
        mime_encoding: false,
        apple: false,
        keep_going: false,
        extension: false,
        separator: ":".to_string(),
        print0: 0,
    };
    let mut out = ok_out("");
    let mut names: Vec<String> = Vec::new();
    let mut input = Some(stdin);
    let mut has_list = false;
    let mut options = true;
    let mut i = 0usize;
    while i < args.len() {
        if let Err(error) = budget.check_cancelled() {
            out.exit_code = 1;
            write(2, &format!("file: {error}\n"), &mut out);
            return out;
        }
        let a = &args[i];
        if options && a == "--" {
            options = false;
            i += 1;
            continue;
        }
        if !options || !a.starts_with('-') || a == "-" {
            names.push(a.clone());
            i += 1;
            continue;
        }
        let long = a.starts_with("--");
        let eq = if long { a.find('=') } else { None };
        let flags: Vec<String> = if long {
            let option = &a[..eq.unwrap_or(a.len())];
            let resolved = if LONG_OPTIONS.contains(&option) {
                option
            } else {
                let mut matches = LONG_OPTIONS.iter().filter(|name| name.starts_with(option));
                match (matches.next(), matches.next()) {
                    (Some(name), None) => name,
                    _ => option,
                }
            };
            vec![resolved.to_string()]
        } else {
            a[1..].chars().map(|c| format!("-{c}")).collect()
        };
        for (pos, flag) in flags.iter().enumerate() {
            if matches!(flag.as_str(), "-F" | "--separator" | "-f" | "--files-from" | "-P" | "--parameter" | "-e" | "--exclude" | "--exclude-quiet") {
                let attached = if long {
                    eq.map(|idx| a[idx + 1..].to_string())
                } else if pos + 1 < flags.len() {
                    Some(a[pos + 2..].to_string())
                } else {
                    None
                };
                let val = match attached {
                    Some(v) => v,
                    None if i + 1 < args.len() => {
                        i += 1;
                        args[i].clone()
                    }
                    None => {
                        out.exit_code = 2;
                        write(2, &format!("file: option '{flag}' requires an argument\n"), &mut out);
                        return out;
                    }
                };
                if flag == "-F" || flag == "--separator" {
                    fmt.separator = val;
                } else if matches!(flag.as_str(), "-e" | "--exclude" | "--exclude-quiet") {
                    // Retain only known names, bounding storage for repeated/quiet options.
                    if let Some(name) = ["apptype", "ascii", "cdf", "compress", "csv", "elf", "encoding", "soft", "tar", "json", "simh", "text", "tokens"]
                        .into_iter().find(|name| *name == val)
                    {
                        fmt.exclude.insert(name);
                    } else if flag != "--exclude-quiet" {
                        out.exit_code = 1;
                        write(2, &format!("file: unknown test '{val}'\n"), &mut out);
                        return out;
                    }
                } else if flag == "-P" || flag == "--parameter" {
                    let Some(bytes) = val.strip_prefix("bytes=")
                        .filter(|value| !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()))
                        .and_then(|value| value.parse().ok()) else {
                            out.exit_code = 2;
                            write(2, &format!("file: invalid parameter '{val}' (expected bytes=N)\n"), &mut out);
                            return out;
                        };
                    fmt.bytes = Some(bytes);
                } else {
                    has_list = true;
                    let list = val;
                    let mut fopts = fmt.clone();
                    // A stdin filename list owns stdin; a '-' record in it sees EOF.
                    let mut empty = String::new();
                    let mut reader = if list == "-" {
                        input.take().unwrap_or(CommandInput { text: &mut empty, file: None })
                    } else {
                        CommandInput { text: &mut empty, file: None }
                    };
                    let mut stopped = false;
                    let mut invalid_utf8 = false;
                    let mut pending = Vec::new();
                    let memory = budget.alloc_guard.scope();
                    let mut emit = |name: &str, options: &FileFormatOpts| -> Result<(), String> {
                        let (record, failed) = file_record(name, options, &mut input, cwd, fs, budget)?;
                        out.exit_code |= i32::from(failed);
                        if !write(1, &record, &mut out) {
                            stopped = true;
                            return Err(String::new());
                        }
                        Ok(())
                    };
                    let read = (|| {
                        if let Some(source) = reader.file {
                            source.admit_bounded_read()?;
                        }
                        reader.read_records(&list, cwd, fs, budget, false, b'\n', |record| {
                            let name = std::str::from_utf8(record).map_err(|_| {
                                invalid_utf8 = true;
                                "filename list must contain UTF-8 names".to_string()
                            })?;
                            let name = crate::vfs::shell_text(name);
                            if fopts.no_buffer || fopts.no_pad || fopts.brief || fopts.print0 >= 2 {
                                emit(&name, &fopts)
                            } else {
                                memory.reserve(name.len().saturating_add(std::mem::size_of::<String>()))
                                    .map_err(|error| budget.record_exceeded(error))?;
                                let display = if name == "-" { "/dev/stdin" } else { name.as_ref() };
                                fopts.padding = fopts.padding.max(render_file_name(display, fopts.raw, budget)?.1);
                                pending.push(name.into_owned());
                                Ok(())
                            }
                        })
                    })();
                    let emitted = pending.into_iter().try_for_each(|name| emit(&name, &fopts));
                    let read = emitted.and(read);
                    if stopped {
                        return out;
                    }
                    if let Err(error) = read {
                        out.exit_code = if invalid_utf8 { 2 } else { 1 };
                        write(2, &format!("file: {list}: {error}\n"), &mut out);
                        return out;
                    }
                }
                break;
            }
            if long && eq.is_some() {
                out.exit_code = 2;
                write(2, &format!("file: unsupported option '{a}'\n"), &mut out);
                return out;
            }
            match flag.as_str() {
                // Native output already awaits the writer for each record.
                "-n" | "--no-buffer" => fmt.no_buffer = true,
                "-b" | "--brief" => fmt.brief = true,
                "-r" | "--raw" => fmt.raw = true,
                "-N" | "--no-pad" => fmt.no_pad = true,
                "-E" => fmt.error = true,
                "-p" | "--preserve-date" => fmt.preserve_date = true,
                "-L" | "--dereference" => fmt.follow = true,
                "-h" | "--no-dereference" => fmt.follow = false,
                "-i" | "--mime" => {
                    fmt.mime_type = true;
                    fmt.mime_encoding = true;
                }
                "--mime-type" => fmt.mime_type = true,
                "--mime-encoding" => fmt.mime_encoding = true,
                "--apple" => fmt.apple = true,
                "-k" | "--keep-going" => fmt.keep_going = true,
                "--extension" => fmt.extension = true,
                "-0" | "--print0" => fmt.print0 = (fmt.print0 + 1).min(2),
                "--help" => {
                    write(1,
                        "Usage: file [-bEiknrhLN0vp] [-e TEST] [-F SEPARATOR] [-f NAMEFILE] [-P bytes=N] [--mime-type] [--mime-encoding] [--apple] [--extension] [--] FILE...\nClassify bounded VFS content; '-' reads stdin. -h is the default unless POSIXLY_CORRECT is set; explicit -h/-L override it.\n-E reports missing paths as ERROR records and returns failure.\n-k includes the text match after JSON; -r prints literal continuation separators.\nOptions: --exclude, --exclude-quiet, --parameter bytes=N, --brief, --no-pad, --preserve-date, --mime, --dereference, --no-dereference, --separator, --print0, --files-from, --no-buffer, --keep-going, --raw, --help, -v, --version\nNo decompression, external magic database, or complete format validation.\n",
                        &mut out,
                    );
                    return out;
                }
                "-v" | "--version" => {
                    write(1, "file (virtual-bash-file-v1)\n", &mut out);
                    return out;
                }
                _ => {
                    out.exit_code = 2;
                    write(2, &format!("file: unsupported option '{flag}'\n"), &mut out);
                    return out;
                }
            }
        }
        i += 1;
    }

    if names.is_empty() && !has_list {
        return err_out("file: missing file operand (use '-' for stdin)\n", 2);
    }

    if !fmt.no_pad && !fmt.brief && fmt.print0 < 2 {
        for name in &names {
            let display = if name == "-" { "/dev/stdin" } else { name };
            match render_file_name(display, fmt.raw, budget) {
                Ok((_, width)) => fmt.padding = fmt.padding.max(width),
                Err(error) => {
                    out.exit_code = 1;
                    write(2, &format!("file: {error}\n"), &mut out);
                    return out;
                }
            }
        }
    }
    for name in names {
        match file_record(&name, &fmt, &mut input, cwd, fs, budget) {
            Ok((record, failed)) => {
                out.exit_code |= i32::from(failed);
                if !write(1, &record, &mut out) {
                    return out;
                }
            }
            Err(error) => {
                out.exit_code = 1;
                if !write(2, &format!("file: {name}: {error}\n"), &mut out) {
                    return out;
                }
            }
        }
    }
    out
}

fn file_record(
    name: &str,
    fopts: &FileFormatOpts,
    input: &mut Option<CommandInput<'_>>,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<(String, bool), String> {
    budget.check_cancelled()?;
    let describe = !fopts.mime_type && !fopts.mime_encoding;
    let mut failed = false;
    let content: String = if name == "-" {
        let mut bytes = Vec::new();
        if let Some(mut stdin) = input.take() {
            if let Some(maximum) = fopts.bytes {
                if maximum != 0 {
                    if let Some(source) = stdin.file {
                        source.admit_bounded_read()?;
                        source.read(stdin.text, maximum, |chunk, _| {
                            bytes.extend_from_slice(chunk);
                            Ok((true, chunk.len()))
                        })?;
                    } else {
                        bytes = crate::vfs::stream_string_to_bytes(stdin.text);
                        bytes.truncate(maximum);
                        if bytes.len() > budget.limits.max_input_bytes {
                            return Err(budget.record_exceeded(crate::ShellLimits::limit_error(
                                "maxInputBytes", budget.limits.max_input_bytes,
                            )));
                        }
                    }
                }
            } else {
                if let Some(source) = stdin.file {
                    source.admit_bounded_read()?;
                }
                stdin.append_bytes(&mut bytes)?;
            }
        }
        let (desc, mime, enc) = classify_file_bytes(&bytes, fopts);
        fopts.format_classification(desc, mime, enc)
    } else {
        let p = resolve_posix_path(cwd, name);
        let st_res = if fopts.follow {
            operand_stat(fs, budget, &p, true).map(|entry| entry.metadata)
        } else {
            operand_stat(fs, budget, &p, false).map(|entry| entry.metadata)
        };
        match st_res {
            Err(_) if fopts.error => {
                failed = true;
                format!("ERROR: cannot stat `{name}' (No such file or directory)")
            }
            Err(_) => format!("cannot open `{name}' (No such file or directory)"),
            Ok(st) => {
                let (desc, mime, enc) = match st.kind {
                    VfsEntryKind::Character => (
                        "character special".to_string(),
                        "inode/chardevice",
                        "binary",
                    ),
                    VfsEntryKind::Fifo => {
                        ("fifo (named pipe)".to_string(), "inode/fifo", "binary")
                    }
                    VfsEntryKind::Socket => ("socket".to_string(), "inode/socket", "binary"),
                    VfsEntryKind::Directory => {
                        ("directory".to_string(), "inode/directory", "binary")
                    }
                    VfsEntryKind::Symlink => {
                        let target = read_link_operand(fs, budget, &p)?;
                        let d = if describe && !fopts.apple && !fopts.extension && !target.is_empty() {
                            let broken = match operand_stat(fs, budget, &p, true) {
                                Ok(_) => "",
                                Err(error) if error.starts_with("ENOENT:") => {
                                    budget.check_cancelled()?;
                                    "broken "
                                }
                                Err(error) => return Err(error),
                            };
                            format!("{broken}symbolic link to {target}")
                        } else {
                            "symbolic link".to_string()
                        };
                        (d, "inode/symlink", "binary")
                    }
                    VfsEntryKind::File => {
                        if (st.mode & 0o170000) == 0o020000 {
                            (
                                "character special".to_string(),
                                "inode/chardevice",
                                "binary",
                            )
                        } else {
                            let bytes = match fopts.bytes {
                                Some(0) => Vec::new(),
                                Some(maximum) => {
                                    use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file_stream, run_fuse_future};
                                    let options = FuseReadOptions {
                                        resolution: budget.fuse_path_options(&p)?,
                                        end_exclusive: Some(maximum as u64),
                                        noatime: fopts.preserve_date,
                                        max_bytes: Some(budget.limits.max_input_bytes),
                                        ..Default::default()
                                    };
                                    let read = (|| {
                                        let stream = run_fuse_future(read_fuse_file_stream(
                                            fs, &crate::vfs::stream_string_to_bytes(&p), &options,
                                        ))?;
                                        let mut bytes = Vec::new();
                                        for chunk in stream {
                                            bytes.extend_from_slice(&chunk?);
                                        }
                                        Ok(bytes)
                                    })();
                                    read.map_err(|error| super::operand_read_error(budget, error))?
                                }
                                None => {
                                    use crate::vfs::fuse_runtime::{FuseReadOptions, read_fuse_file};
                                    run_fuse_future(read_fuse_file(
                                        fs,
                                        &stream_string_to_bytes(&p),
                                        &FuseReadOptions {
                                            resolution: budget.fuse_path_options(&p)?,
                                            max_bytes: Some(budget.limits.max_input_bytes),
                                            noatime: fopts.preserve_date,
                                            ..Default::default()
                                        },
                                    )).map_err(|error| super::operand_read_error(budget, error))?
                                }
                            };
                            classify_file_bytes(&bytes, fopts)
                        }
                    }
                };
                fopts.format_classification(desc, mime, enc)
            }
        }
    };
    let content = render_file_name(&content, fopts.raw, budget)?.0;
    let labeled = !fopts.brief && !name.is_empty();
    let (display, width) = if labeled {
        render_file_name(if name == "-" { "/dev/stdin" } else { name }, fopts.raw, budget)?
    } else {
        (String::new(), 0)
    };
    let nul_after = if labeled && fopts.print0 > 0 { "\0" } else { "" };
    let separator = if labeled && fopts.print0 < 2 { fopts.separator.as_str() } else { "" };
    let padding = if labeled && fopts.print0 < 2 {
        if fopts.no_pad { 1 } else { fopts.padding.saturating_sub(width) + 1 }
    } else {
        0
    };
    let term = if fopts.print0 >= 2 { "\0" } else { "\n" };
    let row_len = [display.len(), nul_after.len(), separator.len(), padding, content.len(), term.len()]
        .into_iter().fold(0usize, usize::saturating_add);
    let limit = budget.remaining_output_bytes().min(budget.limits.max_memory_bytes);
    if row_len > limit {
        let (name, maximum) = if limit == budget.remaining_output_bytes() {
            ("maxOutputBytes", budget.limits.max_output_bytes)
        } else {
            ("maxMemoryBytes", budget.limits.max_memory_bytes)
        };
        return Err(budget.record_exceeded(crate::ShellLimits::limit_error(name, maximum)));
    }
    let mut record = String::with_capacity(row_len);
    record.push_str(&display);
    record.push_str(nul_after);
    record.push_str(separator);
    record.extend(std::iter::repeat_n(' ', padding));
    record.push_str(&content);
    record.push_str(term);
    budget.check_cancelled()?;
    Ok((record, failed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse_runtime::{
        FuseRemovePathOptions, link_fuse_path, remove_fuse_path, rename_fuse_path,
        setattr_fuse_path, symlink_fuse_path,
    };

    #[test]
    fn file_list_stops_before_later_options_when_writer_rejects_or_cancels() {
        for cancel in [false, true] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/a", b"hello\n").unwrap();
            fixture_file(&fs, "/names", b"a\n").unwrap();
            let budget = ExecutionBudget::default();
            let mut records = Vec::new();
            let result = cmd_file(
                &["-b".into(), "-f".into(), "names".into(), "--nonesuch".into()],
                CommandInput { text: &mut String::new(), file: None },
                "/", &BTreeMap::new(), &fs, &budget,
                &mut |fd, text, out| {
                    if fd == 1 {
                        records.push(text.to_owned());
                        if cancel {
                            budget.cancel_token.cancel();
                        } else {
                            out.exit_code = 1;
                            return false;
                        }
                    }
                    super::super::capture_write(fd, text, out)
                },
            );
            assert_eq!(records, ["ASCII text\n"]);
            assert_eq!(result.exit_code, 1);
            assert!(!result.stderr.contains("--nonesuch"));
        }
    }

    #[test]
    fn file_no_buffer_waits_for_each_write_before_classifying_the_next_record() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/a", b"hello\n").unwrap();
        fixture_file(&fs, "/b", b"hello\n").unwrap();
        fixture_file(&fs, "/names", b"a\nb\n").unwrap();
        let mut writes = Vec::new();
        let result = cmd_file(
            &["-n".into(), "-f".into(), "names".into()],
            CommandInput { text: &mut String::new(), file: None },
            "/", &BTreeMap::new(), &fs, &ExecutionBudget::default(),
            &mut |fd, text, _| {
                assert_eq!(fd, 1);
                writes.push(text.to_owned());
                if writes.len() == 1 {
                    fixture_file(&fs, "/b", b"").unwrap();
                }
                true
            },
        );
        assert_eq!(result.exit_code, 0);
        assert_eq!(writes, ["a: ASCII text\n", "b: empty\n"]);
    }

    #[test]
    fn file_no_buffer_stops_on_writer_rejection_or_cancellation_between_records() {
        for cancel in [false, true] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/names", b"a\nb\n").unwrap();
            let budget = ExecutionBudget::default();
            let mut writes = 0;
            let result = cmd_file(
                &["-n".into(), "-f".into(), "names".into()],
                CommandInput { text: &mut String::new(), file: None },
                "/", &BTreeMap::new(), &fs, &budget,
                &mut |fd, _, out| {
                    if fd == 1 {
                        writes += 1;
                        if cancel {
                            budget.cancel_token.cancel();
                        } else {
                            out.exit_code = 1;
                            return false;
                        }
                    }
                    true
                },
            );
            assert_eq!(writes, 1);
            assert_eq!(result.exit_code, 1);
        }
    }

    fn fixture_dir(fs: &dyn FuseFileSystem, path: &str) -> Result<(), String> {
        run_fuse_future(mkdir_fuse_path(
            fs,
            &stream_string_to_bytes(path),
            &FuseMkdirPathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .map(|_| ())
    }

    fn fixture_file(fs: &dyn FuseFileSystem, path: &str, bytes: &[u8]) -> Result<(), String> {
        fixture_dir(fs, &crate::vfs::dirname_posix_path(path))?;
        run_fuse_future(crate::vfs::fuse_runtime::write_fuse_file(
            fs,
            &stream_string_to_bytes(path),
            bytes,
            &OpenFuseOutputOptions {
                mode: Some(0o644),
                ..Default::default()
            },
        ))
    }

    fn fixture_symlink(fs: &dyn FuseFileSystem, target: &str, path: &str) -> Result<(), String> {
        run_fuse_future(symlink_fuse_path(
            fs,
            &stream_string_to_bytes(target),
            &stream_string_to_bytes(path),
            &Default::default(),
        ))
    }

    fn fixture_hard_link(fs: &dyn FuseFileSystem, source: &str, path: &str) -> Result<(), String> {
        run_fuse_future(link_fuse_path(
            fs,
            &stream_string_to_bytes(source),
            &stream_string_to_bytes(path),
            false,
            &Default::default(),
        ))
    }

    fn fixture_mode(fs: &dyn FuseFileSystem, path: &str, mode: u32) -> Result<(), String> {
        run_fuse_future(setattr_fuse_path(
            fs,
            &stream_string_to_bytes(path),
            &FuseAttributes {
                mode: Some(mode),
                ..Default::default()
            },
            &Default::default(),
        ))
        .map(|_| ())
    }

    fn fixture_mtime(fs: &dyn FuseFileSystem, path: &str, millis: i64) -> Result<(), String> {
        run_fuse_future(setattr_fuse_path(
            fs,
            &stream_string_to_bytes(path),
            &FuseAttributes {
                mtime_ns: Some(i128::from(millis) * 1_000_000),
                ..Default::default()
            },
            &Default::default(),
        ))
        .map(|_| ())
    }

    fn metadata(fs: &dyn FuseFileSystem, path: &str, follow: bool) -> Result<FileStat, String> {
        operand_stat(fs, &ExecutionBudget::default(), path, follow).map(|stat| stat.metadata)
    }

    fn contents(fs: &dyn FuseFileSystem, path: &str) -> Result<Vec<u8>, String> {
        collect_operand(fs, &ExecutionBudget::default(), path)
    }

    fn link_text(fs: &dyn FuseFileSystem, path: &str) -> Result<String, String> {
        read_link_operand(fs, &ExecutionBudget::default(), path)
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn access_time_belongs_to_the_inode_and_filesystem() {
        let first = MemoryVfs::new().fuse();
        let second = MemoryVfs::new().fuse();
        for fs in [&first, &second] {
            fixture_file(fs, "/clock", b"x").unwrap();
        }
        let second_atime = metadata(&second, "/clock", true).unwrap().atime_ms;
        fixture_hard_link(&first, "/clock", "/alias").unwrap();
        let touched = cmd_touch(
            &args(&["-a", "-t", "200001010000", "/clock"]),
            "/",
            &BTreeMap::new(),
            &first,
            &ExecutionBudget::default(),
            crate::vfs::now_ms(),
        );
        assert_eq!(touched.exit_code, 0, "{}", touched.stderr);
        let listing = |fs: &dyn FuseFileSystem, path| {
            cmd_ls(&args(&["-lu", path]), "/", &BTreeMap::new(), fs, &ExecutionBudget::default()).stdout
        };
        assert_eq!(
            metadata(&second, "/clock", true).unwrap().atime_ms,
            second_atime
        );
        assert_eq!(metadata(&first, "/alias", true).unwrap().atime_ms, 946_684_800_000.0);
        assert!(listing(&first, "/alias").contains("Jan  1  2000"));
        run_fuse_future(remove_fuse_path(&first, b"/clock", &Default::default())).unwrap();
        fixture_file(&first, "/clock", b"new").unwrap();
        assert_ne!(
            metadata(&first, "/clock", true).unwrap().atime_ms,
            metadata(&first, "/alias", true).unwrap().atime_ms
        );
        assert_eq!(metadata(&first, "/alias", true).unwrap().atime_ms, 946_684_800_000.0);
    }

    #[test]
    fn ls_directory_reads_are_lexical_even_without_a_sort_key() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/alpha", b"").unwrap();
        fixture_file(&fs, "/\u{10000}", b"").unwrap();
        fixture_file(&fs, "/\u{e000}", b"").unwrap();
        assert_eq!(
            cmd_ls(&args(&["-U"]), "/", &BTreeMap::new(), &fs, &ExecutionBudget::default()).stdout,
            "alpha\ndev\n\u{e000}\n\u{10000}\n"
        );
        fixture_symlink(&fs, ".", "/cycle").unwrap();
        let result = cmd_ls(&args(&["-LR"]), "/", &BTreeMap::new(), &fs, &ExecutionBudget::default());
        assert_eq!(
            result.stderr,
            "ls: ELOOP: too many symbolic links encountered '/cycle'\n"
        );
        assert!(!result.stdout.contains("/cycle:"));
    }

    #[test]
    fn ls_long_rows_follow_links_only_when_requested() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/d/prog", &vec![0; 1025]).unwrap();
        fixture_mode(&fs, "/d/prog", 0o4755).unwrap();
        fixture_hard_link(&fs, "/d/prog", "/d/also").unwrap();
        fixture_symlink(&fs, "prog", "/d/link").unwrap();
        fixture_mtime(&fs, "/d/prog", 0).unwrap();
        let ls = |flags, path| cmd_ls(&args(&[flags, path]), "/", &BTreeMap::new(), &fs, &ExecutionBudget::default());
        assert_eq!(
            ls("-lhFQ", "/d/prog").stdout,
            "-rwsr-xr-x 2 0 0 1.1K Jan  1  1970 \"/d/prog\"*\n"
        );
        assert!(ls("-lF", "/d/link").stdout.ends_with(" /d/link -> prog*\n"));
        assert_eq!(
            ls("-liL", "/d/link").stdout.split_once(' ').unwrap().0,
            ls("-i", "/d/also").stdout.split_once(' ').unwrap().0
        );
        fixture_symlink(&fs, "absent", "/d/dangling").unwrap();
        let failed = ls("-lL", "/d");
        assert_eq!(failed.exit_code, 1);
        assert_eq!(failed.stderr, "ls: ENOENT: no such file or directory, stat '/d/dangling'\n");
        assert_eq!(failed.stdout.lines().count(), 4);
        assert!(failed.stdout.contains("l????????? ? ? ?    ? ? dangling\n"));
        assert!(failed.stdout.ends_with(" prog\n"));
    }

    #[test]
    fn ls_owner_group_flags_and_missing_operands() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/file", b"x").unwrap();
        fixture_mtime(&fs, "/file", 0).unwrap();
        for (flag, columns) in [("-g", "1 0"), ("-o", "1 0"), ("-n", "1 0 0"), ("-go", "1")] {
            let result = cmd_ls(&args(&[flag, "/file", "/missing"]), "/", &BTreeMap::new(), &fs, &ExecutionBudget::default());
            assert_eq!(result.exit_code, 2);
            assert_eq!(result.stdout, format!("-rw-r--r-- {columns} 1 Jan  1  1970 /file\n"));
            assert_eq!(result.stderr, "ls: ENOENT: no such file or directory, lstat '/missing'\n");
        }
    }

    #[test]
    fn ls_long_dates_distinguish_recent_old_and_future_timestamps() {
        let now = 1_577_934_245_000.0; // 2020-01-02 03:04:05 UTC
        for (time, expected) in [
            (0.0, "Jan  1  1970"),
            (now, "Jan  2 03:04"),
            (now + 1.0, "Jan  2  2020"),
            (now - 15_778_476_000.0, "Jul  3  2019"),
            (now - 15_778_476_000.0 + 1.0, "Jul  3 12:09"),
        ] {
            assert_eq!(format_ls_timestamp(time, now, ("%b %e %_5Y", "%b %e %H:%M"), None, &ExecutionBudget::default()).unwrap(), expected);
        }
        assert!(format_ls_timestamp(f64::NAN, now, ("%b %e %_5Y", "%b %e %H:%M"), None, &ExecutionBudget::default()).is_err());
    }

    #[test]
    fn ls_rejects_unsupported_options_before_listing() {
        let fs = MemoryVfs::new().fuse();
        for ch in "sk".chars() {
            let result = cmd_ls(
                &[format!("-l{ch}"), "missing".into()],
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            );
            assert_eq!(
                (result.exit_code, result.stdout.as_str(), result.stderr),
                (2, "", format!("ls: invalid option -- '{ch}'\n"))
            );
        }
        assert_eq!(
            cmd_ls(&args(&["--sort"]), "/", &BTreeMap::new(), &fs, &ExecutionBudget::default()).stderr,
            "ls: --sort requires 'time' or 'size'\n"
        );
        assert_eq!(
            cmd_ls(
                &args(&["--indicator-style="]),
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default()
            )
            .stderr,
            "ls: ambiguous argument '' for '--indicator-style'\nValid arguments are:\n  - 'none'\n  - 'slash'\n  - 'file-type'\n  - 'classify'\nTry 'ls --help' for more information.\n"
        );
    }

    #[test]
    fn mv_preserves_file_identity_and_refuses_to_merge_existing_trees() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/from", b"one").unwrap();
        fixture_hard_link(&fs, "/from", "/alias").unwrap();
        fixture_file(&fs, "/to", b"two").unwrap();
        let result =
            try_run_fs_command("mv", &args(&["from", "to"]), "", "/", &BTreeMap::new(), &fs)
                .unwrap();
        assert_eq!(result.exit_code, 0);
        fixture_file(&fs, "/to", b"moved").unwrap();
        assert_eq!(contents(&fs, "/alias").unwrap(), b"moved");

        fixture_file(&fs, "/tree/file", b"source").unwrap();
        fixture_file(&fs, "/dir/tree/file", b"keep").unwrap();
        let result = try_run_fs_command(
            "mv",
            &args(&["tree", "dir"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(result.exit_code, 1);
        assert_eq!(
            result.stderr,
            "mv: ENOTEMPTY: directory not empty, rename '/tree' -> '/dir/tree'\n"
        );
        assert_eq!(contents(&fs, "/tree/file").unwrap(), b"source");
        assert_eq!(contents(&fs, "/dir/tree/file").unwrap(), b"keep");
    }

    #[test]
    fn empty_filesystem_operands_preserve_files_on_failure() {
        for (cmd, operands) in [
            ("mkdir", vec!["-p", ""]),
            ("rmdir", vec![""]),
            ("touch", vec!["-c", ""]),
            ("touch", vec!["-r", "", "/copy"]),
            ("cp", vec!["-R", "", "/copy"]),
            ("cp", vec!["/w/a", ""]),
        ] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/w/a", b"A").unwrap();
            let r =
                try_run_fs_command(cmd, &args(&operands), "", "/w", &BTreeMap::new(), &fs).unwrap();
            assert_eq!(
                r.stderr,
                format!("{cmd}: ENOENT: no such file or directory ''\n"),
                "{cmd} {operands:?}"
            );
            assert_eq!(r.exit_code, 1);
            assert_eq!(contents(&fs, "/w/a").unwrap(), b"A");
            assert!(!metadata(&fs, "/copy", false).is_ok());
        }
    }

    #[test]
    fn ln_rejects_incomplete_options_before_replacing_any_file() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/existing", b"keep").unwrap();
        for (argv, error) in [
            (
                vec!["-sf", "new", "/existing", "-t"],
                "option requires an argument -- 't'",
            ),
            (
                vec!["-sf", "new", "/existing", "-vS"],
                "option requires an argument -- 'S'",
            ),
            (
                vec!["-sf", "new", "/existing", "--suffix"],
                "option '--suffix' requires an argument",
            ),
            (
                vec!["--force=yes"],
                "option '--force' does not take an argument",
            ),
            (vec!["-h"], "invalid option -- 'h'"),
            (
                vec!["--backup=bad"],
                "invalid argument 'bad' for 'backup type'",
            ),
            (vec!["-T", "a"], "missing operand"),
            (vec!["-T", "a", "b", "c"], "extra operand 'c'"),
        ] {
            let r = try_run_fs_command("ln", &args(&argv), "", "/", &BTreeMap::new(), &fs).unwrap();
            assert_eq!(r.exit_code, 2, "{argv:?}");
            assert_eq!(r.stderr, format!("ln: {error}\n"));
            assert_eq!(contents(&fs, "/existing").unwrap(), b"keep");
            assert!(metadata(&fs, "/existing~", false).is_err());
        }
        let argv = ["--backup=numbered", "--backup", "-sf", "new", "/existing"];
        let r = try_run_fs_command("ln", &args(&argv), "", "/", &BTreeMap::new(), &fs).unwrap();
        assert_eq!(r.exit_code, 0, "{}", r.stderr);
        assert_eq!(contents(&fs, "/existing~").unwrap(), b"keep");
        assert!(metadata(&fs, "/existing.~1~", false).is_err());
    }

    #[test]
    fn ln_uses_the_joined_child_for_every_phase_of_directory_replacement() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/tree/dir").unwrap();
        fixture_symlink(&fs, "/tree/dir", "/alias").unwrap();
        fixture_file(&fs, "/tree/src", b"untouched").unwrap();
        fixture_file(&fs, "/src", b"source").unwrap();
        let r = try_run_fs_command(
            "ln",
            &args(&["-sf", "/src", "/alias/.."]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(contents(&fs, "/tree/src").unwrap(), b"untouched");
        assert_eq!(
            r.stderr,
            "ln: EEXIST: source and destination are the same file '/src'\n"
        );
        assert_eq!(r.exit_code, 1);
    }

    #[test]
    fn ln_can_replace_a_final_symlink_whose_target_cannot_be_traversed() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/file", b"keep").unwrap();
        for (path, target) in [("/loop", "/loop"), ("/broken", "/file/child")] {
            fixture_symlink(&fs, target, path).unwrap();
            let r = try_run_fs_command(
                "ln",
                &args(&["-sb", "new", path]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(r.exit_code, 0, "{}", r.stderr);
            assert_eq!(link_text(&fs, path).unwrap(), "new");
            assert_eq!(link_text(&fs, &format!("{path}~")).unwrap(), target);
        }
    }

    #[test]
    fn ln_preserves_operand_order_when_the_destination_parent_is_missing() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/f", b"keep").unwrap();
        for (args_list, error) in [
            (
                vec!["", "/missing/x"],
                "ENOENT: no such file or directory ''",
            ),
            (
                vec!["-s", "", "/missing/x"],
                "ENOENT: no such file or directory, symlink ''",
            ),
            (
                vec!["/absent", "/missing/x"],
                "ENOENT: no such file or directory, link '/absent'",
            ),
            (
                vec!["-L", "/absent", "/missing/x"],
                "ENOENT: no such file or directory, realpath '/absent'",
            ),
            (
                vec!["/", "/missing/x"],
                "EBUSY: resource busy or locked '/'",
            ),
            (
                vec!["/f", "/missing/x"],
                "ENOENT: no such file or directory, link '/missing/x'",
            ),
            (
                vec!["/f", "/absent", "/missing/x"],
                "ENOTDIR: not a directory '/missing/x'",
            ),
            (
                vec!["-sf", "target", "/missing/../f"],
                "ENOENT: no such file or directory, symlink '/missing/../f'",
            ),
        ] {
            let r = try_run_fs_command("ln", &args(&args_list), "", "/", &BTreeMap::new(), &fs)
                .unwrap();
            assert_eq!(r.stderr, format!("ln: {error}\n"), "{args_list:?}");
            assert_eq!(r.exit_code, 1);
            assert_eq!(contents(&fs, "/f").unwrap(), b"keep");
            assert!(!metadata(&fs, "/missing", false).is_ok());
        }
    }

    #[test]
    fn ln_admits_all_symbolic_destinations_before_replacement_or_prompting() {
        let fs = MemoryVfs::new().fuse();
        fixture_symlink(&fs, "/dev/null", "/alias").unwrap();
        fixture_symlink(&fs, "/dev", "/devices").unwrap();
        for (operands, destination) in [
            (vec!["-sf", "", "/dev/null"], "/dev/null"),
            (vec!["-si", "new", "/alias"], "/alias"),
            (vec!["-sb", "new", "/devices/null"], "/devices/null"),
            (vec!["-s", "first", "null", "/dev"], "/dev/null"),
        ] {
            let r = try_run_fs_command("ln", &args(&operands), "y\n", "/", &BTreeMap::new(), &fs)
                .unwrap();
            assert_eq!(r.exit_code, 1);
            assert_eq!(
                r.stderr,
                format!("ln: ENOTSUP: operation not supported, ln '{destination}'\n")
            );
            assert_eq!(link_text(&fs, "/alias").unwrap(), "/dev/null");
            assert!(metadata(&fs, "/dev/first", false).is_err());
            assert!(metadata(&fs, "/dev/null~", false).is_err());
        }
    }

    #[test]
    fn ln_does_not_unlink_or_back_up_files_for_an_empty_symbolic_source() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/w").unwrap();
        fixture_file(&fs, "/existing", b"keep").unwrap();
        for options in ["-sf", "-sb", "-si", "-srf"] {
            let r = try_run_fs_command(
                "ln",
                &args(&[options, "", "/existing"]),
                "y\n",
                "/w",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stderr.as_str()),
                (1, "ln: ENOENT: no such file or directory ''\n")
            );
            assert_eq!(contents(&fs, "/existing").unwrap(), b"keep");
            assert!(!metadata(&fs, "/existing~", false).is_ok());
        }
        for dest in ["/out", "/existing"] {
            let r = try_run_fs_command(
                "ln",
                &args(&["-s", "", dest]),
                "",
                "/w",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(
                (r.exit_code, r.stderr.as_str()),
                (1, "ln: ENOENT: no such file or directory, symlink ''\n")
            );
        }
        assert!(metadata(&fs, "/out", false).is_err());
        let r = try_run_fs_command(
            "ln",
            &args(&["-sr", "", "/out"]),
            "",
            "/w",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(r.exit_code, 0);
        assert_eq!(link_text(&fs, "/out").unwrap(), "w");
    }

    #[test]
    fn mv_never_substitutes_the_working_directory_for_an_empty_operand() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/w/f", b"F").unwrap();
        fixture_file(&fs, "/w/g", b"G").unwrap();
        fixture_dir(&fs, "/target").unwrap();
        for operands in [
            &["-T", "", "/out"][..],
            &["/w/f", ""],
            &["-t", "", "/w/f"],
            &["-nT", "", "/target"],
        ] {
            let r =
                try_run_fs_command("mv", &args(operands), "", "/w", &BTreeMap::new(), &fs).unwrap();
            assert_eq!(
                (r.exit_code, r.stderr.as_str()),
                (1, "mv: ENOENT: no such file or directory ''\n")
            );
            assert_eq!(contents(&fs, "/w/f").unwrap(), b"F");
            assert!(!metadata(&fs, "/out", false).is_ok());
        }
        let r = try_run_fs_command(
            "mv",
            &args(&["-v", "g", "", "f", "/target"]),
            "",
            "/w",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(
            (r.exit_code, r.stderr.as_str()),
            (1, "mv: ENOENT: no such file or directory ''\n")
        );
        assert_eq!(
            r.stdout,
            "renamed 'g' -> '/target/g'\nrenamed 'f' -> '/target/f'\n"
        );
        assert!(metadata(&fs, "/w", true).is_ok_and(|st| st.kind == VfsEntryKind::Directory));
        assert_eq!(contents(&fs, "/target/f").unwrap(), b"F");
    }

    #[test]
    fn mv_inspects_destination_components_before_interpreting_parent_paths() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src", b"keep").unwrap();
        fixture_file(&fs, "/tree/file", b"existing").unwrap();
        for (path, error) in [
            (
                "tree/missing/..",
                "mv: ENOENT: no such file or directory, rename '/src' -> '/tree/missing/..'\n",
            ),
            (
                "tree/file/.",
                "mv: ENOTDIR: not a directory, lstat '/tree/file/.'\n",
            ),
        ] {
            let result =
                try_run_fs_command("mv", &args(&["src", path]), "", "/", &BTreeMap::new(), &fs)
                    .unwrap();
            assert_eq!(result.stderr, error);
            assert_eq!(result.exit_code, 1);
            assert_eq!(contents(&fs, "/src").unwrap(), b"keep");
        }
    }

    #[test]
    fn mv_dot_destination_matches_memory_directory_entry_lookup() {
        for destination in ["tree/.", "tree//.", "link/."] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/src", b"keep").unwrap();
            fixture_dir(&fs, "/tree").unwrap();
            fixture_symlink(&fs, "tree", "/link").unwrap();
            let result = try_run_fs_command(
                "mv", &args(&["src", destination]), "", "/", &BTreeMap::new(), &fs,
            ).unwrap();
            assert_eq!(result.exit_code, 0, "{destination}: {}", result.stderr);
            assert!(result.stdout.is_empty());
            assert!(result.stderr.is_empty());
            assert!(contents(&fs, "/src").unwrap_err().starts_with("ENOENT:"));
            assert_eq!(contents(&fs, "/tree/src").unwrap(), b"keep");
        }
    }

    #[test]
    fn mv_across_mounts_publishes_before_removal_and_keeps_other_names() {
        use crate::vfs::mount::{FuseMount, MountFuse};
        use std::sync::Arc;
        let root = Arc::new(MemoryVfs::new().fuse());
        let dest_memory = MemoryVfs::new();
        let dest = Arc::new(dest_memory.fuse());
        let fs = MountFuse::new(vec![
            FuseMount {
                path: "/".into(),
                core: root.clone(),
                read_only: false,
            },
            FuseMount {
                path: "/mnt".into(),
                core: dest.clone(),
                read_only: false,
            },
        ])
        .unwrap();
        fixture_file(root.as_ref(), "/tree/file", b"source").unwrap();
        fixture_hard_link(root.as_ref(), "/tree/file", "/peer").unwrap();
        fixture_mode(root.as_ref(), "/tree/file", 0o640).unwrap();
        fixture_symlink(root.as_ref(), "file", "/tree/link").unwrap();
        fixture_file(dest.as_ref(), "/dest", b"old").unwrap();
        fixture_hard_link(dest.as_ref(), "/dest", "/old-link").unwrap();
        let mv = |args_in: &[&str]| {
            try_run_fs_command("mv", &args(args_in), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        fixture_mode(dest.as_ref(), "/dest", 0o400).unwrap();
        fixture_mode(root.as_ref(), "/peer", 0o200).unwrap();
        let denied = mv(&["-b", "/peer", "/mnt/dest"]);
        assert_eq!(
            denied.stderr,
            "mv: EACCES: permission denied, openReadFile '/peer'\n"
        );
        assert!(metadata(root.as_ref(), "/peer", false).is_ok());
        assert_eq!(contents(dest.as_ref(), "/dest").unwrap(), b"old");
        assert!(!metadata(dest.as_ref(), "/dest~", false).is_ok());
        fixture_mode(root.as_ref(), "/peer", 0o640).unwrap();
        let moved = mv(&["-b", "/peer", "/mnt/dest"]);
        assert_eq!(moved.exit_code, 0, "{}", moved.stderr);
        assert!(!metadata(root.as_ref(), "/peer", false).is_ok());
        assert_eq!(contents(dest.as_ref(), "/dest").unwrap(), b"source");
        assert_eq!(contents(dest.as_ref(), "/dest~").unwrap(), b"old");
        assert_eq!(contents(dest.as_ref(), "/old-link").unwrap(), b"old");
        assert_eq!(
            metadata(dest.as_ref(), "/dest", true).unwrap().mode & 0o777,
            0o640
        );

        dest_memory.set_max_file_bytes(2);
        assert_ne!(mv(&["/tree", "/mnt/new"]).exit_code, 0);
        assert_eq!(contents(root.as_ref(), "/tree/file").unwrap(), b"source");
        assert!(metadata(dest.as_ref(), "/new/file", false).unwrap_err().starts_with("ENOENT:"));
        assert!(!metadata(dest.as_ref(), "/new/link", false).is_ok());
        run_fuse_future(remove_fuse_path(
            dest.as_ref(),
            b"/new",
            &FuseRemovePathOptions {
                recursive: true,
                ..Default::default()
            },
        ))
        .unwrap();
        dest_memory.set_max_file_bytes(64);
        let moved = mv(&["/tree", "/mnt/new"]);
        assert_eq!(moved.exit_code, 0, "{}", moved.stderr);
        assert!(!metadata(root.as_ref(), "/tree", false).is_ok());
        assert_eq!(link_text(dest.as_ref(), "/new/link").unwrap(), "file");
        assert_eq!(contents(dest.as_ref(), "/new/file").unwrap(), b"source");
    }

    #[test]
    fn mv_keeps_backup_aliases_and_restores_destination_when_rename_fails() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/from", b"new").unwrap();
        fixture_file(&fs, "/to", b"old").unwrap();
        fixture_hard_link(&fs, "/to", "/old-alias").unwrap();
        let result = try_run_fs_command(
            "mv",
            &args(&["-b", "from", "to"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0);
        fixture_file(&fs, "/to~", b"saved").unwrap();
        assert_eq!(contents(&fs, "/old-alias").unwrap(), b"saved");

        fixture_file(&fs, "/locked/file", b"keep").unwrap();
        fixture_mode(&fs, "/locked", 0o555).unwrap();
        let failed = try_run_fs_command(
            "mv",
            &args(&["-b", "locked/file", "to"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(failed.exit_code, 1);
        assert_eq!(contents(&fs, "/to").unwrap(), b"new");
        assert_eq!(contents(&fs, "/locked/file").unwrap(), b"keep");
    }

    #[test]
    fn backup_selection_rejects_ambiguous_controls_and_increments_large_numbers() {
        let fs = MemoryVfs::new().fuse();
        let nines = "9".repeat(30);
        fixture_file(&fs, "/src", b"NEW").unwrap();
        fixture_file(&fs, "/dst", b"OLD").unwrap();
        fixture_file(&fs, &format!("/dst.~{nines}~"), b"earlier").unwrap();
        for cmd in ["cp", "mv", "ln"] {
            let r = try_run_fs_command(
                cmd,
                &args(&["--backup=n", "/src", "/dst"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(r.exit_code, 2);
            assert_eq!(contents(&fs, "/dst").unwrap(), b"OLD");
        }
        let r = try_run_fs_command(
            "cp",
            &args(&["--backup=nu", "/src", "/dst"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(r.exit_code, 0);
        assert_eq!(
            contents(&fs, &format!("/dst.~1{}~", "0".repeat(30))).unwrap(),
            b"OLD"
        );
    }

    #[test]
    fn backup_aliases_must_remain_intact_when_the_destination_is_still_linked() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src", b"NEW").unwrap();
        fixture_file(&fs, "/dst", b"OLD").unwrap();
        assert_eq!(
            try_run_fs_command(
                "ln",
                &args(&["/dst", "/dst~"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs
            )
            .unwrap()
            .exit_code,
            0
        );
        for cmd in ["cp", "ln"] {
            let r = try_run_fs_command(
                cmd,
                &args(&["-b", "/src", "/dst"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(r.exit_code, 1);
            assert_eq!(contents(&fs, "/dst~").unwrap(), b"OLD");
            assert_eq!(contents(&fs, "/dst").unwrap(), b"OLD");
        }
    }

    #[test]
    fn backups_never_overwrite_the_source_and_retain_the_original_entry() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/file~", b"SOURCE").unwrap();
        fixture_file(&fs, "/file", b"OLD").unwrap();
        for cmd in ["ln", "cp"] {
            let result = try_run_fs_command(
                cmd,
                &args(&["-b", "/file~", "/file"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(result.exit_code, 1, "{cmd}");
            assert_eq!(contents(&fs, "/file~").unwrap(), b"SOURCE");
            assert_eq!(contents(&fs, "/file").unwrap(), b"OLD");
        }
        fixture_symlink(&fs, "file", "/alias").unwrap();
        let before = metadata(&fs, "/alias", false).unwrap().identity;
        let result = try_run_fs_command(
            "cp",
            &args(&["-b", "/file~", "/alias"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(metadata(&fs, "/alias~", false).unwrap().identity, before);
        assert_eq!(link_text(&fs, "/alias~").unwrap(), "file");
        assert_eq!(contents(&fs, "/file").unwrap(), b"OLD");
        assert_eq!(contents(&fs, "/alias").unwrap(), b"SOURCE");
    }

    #[test]
    fn recursive_copy_backs_up_replaced_children_and_keeps_the_existing_directory() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/a", b"NEW").unwrap();
        fixture_file(&fs, "/dst/a", b"OLD").unwrap();
        let result = try_run_fs_command(
            "cp",
            &args(&["-RbT", "/src", "/dst"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(contents(&fs, "/dst/a~").unwrap(), b"OLD");
        assert!(metadata(&fs, "/dst~", false).is_err());
        assert_eq!(contents(&fs, "/dst/a").unwrap(), b"NEW");
    }

    #[test]
    fn attributes_only_keeps_existing_contents_and_does_not_read_source_data() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/a", b"NEW").unwrap();
        fixture_file(&fs, "/dst/a", b"KEEP").unwrap();
        fixture_mode(&fs, "/src/a", 0o200).unwrap();
        fixture_mode(&fs, "/dst/a", 0o400).unwrap();
        fixture_mtime(&fs, "/src/a", 1234).unwrap();
        fixture_mtime(&fs, "/dst/a", 5678).unwrap();
        let copy = |argv: &[&str]| {
            try_run_fs_command("cp", &args(argv), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        for argv in [
            ["--attributes-only", "-f", "/src/a", "/dst/a"],
            ["--attributes-only", "-RT", "/src", "/dst"],
        ] {
            let result = copy(&argv);
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let st = metadata(&fs, "/dst/a", true).unwrap();
            assert_eq!((st.mode & 0o777, st.mtime_ms), (0o400, 5678.0));
            assert_eq!(contents(&fs, "/dst/a").unwrap(), b"KEEP");
        }
        let result = copy(&["--attributes-only", "-RbT", "/src", "/dst"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(contents(&fs, "/dst/a~").unwrap(), b"KEEP");
        let st = metadata(&fs, "/dst/a", true).unwrap();
        assert_eq!((st.mode & 0o777, st.size), (0o200, 0));
    }

    #[test]
    fn touch_validates_parent_traversal_and_continues_after_failed_creates() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/w/file", b"keep").unwrap();
        fixture_dir(&fs, "/w/real/sub").unwrap();
        fixture_symlink(&fs, "real/sub", "/w/alias").unwrap();
        let touch = |argv: &[&str]| {
            try_run_fs_command("touch", &args(argv), "", "/w", &BTreeMap::new(), &fs).unwrap()
        };
        let r = touch(&["absent/../wrong", "file/child", "alias/../created", "after"]);
        assert_eq!(r.exit_code, 1);
        assert_eq!(
            r.stderr,
            "touch: ENOENT: no such file or directory, writeFile '/w/absent/../wrong'\ntouch: ENOTDIR: not a directory, stat '/w/file/child'\n"
        );
        assert!(
            !metadata(&fs, "/w/wrong", false).is_ok()
                && !metadata(&fs, "/w/created", false).is_ok()
                && !metadata(&fs, "/w/absent", false).is_ok()
        );
        assert!(
            metadata(&fs, "/w/real/created", false).is_ok()
                && metadata(&fs, "/w/after", false).is_ok()
        );
        assert_eq!(touch(&["-c", "absent/child"]).exit_code, 0);
        assert_eq!(touch(&["-c", "file/child"]).exit_code, 1);
        fixture_symlink(&fs, "new", "/w/dangling").unwrap();
        assert_eq!(touch(&["dangling"]).exit_code, 0);
        assert_eq!(link_text(&fs, "/w/dangling").unwrap(), "new");
        assert!(metadata(&fs, "/w/new", false).is_ok());
    }

    #[test]
    fn touch_no_dereference_refuses_missing_operands_and_continues() {
        for (flags, status, creates) in [
            (vec!["-h"], 1, false),
            (vec!["--no-dereference"], 1, false),
            (vec!["-hc"], 0, false),
            (vec!["--no-dereference", "--no-create"], 0, false),
            (vec![], 0, true),
        ] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/w/existing", b"keep").unwrap();
            let mut argv = flags;
            argv.extend(["-d", "@42.123456789", "new", "existing", "after"]);
            let result = try_run_fs_command("touch", &args(&argv), "", "/w", &BTreeMap::new(), &fs).unwrap();
            assert_eq!(result.exit_code, status, "{argv:?}: {}", result.stderr);
            assert_eq!(result.stdout, "");
            if status == 1 {
                assert!(result.stderr.contains("ENOENT"), "{}", result.stderr);
                assert!(result.stderr.contains("/w/new"), "{}", result.stderr);
                assert!(result.stderr.contains("/w/after"), "{}", result.stderr);
            } else {
                assert_eq!(result.stderr, "");
            }
            for path in ["/w/new", "/w/after"] {
                if creates {
                    assert_eq!(contents(&fs, path).unwrap(), b"");
                } else {
                    assert!(metadata(&fs, path, false).unwrap_err().starts_with("ENOENT:"));
                }
            }
            let existing = crate::vfs::fuse_runtime::stat_fuse_path(&fs, b"/w/existing", &Default::default()).unwrap();
            assert_eq!(existing.atime_ns, Some(42_123_456_789));
            assert_eq!(existing.mtime_ns, Some(42_123_456_789));
            assert_eq!(contents(&fs, "/w/existing").unwrap(), b"keep");
        }
        let fs = MemoryVfs::new().fuse();
        let result = try_run_fs_command("touch", &args(&["-h", "/new"]), "", "/", &BTreeMap::new(), &fs).unwrap();
        assert_eq!(result.exit_code, 1, "{}", result.stderr);
        assert!(metadata(&fs, "/new", false).unwrap_err().starts_with("ENOENT:"));
    }

    #[test]
    fn touch_no_dereference_checks_all_operands_before_changing_timestamps() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/w/file", b"keep").unwrap();
        fixture_mtime(&fs, "/w/file", 12000).unwrap();
        fixture_symlink(&fs, "file", "/w/link").unwrap();
        fixture_symlink(&fs, "absent", "/w/dangling").unwrap();
        let touch = |argv: &[&str]| {
            try_run_fs_command("touch", &args(argv), "", "/w", &BTreeMap::new(), &fs).unwrap()
        };
        for (flag, path) in [
            ("-h", "link"),
            ("--no-dereference", "dangling"),
            ("-ch", "link"),
        ] {
            let r = touch(&[flag, "-t", "200101010000", "before", path, "after"]);
            assert_eq!(r.exit_code, 1);
            assert_eq!(
                r.stderr,
                format!("touch: ENOTSUP: symlink timestamps are unavailable, touch '/w/{path}'\n")
            );
            assert_eq!(metadata(&fs, "/w/file", true).unwrap().mtime_ms, 12000.0);
            for name in ["/w/before", "/w/after", "/w/absent"] {
                assert!(!metadata(&fs, name, false).is_ok());
            }
        }
        fixture_file(&fs, "/w/copy", b"keep").unwrap();
        assert_eq!(touch(&["-h", "-r", "link", "copy"]).exit_code, 0);
        assert_eq!(
            metadata(&fs, "/w/copy", true).unwrap().mtime_ms,
            metadata(&fs, "/w/link", false).unwrap().mtime_ms
        );
        assert_eq!(
            touch(&["-h", "-r", "missing", "copy"]).stderr,
            "touch: ENOENT: no such file or directory, lstat '/w/missing'\n"
        );
    }

    #[test]
    fn cp_rejects_unsupported_symlink_timestamps_before_changing_any_operand() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/a", b"NEW").unwrap();
        fixture_file(&fs, "/dst/a", b"KEEP").unwrap();
        fixture_symlink(&fs, "a", "/src/z").unwrap();
        let copy = |argv: &[&str]| {
            try_run_fs_command("cp", &args(argv), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        for argv in [
            vec!["-Rpv", "/src", "/dst"],
            vec!["-HpbR", "/src", "/dst"],
            vec!["-Rpv", "/absent", "/src/a", "/src/z", "/dst"],
        ] {
            let r = copy(&argv);
            let target = if argv.len() == 3 {
                "/dst/src/z"
            } else {
                "/dst/z"
            };
            assert_eq!(
                r.stderr,
                format!("cp: ENOTSUP: operation not supported, utimes '{target}'\n")
            );
            assert_eq!(r.stdout, "");
            assert!(metadata(&fs, "/dst/src", false).is_err());
            assert_eq!(contents(&fs, "/dst/a").unwrap(), b"KEEP");
        }
        let result = copy(&["-RpnT", "/src", "/dst"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(metadata(&fs, "/dst/z", false).is_err());
        assert_eq!(copy(&["-RLp", "/src", "/new"]).exit_code, 0);
        assert_eq!(contents(&fs, "/new/z").unwrap(), b"NEW");
    }

    #[test]
    fn link_operands_check_each_parent_before_dot_dot_and_keep_relative_link_text() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/w/file", b"OUTER").unwrap();
        fixture_file(&fs, "/w/real/file", b"INNER").unwrap();
        fixture_dir(&fs, "/w/real/sub").unwrap();
        fixture_symlink(&fs, "real/sub", "/w/alias").unwrap();
        fixture_file(&fs, "/w/dst", b"KEEP").unwrap();
        fixture_dir(&fs, "/w/private").unwrap();
        fixture_mode(&fs, "/w/private", 0o400).unwrap();
        let run = |argv: &[&str]| {
            try_run_fs_command("ln", &args(argv), "", "/w", &BTreeMap::new(), &fs).unwrap()
        };
        assert_eq!(
            run(&["-Pf", "private/../file", "dst"]).stderr,
            "ln: EACCES: permission denied, lstat '/w/private/../file'\n"
        );
        assert_eq!(
            run(&["-sf", "file", "missing/../dst"]).stderr,
            "ln: ENOENT: no such file or directory, symlink '/w/missing/../dst'\n"
        );
        assert_eq!(contents(&fs, "/w/dst").unwrap(), b"KEEP");
        assert_eq!(run(&["-Pf", "alias/../file", "out"]).exit_code, 0);
        assert_eq!(contents(&fs, "/w/out").unwrap(), b"INNER");
        assert_eq!(run(&["-srf", "alias/../file", "dst"]).exit_code, 0);
        assert_eq!(link_text(&fs, "/w/dst").unwrap(), "real/file");
        assert_eq!(run(&["-srfT", "alias/../file", "alias"]).exit_code, 0);
        assert_eq!(link_text(&fs, "/w/alias").unwrap(), "real/file");
    }

    #[test]
    fn hard_links_share_inodes_without_interpreting_symbolic_link_text() {
        let memory = MemoryVfs::new();
        let fs = memory.fuse();
        fixture_file(&fs, "/file", b"data").unwrap();
        fixture_symlink(&fs, "__hardlink__:/file", "/literal").unwrap();
        assert_eq!(link_text(&fs, "/literal").unwrap(), "__hardlink__:/file");
        fixture_symlink(&fs, "file", "/src").unwrap();
        let result = try_run_fs_command(
            "ln",
            &args(&["-P", "/src", "/alias"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            metadata(&fs, "/src", false).unwrap().identity,
            metadata(&fs, "/alias", false).unwrap().identity
        );
        run_fuse_future(rename_fuse_path(
            &fs,
            "/src".as_bytes(),
            "/alias".as_bytes(),
            false,
            &Default::default(),
        ))
        .unwrap();
        for p in ["/src", "/alias"] {
            assert_eq!(link_text(&fs, p).unwrap(), "file");
        }
        let snapshot = memory.export_entries().unwrap();
        let restored = MemoryVfs::new();
        restored.replace_entries(&snapshot).unwrap();
        let other = restored.fuse();
        assert_eq!(
            metadata(&other, "/src", false).unwrap().identity,
            metadata(&other, "/alias", false).unwrap().identity
        );
        assert_eq!(link_text(&other, "/literal").unwrap(), "__hardlink__:/file");
    }

    #[test]
    fn archive_links_copied_entries_to_each_other_without_linking_back_to_source() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/a", b"NEW").unwrap();
        fixture_hard_link(&fs, "/src/a", "/src/b").unwrap();
        fixture_symlink(&fs, "a", "/src/s").unwrap();
        fixture_hard_link(&fs, "/src/s", "/src/t").unwrap();
        fixture_file(&fs, "/dst/a", b"OLD").unwrap();
        fixture_dir(&fs, "/dst/keep").unwrap();
        fixture_symlink(&fs, "keep", "/dst/b").unwrap();
        let r = try_run_fs_command(
            "cp",
            &args(&["-abT", "/src", "/dst"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(r.exit_code, 0, "{}", r.stderr);
        for (a, b) in [("a", "b"), ("s", "t")] {
            let stat = |dir: &str, name: &str| metadata(&fs, &format!("/{dir}/{name}"), false).unwrap();
            assert_ne!(stat("dst", a).identity, stat("src", a).identity);
            assert_eq!(stat("dst", a).identity, stat("dst", b).identity);
            assert_eq!(stat("dst", a).nlink, Some(2));
        }
        assert_eq!(link_text(&fs, "/dst/b~").unwrap(), "keep");
        assert!(metadata(&fs, "/dst/keep", true).is_ok_and(|stat| stat.kind == VfsEntryKind::Directory));
    }

    #[test]
    fn preserve_links_rejects_unsupported_aliases_before_copying_earlier_operands() {
        let lower = MemoryVfs::new().fuse();
        fixture_file(&lower, "/first", b"A").unwrap();
        fixture_hard_link(&lower, "/first", "/second").unwrap();
        fixture_dir(&lower, "/dst").unwrap();
        let fs = crate::vfs::overlay::OverlayFuse::new(
            std::sync::Arc::new(lower),
            std::sync::Arc::new(MemoryVfs::new().fuse()),
        ).unwrap();
        let r = try_run_fs_command(
            "cp",
            &args(&["--preserve=links", "/first", "/second", "/dst"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(
            r.stderr,
            "cp: ENOTSUP: operation not supported, cp '/dst/first'\n"
        );
        assert!(metadata(&fs, "/dst/first", false).is_err());
    }

    #[test]
    fn copy_does_not_dereference_an_overlay_symlink_unconfirmed_by_its_layer() {
        let lower = MemoryVfs::new().fuse();
        fixture_file(&lower, "/src/below/data", b"lower").unwrap();
        let upper = MemoryVfs::new().fuse();
        fixture_dir(&upper, "/src").unwrap();
        fixture_symlink(&upper, "below", "/src/a").unwrap();
        let fs =
            crate::vfs::overlay::OverlayFuse::new(std::sync::Arc::new(lower), std::sync::Arc::new(upper)).unwrap();
        let r = try_run_fs_command(
            "cp",
            &args(&["-RL", "/src", "/dst"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(
            r.stderr,
            "cp: ENOENT: no such file or directory, realpath '/src/a'\n"
        );
        assert_eq!(r.exit_code, 1);
        assert!(metadata(&fs, "/dst/a", false).is_err());
        assert_eq!(link_text(&fs, "/src/a").unwrap(), "below");
    }

    #[test]
    fn copy_one_file_system_keeps_mount_directories_and_resets_the_boundary_per_operand() {
        let root = MemoryVfs::new().fuse();
        fixture_file(&root, "/src/plain", b"root").unwrap();
        fixture_dir(&root, "/dst").unwrap();
        let other = MemoryVfs::new().fuse();
        fixture_file(&other, "/nested/data", b"mounted").unwrap();
        use crate::vfs::mount::{FuseMount, MountFuse};
        let fs = MountFuse::new(vec![
            FuseMount { path: "/".into(), core: std::sync::Arc::new(root), read_only: false },
            FuseMount { path: "/src/volume".into(), core: std::sync::Arc::new(other), read_only: false },
        ]).unwrap();
        for (flag, created) in [("-Rx", true), ("--one-file-system", false)] {
            let r = try_run_fs_command(
                "cp",
                &args(&[flag, "-av", "/src", "/src/volume", "/dst"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(r.exit_code, 0, "{}", r.stderr);
            assert_eq!(contents(&fs, "/dst/src/plain").unwrap(), b"root");
            assert_eq!(contents(&fs, "/dst/volume/nested/data").unwrap(), b"mounted");
            assert!(directory_entries(&fs, &ExecutionBudget::default(), "/dst/src/volume").unwrap().is_empty());
            assert_eq!(r.stdout.contains("'/src/volume' -> '/dst/src/volume'"), created);
        }
    }

    #[test]
    fn recursive_hardlink_copy_links_the_selected_entry() {
        for (flags, physical) in [("-RPlT", true), ("-RLlT", false)] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/src/a", b"DATA").unwrap();
            fixture_symlink(&fs, "a", "/src/l").unwrap();
            let r = try_run_fs_command(
                "cp",
                &args(&[flags, "/src", "/dst"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(r.exit_code, 0, "{}", r.stderr);
            assert_eq!(
                metadata(&fs, "/dst/a", false).unwrap().identity,
                metadata(&fs, "/src/a", false).unwrap().identity
            );
            assert_eq!(
                metadata(&fs, "/dst/l", false).unwrap().identity,
                metadata(&fs, if physical { "/src/l" } else { "/src/a" }, false)
                    .unwrap()
                    .identity
            );
        }
    }

    #[test]
    fn logical_ln_resolves_source_before_removing_or_backing_up_any_name() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/file", b"KEEP").unwrap();
        fixture_symlink(&fs, "file", "/alias").unwrap();
        fixture_symlink(&fs, "absent", "/dang").unwrap();
        let run = |argv: &[&str]| {
            try_run_fs_command("ln", &args(argv), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        for opt in ["-Lf", "-Lb"] {
            assert_eq!(
                run(&[opt, "/alias", "/file"]).stderr,
                "ln: EEXIST: file already exists '/file'\n"
            );
            assert_eq!(
                run(&[opt, "/dang", "/file"]).stderr,
                "ln: ENOENT: no such file or directory, realpath '/dang'\n"
            );
            assert_eq!(contents(&fs, "/file").unwrap(), b"KEEP");
            assert!(metadata(&fs, "/file~", false).is_err());
        }
        assert_eq!(run(&["-Lb", "/alias", "/alias"]).exit_code, 0);
        assert_eq!(link_text(&fs, "/alias~").unwrap(), "file");
        assert_eq!(
            metadata(&fs, "/alias", false).unwrap().identity,
            metadata(&fs, "/file", false).unwrap().identity
        );
        assert_eq!(run(&["-Pf", "/file", "/alias"]).exit_code, 0);
        assert_eq!(contents(&fs, "/alias").unwrap(), b"KEEP");
    }

    #[test]
    fn symbolic_copy_creates_directory_tree_and_links_to_source_operands() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/sub/a", b"NEW").unwrap();
        fixture_symlink(&fs, "sub/a", "/src/ref").unwrap();
        fixture_file(&fs, "/dst/sub/a", b"KEEP").unwrap();
        let run = |argv: &[&str]| {
            try_run_fs_command("cp", &args(argv), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        assert_eq!(
            run(&["-sT", "/src", "/new"]).stderr,
            "cp: EISDIR: omitting directory (use -R) '/src'\n"
        );
        assert!(metadata(&fs, "/new", false).is_err());
        assert_eq!(
            run(&["-RsbT", "src", "dst"]).stderr,
            "cp: can make relative symbolic links only in current directory\n"
        );
        assert!(metadata(&fs, "/dst/sub/a~", false).is_err());
        let r = run(&["-RsbT", "/src", "/dst"]);
        assert_eq!(r.exit_code, 0, "{}", r.stderr);
        assert_eq!(contents(&fs, "/dst/sub/a~").unwrap(), b"KEEP");
        assert_eq!(link_text(&fs, "/dst/sub/a").unwrap(), "/src/sub/a");
        assert_eq!(link_text(&fs, "/dst/ref").unwrap(), "/src/ref");
    }

    #[test]
    fn link_copy_must_not_unlink_a_followed_source_symlink() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/file", b"DATA").unwrap();
        fixture_symlink(&fs, "file", "/alias").unwrap();
        for opt in ["-sb", "-lb"] {
            let r = try_run_fs_command(
                "cp",
                &args(&[opt, "/alias", "/alias"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(
                r.stderr,
                "cp: ENOTSUP: link copy unlink lacks authoritative distinctness '/alias'\n"
            );
            assert_eq!(link_text(&fs, "/alias").unwrap(), "file");
            assert!(metadata(&fs, "/alias~", false).is_err());
        }
    }

    #[test]
    fn copy_consumes_answers_in_javascript_filename_order() {
        let fs = MemoryVfs::new().fuse();
        for name in ["𐀀", "\u{e000}"] {
            fixture_file(&fs, &format!("/src/{name}"), b"NEW").unwrap();
            fixture_file(&fs, &format!("/dst/{name}"), b"OLD").unwrap();
        }
        let r = try_run_fs_command(
            "cp",
            &args(&["-RTi", "/src", "/dst"]),
            "n\ny\n",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(r.exit_code, 1);
        assert_eq!(contents(&fs, "/dst/𐀀").unwrap(), b"OLD");
        assert_eq!(contents(&fs, "/dst/\u{e000}").unwrap(), b"NEW");
    }

    #[test]
    fn interactive_move_and_removal_label_the_actual_operand_on_one_line() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/source", b"new").unwrap();
        let name = "é\n\x1b";
        fixture_file(&fs, &format!("/{name}"), b"old").unwrap();
        let run = |cmd, a: &[&str]| {
            try_run_fs_command(cmd, &args(a), "y\n", "/", &BTreeMap::new(), &fs).unwrap()
        };
        let moved = run("mv", &["-iv", "source", name]);
        assert_eq!(
            (
                moved.exit_code,
                moved.stdout.as_str(),
                moved.stderr.as_str()
            ),
            (
                0,
                "renamed 'source' -> ''$'\\303\\251\\n\\033'\n",
                r"mv: overwrite ''$'\303\251\n\033'? "
            )
        );
        let removed = run("rm", &["-iv", name]);
        assert_eq!(
            (
                removed.exit_code,
                removed.stdout.as_str(),
                removed.stderr.as_str()
            ),
            (
                0,
                "removed '\\303\\251\\n\\033'\n",
                r"rm: remove regular file '\303\251\n\033'? "
            )
        );
        assert!(metadata(&fs, &format!("/{name}"), false).is_err());
    }

    #[test]
    fn copy_messages_escape_newlines_and_non_ascii_names() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src", b"new").unwrap();
        fixture_file(&fs, "/é\na", b"old").unwrap();
        let r = try_run_fs_command(
            "cp",
            &args(&["-iv", "src", "é\na"]),
            "y",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(r.exit_code, 0);
        assert_eq!(r.stderr, r"cp: overwrite ''$'\303\251\n''a'? ");
        assert_eq!(r.stdout, "'src' -> ''$'\\303\\251\\n''a'\n");
    }

    #[test]
    fn recursive_interactive_copy_prompts_before_backups_and_reports_only_completed_entries() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/a", b"A").unwrap();
        fixture_file(&fs, "/src/sub/b", b"B").unwrap();
        fixture_file(&fs, "/dst/a", b"KEEP").unwrap();
        fixture_file(&fs, "/dst/sub/b", b"OLD").unwrap();
        let r = try_run_fs_command(
            "cp",
            &args(&["-RTibv", "src", "dst"]),
            "n\ny\n",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(r.exit_code, 1);
        assert_eq!(
            r.stderr,
            "cp: overwrite 'dst/a'? cp: overwrite 'dst/sub/b'? "
        );
        assert_eq!(
            r.stdout,
            "'src/sub/b' -> 'dst/sub/b' (backup: 'dst/sub/b~')\n"
        );
        assert_eq!(contents(&fs, "/dst/a").unwrap(), b"KEEP");
        assert!(metadata(&fs, "/dst/a~", false).is_err());
        assert_eq!(contents(&fs, "/dst/sub/b~").unwrap(), b"OLD");
        assert_eq!(contents(&fs, "/dst/sub/b").unwrap(), b"B");
    }

    #[test]
    fn copy_checks_source_identity_and_dangling_links_before_skipping() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/file", b"KEEP").unwrap();
        fixture_symlink(&fs, "file", "/alias").unwrap();
        fixture_symlink(&fs, "absent", "/dang").unwrap();
        for opt in ["-n", "-u"] {
            for (src, dst, error) in [
                ("/alias", "/file", "'/alias' and '/file' are the same file"),
                (
                    "/file",
                    "/dang",
                    "ENOENT: no such file or directory, realpath '/dang'",
                ),
            ] {
                let r = try_run_fs_command(
                    "cp",
                    &args(&[opt, src, dst]),
                    "",
                    "/",
                    &BTreeMap::new(),
                    &fs,
                )
                .unwrap();
                assert_eq!(r.stderr, format!("cp: {error}\n"));
                assert_eq!(r.exit_code, 1);
            }
        }
    }

    #[test]
    fn update_only_skips_newer_children_before_preserving_symlink_timestamps() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/a", b"NEW").unwrap();
        fixture_symlink(&fs, "a", "/src/z").unwrap();
        fixture_file(&fs, "/dst/a", b"KEEP").unwrap();
        fixture_file(&fs, "/dst/z", b"KEEP").unwrap();
        for path in ["/dst/a", "/dst/z"] {
            let mut file = resolve_fuse_path(&fs, path.as_bytes(), &Default::default()).unwrap();
            run_fuse_future(fs.setattr(file.entry.ino, &FuseAttributes {
                mtime_ns: Some((u64::MAX as f64 as i128) * 1_000_000), ..Default::default()
            }, None, &Default::default())).unwrap();
            file.forget().unwrap();
        }
        let r = try_run_fs_command(
            "cp",
            &args(&["-RpuT", "/src", "/dst"]),
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(r.exit_code, 0, "{}", r.stderr);
        assert_eq!(contents(&fs, "/dst/a").unwrap(), b"KEEP");
        assert_eq!(contents(&fs, "/dst/z").unwrap(), b"KEEP");
    }

    #[test]
    fn attributes_only_copies_symlinks_without_mutating_their_referents() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/file", b"KEEP").unwrap();
        fixture_symlink(&fs, "file", "/src").unwrap();
        let copy = |argv: &[&str]| {
            try_run_fs_command("cp", &args(argv), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        assert_eq!(
            copy(&["--attributes-only", "-P", "/src", "/file"]).stderr,
            "cp: EEXIST: file already exists, symlink '/file'\n"
        );
        assert_eq!(
            copy(&["--attributes-only", "-Ppb", "/src", "/file"]).stderr,
            "cp: ENOTSUP: operation not supported, utimes '/file'\n"
        );
        assert!(metadata(&fs, "/file~", false).is_err());
        assert_eq!(contents(&fs, "/file").unwrap(), b"KEEP");
        let result = copy(&["--attributes-only", "-ab", "/src", "/dst"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(link_text(&fs, "/dst").unwrap(), "file");
    }

    #[test]
    fn cp_follows_destination_links_and_only_preserves_requested_metadata() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src", b"new").unwrap();
        fixture_mode(&fs, "/src", 0o600).unwrap();
        fixture_file(&fs, "/dst", b"old").unwrap();
        fixture_symlink(&fs, "dst", "/link").unwrap();
        fixture_symlink(&fs, "missing", "/dang").unwrap();
        let copy = |flags: &[&str]| {
            try_run_fs_command("cp", &args(flags), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        assert_eq!(copy(&["/src", "/link"]).exit_code, 0);
        assert_eq!(link_text(&fs, "/link").unwrap(), "dst");
        assert_eq!(contents(&fs, "/dst").unwrap(), b"new");
        assert_eq!(metadata(&fs, "/dst", true).unwrap().mode & 0o777, 0o644);
        assert_eq!(copy(&["-p", "/src", "/link"]).exit_code, 0);
        assert_eq!(metadata(&fs, "/dst", true).unwrap().mode & 0o777, 0o600);
        assert_eq!(copy(&["/src", "/dang"]).exit_code, 1);
        assert_eq!(link_text(&fs, "/dang").unwrap(), "missing");
        assert!(metadata(&fs, "/missing", false).is_err());
        assert_eq!(
            copy(&["--remove-destination", "/src", "/dang"]).exit_code,
            0
        );
        assert_eq!(contents(&fs, "/dang").unwrap(), b"new");
    }

    #[test]
    fn cp_applies_umask_only_when_creating_without_preserve_mode() {
        for mask in [None, Some("027")] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/src", b"new").unwrap();
            fixture_mode(&fs, "/src", 0o666).unwrap();
            let env = mask.map_or_else(BTreeMap::new, |mask| {
                BTreeMap::from([("\0umask".into(), mask.into())])
            });
            let created_mode = if mask.is_some() { 0o640 } else { 0o644 };
            for (flags, existing, expected) in [
                (vec![], false, created_mode),
                (vec![], true, 0o604),
                (vec!["-p"], false, 0o666),
                (vec!["-p"], true, 0o666),
                (vec!["--remove-destination"], true, created_mode),
                (vec!["-b"], true, created_mode),
            ] {
                let target = format!("/dst-{}-{existing}", flags.join(""));
                if existing {
                    fixture_file(&fs, &target, b"old").unwrap();
                    fixture_mode(&fs, &target, 0o604).unwrap();
                }
                let mut argv = flags.clone();
                argv.extend(["/src", &target]);
                let result = try_run_fs_command("cp", &args(&argv), "", "/", &env, &fs).unwrap();
                assert_eq!(result.exit_code, 0, "{argv:?}: {}", result.stderr);
                assert_eq!(metadata(&fs, &target, true).unwrap().mode & 0o777, expected, "{argv:?}");
                assert_eq!(contents(&fs, &target).unwrap(), b"new");
            }
            fixture_file(&fs, "/tree/child", b"nested").unwrap();
            fixture_mode(&fs, "/tree", 0o777).unwrap();
            fixture_mode(&fs, "/tree/child", 0o666).unwrap();
            let result = try_run_fs_command("cp", &args(&["-R", "/tree", "/copy"]), "", "/", &env, &fs).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(metadata(&fs, "/copy", true).unwrap().mode & 0o777, if mask.is_some() { 0o750 } else { 0o755 });
            assert_eq!(metadata(&fs, "/copy/child", true).unwrap().mode & 0o777, created_mode);
            fixture_mode(&fs, "/src", 0o6755).unwrap();
            for (flags, target, expected) in [
                (vec![], "/special", if mask.is_some() { 0o750 } else { 0o755 }),
                (vec!["-p"], "/preserved-special", 0o6755),
            ] {
                let mut argv = flags;
                argv.extend(["/src", target]);
                let result = try_run_fs_command("cp", &args(&argv), "", "/", &env, &fs).unwrap();
                assert_eq!(result.exit_code, 0, "{argv:?}: {}", result.stderr);
                assert_eq!(metadata(&fs, target, true).unwrap().mode & 0o7777, expected);
            }
        }
    }

    #[test]
    fn recursive_cp_respects_existing_directory_permissions() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src/file", b"new").unwrap();
        fixture_dir(&fs, "/dst").unwrap();
        fixture_mode(&fs, "/dst", 0o500).unwrap();
        for flag in ["-RT", "-aT"] {
            let r = try_run_fs_command(
                "cp",
                &args(&[flag, "/src", "/dst"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(r.exit_code, 1);
            assert!(metadata(&fs, "/dst/file", false).is_err());
            assert_eq!(metadata(&fs, "/dst", true).unwrap().mode & 0o777, 0o500);
        }
        fixture_mode(&fs, "/dst", 0o750).unwrap();
        fixture_mode(&fs, "/src", 0o500).unwrap();
        for (flag, mode) in [("-RT", 0o750), ("-aT", 0o500)] {
            let r = try_run_fs_command(
                "cp",
                &args(&[flag, "/src", "/dst"]),
                "",
                "/",
                &BTreeMap::new(),
                &fs,
            )
            .unwrap();
            assert_eq!(r.exit_code, 0, "{}", r.stderr);
            assert_eq!(metadata(&fs, "/dst", true).unwrap().mode & 0o777, mode);
        }
    }

    #[test]
    fn copying_a_link_cannot_replace_a_nonempty_directory() {
        for argv in [["-P", "/src/item", "/dst"], ["-RT", "/src", "/dst"]] {
            let fs = MemoryVfs::new().fuse();
            fixture_file(&fs, "/dst/item/child", b"KEEP").unwrap();
            fixture_dir(&fs, "/src").unwrap();
            fixture_symlink(&fs, "target", "/src/item").unwrap();
            let result =
                try_run_fs_command("cp", &args(&argv), "", "/", &BTreeMap::new(), &fs).unwrap();
            assert_eq!(contents(&fs, "/dst/item/child").unwrap(), b"KEEP");
            assert_eq!(result.exit_code, 1);
            assert_eq!(
                result.stderr,
                "cp: EISDIR: illegal operation on a directory '/dst/item'\n"
            );
        }
    }

    #[test]
    fn unit_fs_commands_mkdir_cp_mv_ln_readlink_realpath_file_stat() {
        let vfs = MemoryVfs::new().fuse();
        let env = BTreeMap::new();

        let mkdir_out =
            try_run_fs_command("mkdir", &args(&["-p", "/work/sub"]), "", "/", &env, &vfs).unwrap();
        assert_eq!(mkdir_out.exit_code, 0);
        fixture_file(&vfs, "/work/sub/data.txt", b"hello world\n").unwrap();

        let cp_out = try_run_fs_command(
            "cp",
            &args(&["/work/sub/data.txt", "/work/copy.txt"]),
            "",
            "/",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(cp_out.exit_code, 0);
        assert_eq!(contents(&vfs, "/work/copy.txt").unwrap(), b"hello world\n");

        let ln_out = try_run_fs_command(
            "ln",
            &args(&["-s", "sub/data.txt", "/work/link.txt"]),
            "",
            "/",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(ln_out.exit_code, 0);

        let rl_out =
            try_run_fs_command("readlink", &args(&["/work/link.txt"]), "", "/", &env, &vfs)
                .unwrap();
        assert_eq!(rl_out.stdout, "sub/data.txt\n");

        let rp_out =
            try_run_fs_command("realpath", &args(&["/work/link.txt"]), "", "/", &env, &vfs)
                .unwrap();
        assert_eq!(rp_out.stdout, "/work/sub/data.txt\n");

        let file_out = try_run_fs_command(
            "file",
            &args(&["-b", "/work/copy.txt"]),
            "",
            "/",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(file_out.exit_code, 0);
        assert!(file_out.stdout.contains("ASCII text"));
    }

    #[test]
    fn chmod_validates_all_options_before_mutating_operands() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/private", b"data").unwrap();
        fixture_mode(&fs, "/private", 0o600).unwrap();
        for (argv, reason) in [
            (vec!["-fZ", "777", "/private"], "invalid option -- 'Z'"),
            (
                vec!["777", "/private", "--bad"],
                "unrecognized option '--bad'",
            ),
            (
                vec!["--recursive=no", "777", "/private"],
                "option '--recursive' does not take an argument",
            ),
            (
                vec!["--reference"],
                "option '--reference' requires an argument",
            ),
            (
                vec!["--reference=/private", "-x", "/private"],
                "cannot combine mode and --reference options",
            ),
            (vec!["--reference=/private"], "missing operand"),
            (
                vec!["-f", "--reference=/absent", "/private"],
                "ENOENT: no such file or directory, stat '/absent'",
            ),
        ] {
            let r = cmd_chmod(
                &args(&argv),
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            );
            assert_eq!(
                (r.exit_code, r.stderr),
                (1, format!("chmod: {reason}\n")),
                "{argv:?}"
            );
            assert_eq!(metadata(&fs, "/private", true).unwrap().mode & 0o777, 0o600);
        }
    }

    #[test]
    fn unit_chmod_touch_rm_du_and_tree() {
        let vfs = MemoryVfs::new().fuse();
        fixture_dir(&vfs, "/work/dir").unwrap();
        let env = BTreeMap::new();

        assert_eq!(
            try_run_fs_command(
                "touch",
                &args(&["/work/dir/f.txt"]),
                "",
                "/work",
                &env,
                &vfs
            )
            .unwrap()
            .exit_code,
            0
        );
        assert!(metadata(&vfs, "/work/dir/f.txt", false).is_ok());

        assert_eq!(
            try_run_fs_command(
                "chmod",
                &args(&["755", "/work/dir/f.txt"]),
                "",
                "/work",
                &env,
                &vfs
            )
            .unwrap()
            .exit_code,
            0
        );
        assert_eq!(
            metadata(&vfs, "/work/dir/f.txt", true).unwrap().mode & 0o777,
            0o755
        );

        let tree_out =
            try_run_fs_command("tree", &args(&["/work"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(tree_out.exit_code, 0);
        assert!(tree_out.stdout.contains("f.txt"));

        assert_eq!(
            try_run_fs_command("rm", &args(&["-rf", "/work/dir"]), "", "/work", &env, &vfs)
                .unwrap()
                .exit_code,
            0
        );
        assert!(!metadata(&vfs, "/work/dir", false).is_ok());
    }

    #[test]
    fn stat_reports_fuse_device_numbers_for_memory_and_overlay() {
        for overlay in [false, true] {
            let memory = MemoryVfs::new().fuse();
            fixture_dir(&memory, "/dir").unwrap();
            fixture_file(&memory, "/dir/file", b"data").unwrap();
            let fs: std::sync::Arc<dyn FuseFileSystem> = if overlay {
                std::sync::Arc::new(
                    crate::vfs::overlay::OverlayFuse::new(
                        std::sync::Arc::new(memory),
                        std::sync::Arc::new(MemoryVfs::new().fuse()),
                    )
                    .unwrap(),
                )
            } else {
                std::sync::Arc::new(memory)
            };
            for path in ["/dir", "/dir/file"] {
                let dev = match metadata(fs.as_ref(), path, true).unwrap().identity.unwrap() {
                    EntryIdentity::Memory(dev, _)
                    | EntryIdentity::Unix(dev, _)
                    | EntryIdentity::Host { dev, .. }
                    | EntryIdentity::OverlayDirectory { dev, .. } => dev,
                };
                if !overlay {
                    assert_ne!(dev, 0);
                }
                let result = cmd_stat(
                    &args(&["-c", "%d:%D", path]),
                    "/",
                    &BTreeMap::new(),
                    fs.as_ref(),
                    &ExecutionBudget::default(),
                );
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(result.stdout, format!("{dev}:{dev:x}\n"));
            }
        }
    }

    #[test]
    fn stat_walks_the_operand_before_applying_dot_dot_or_a_trailing_slash() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/w/d/inner").unwrap();
        fixture_file(&fs, "/w/d/f", b"f").unwrap();
        fixture_symlink(&fs, "d/inner", "/w/link").unwrap();
        let run = |opt: &str, name: &str| {
            cmd_stat(
                &args(&[opt, "%F", name]),
                "/w",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            )
        };
        assert_eq!(run("-c", "link/../f").stdout, "regular file\n");
        assert_eq!(run("-c", "link/").stdout, "directory\n");
        assert_eq!(
            run("-c", "missing/../d").stderr,
            "stat: ENOENT: no such file or directory, lstat '/w/missing/../d'\n"
        );
        assert_eq!(
            run("-Lc", "d/f/.").stderr,
            "stat: ENOTDIR: not a directory, stat '/w/d/f/.'\n"
        );
        assert_eq!(
            run("-c", "").stderr,
            "stat: ENOENT: no such file or directory ''\n"
        );
    }

    #[test]
    fn stat_printf_preserves_raw_bytes_and_pads_truncated_names_by_byte_length() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/é", b"a").unwrap();
        let got = cmd_stat(
            &args(&["--printf", r"\377\x80\000%3.1n|%-3.1n", "é"]),
            "/",
            &BTreeMap::new(),
            &fs,
            &ExecutionBudget::default(),
        );
        assert_eq!(got.exit_code, 0);
        assert_eq!(
            crate::vfs::stream_string_to_bytes(&got.stdout),
            b"\xff\x80\0  \xc3|\xc3  "
        );
    }

    #[test]
    fn terse_stat_marks_unknown_fields_and_defers_to_explicit_formats() {
        let memory = MemoryVfs::new();
        memory.set_devices(crate::vfs::memory::Devices::Null);
        let fs = memory.fuse();
        let run = |opts: &[&str]| {
            cmd_stat(
                &args(opts),
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            )
        };
        let Some(EntryIdentity::Memory(dev, _)) = metadata(&fs, "/dev/null", true).unwrap().identity else {
            panic!("memory devices retain their filesystem identity");
        };
        assert_ne!(dev, 0);
        assert_eq!(
            run(&["--terse", "/dev/null"]).stdout,
            format!("/dev/null 0 0 21b6 0 0 {dev:x} 1 1 ? ? 0 0 0 0 ?\n")
        );
        assert_eq!(
            run(&["-tfc", "%T", "/dev/null"]).stderr,
            "stat: ENOTSUP: filesystem does not expose its type, stat\n"
        );
        assert_eq!(
            run(&["-ft", "/"]).stderr,
            "stat: ENOTSUP: filesystem terse stat is unsupported\n"
        );
        assert_eq!(run(&["-tc", "%s", "/dev/null"]).stdout, "0\n");
    }

    #[test]
    fn stat_validates_options_before_inspecting_files() {
        let fs = MemoryVfs::new().fuse();
        for (options, reason) in [
            (
                vec!["/missing", "--format"],
                "missing format for '--format'",
            ),
            (vec!["/missing", "-Lc"], "missing format for '-c'"),
            (vec!["/missing", "-qL"], "unrecognized option '-qL'"),
            (
                vec!["--cached=no", "/missing"],
                "unrecognized option '--cached=no'",
            ),
        ] {
            let got = cmd_stat(
                &args(&options),
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            );
            assert_eq!(
                (got.exit_code, got.stdout, got.stderr),
                (1, String::new(), format!("stat: {reason}\n"))
            );
        }
        let got = cmd_stat(
            &args(&["--cached=never", "-c%n", "/"]),
            "/",
            &BTreeMap::new(),
            &fs,
            &ExecutionBudget::default(),
        );
        assert_eq!(got.stdout, "/\n");
    }

    #[test]
    fn stat_preserves_a_final_literal_percent() {
        let fs = MemoryVfs::new().fuse();
        // Recorded GNU stat output and status; no reference command runs in tests.
        for (format, expected) in [
            ("%", "%"),
            ("prefix%", "prefix%"),
            ("%%", "%"),
            ("%%%", "%%"),
        ] {
            for option in ["--printf", "--format"] {
                for filesystem in [false, true] {
                    let mut options = vec![option, format, "/"];
                    if filesystem {
                        options.insert(0, "--file-system");
                    }
                    let result = cmd_stat(
                        &args(&options),
                        "/",
                        &BTreeMap::new(),
                        &fs,
                        &ExecutionBudget::default(),
                    );
                    assert_eq!(result.exit_code, 0, "{options:?}: {}", result.stderr);
                    assert_eq!(
                        result.stdout,
                        if option == "--format" {
                            format!("{expected}\n")
                        } else {
                            expected.into()
                        }
                    );
                    assert_eq!(result.stderr, "");
                }
            }
        }
    }

    #[test]
    fn stat_final_percent_obeys_output_limits() {
        let fs = MemoryVfs::new().fuse();
        for (format, paths, status, expected) in [
            ("é%", vec!["/"], 0, "é%"),
            ("éx%", vec!["/"], 1, ""),
            ("é%", vec!["/", "/"], 1, "é%"),
            ("é%%", vec!["/", "/"], 1, "é%"),
        ] {
            let mut options = vec!["--printf", format];
            options.extend(paths);
            let budget = ExecutionBudget::new(
                crate::ShellLimits {
                    max_output_bytes: 3,
                    ..Default::default()
                },
                None,
            );
            let result = cmd_stat(&args(&options), "/", &BTreeMap::new(), &fs, &budget);
            assert_eq!(result.exit_code, status, "{options:?}: {}", result.stderr);
            assert_eq!(result.stdout, expected);
            if status == 0 {
                assert_eq!(result.stderr, "");
            } else {
                assert!(result.stderr.contains("EFBIG"), "{}", result.stderr);
            }
        }
    }

    #[test]
    fn stat_rejects_invalid_or_oversized_directives_before_formatting() {
        let fs = MemoryVfs::new().fuse();
        for (opt, fmt, reason) in [
            ("-c", "%é", "invalid stat format directive"),
            ("-f", "%é", "unsupported BSD stat format: %é"),
            (
                "-c",
                "%9999999999999999999999999s",
                "EFBIG: stat format width limit exceeded",
            ),
            (
                "-c",
                "%.9999999999999999999999999Y",
                "EFBIG: stat format precision limit exceeded",
            ),
            ("-c", "%2%", "invalid stat format directive"),
            ("-c", "%2", "invalid stat format directive"),
            ("-c", "%-", "invalid stat format directive"),
            ("-c", "%.", "invalid stat format directive"),
            ("-c", "%.2", "invalid stat format directive"),
            ("-c", "%0", "invalid stat format directive"),
            ("-f", "%", "invalid stat format directive"),
        ] {
            let got = cmd_stat(
                &args(&[opt, fmt, "/"]),
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            );
            assert_eq!(
                (got.exit_code, got.stdout, got.stderr),
                (1, String::new(), format!("stat: {reason}\n"))
            );
        }
    }

    #[test]
    fn df_checks_path_components_before_selecting_a_mount() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/w/tree/dir").unwrap();
        fixture_file(&fs, "/w/tree/file", b"x").unwrap();
        fixture_symlink(&fs, "tree/dir", "/w/link").unwrap();
        let run = |p: &str| {
            cmd_df(
                &args(&["--output=target", p]),
                "/w",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            )
        };
        for (path, reason) in [
            ("/proc/", "No such file or directory"),
            ("tree/file/.", "Not a directory"),
            ("missing/../tree", "No such file or directory"),
        ] {
            let result = run(path);
            assert_eq!(
                (result.exit_code, result.stderr),
                (1, format!("df: {path}: {reason}\n"))
            );
        }
        assert_eq!(run("/proc").exit_code, 0);
        assert_eq!(run("link/../file").exit_code, 0);
    }

    #[test]
    fn unit_mktemp_df_rmdir_mv_and_stat_format() {
        let vfs = MemoryVfs::new().fuse();
        fixture_dir(&vfs, "/tmp").unwrap();
        fixture_dir(&vfs, "/work/empty").unwrap();
        let env = BTreeMap::new();

        let mkt = try_run_fs_command(
            "mktemp",
            &args(&["-d", "/tmp/test.XXXXXX"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(mkt.exit_code, 0);
        let created_dir = mkt.stdout.trim();
        assert!(metadata(&vfs, created_dir, false).is_ok());

        let df = try_run_fs_command("df", &args(&["-h"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(df.exit_code, 0);
        assert!(df.stdout.contains("Filesystem"));

        let rmdir =
            try_run_fs_command("rmdir", &args(&["/work/empty"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(rmdir.exit_code, 0);
        assert!(!metadata(&vfs, "/work/empty", false).is_ok());

        fixture_file(&vfs, "/work/mod.wasm", b"\x00asm\x01\x00\x00\x00").unwrap();
        let f_wasm = try_run_fs_command(
            "file",
            &args(&["-b", "/work/mod.wasm"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(f_wasm.exit_code, 0);
        assert_eq!(f_wasm.stdout, "WebAssembly binary module\n");
    }

    #[test]
    fn unit_install_symbolic_chmod_chained_symlinks_and_realpath_relative() {
        let vfs = MemoryVfs::new().fuse();
        fixture_dir(&vfs, "/work/a/b").unwrap();
        fixture_dir(&vfs, "/work/c/d").unwrap();
        fixture_file(&vfs, "/work/a/b/file.txt", b"hello\n").unwrap();
        let env = BTreeMap::new();

        let ln1 = try_run_fs_command(
            "ln",
            &args(&["-s", "../../a/b/file.txt", "/work/c/d/rel.txt"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(ln1.exit_code, 0);

        let rl = try_run_fs_command(
            "readlink",
            &args(&["-f", "/work/c/d/rel.txt"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(rl.exit_code, 0);
        assert_eq!(rl.stdout, "/work/a/b/file.txt\n");

        let rp = try_run_fs_command(
            "realpath",
            &args(&["--relative-to=/work/c/d", "/work/a/b/file.txt"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(rp.exit_code, 0);
        assert_eq!(rp.stdout, "../../a/b/file.txt\n");

        fixture_dir(&vfs, "/work/opt/bin").unwrap();
        let cp = try_run_fs_command(
            "cp",
            &args(&["/work/a/b/file.txt", "/work/opt/bin/run"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(cp.exit_code, 0);

        let ch = try_run_fs_command(
            "chmod",
            &args(&["u+rwx,g+r-wx,o-rwx", "/work/opt/bin/run"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(ch.exit_code, 0);
        let st = try_run_fs_command(
            "stat",
            &args(&["-c", "%a:%A", "/work/opt/bin/run"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(st.stdout, "740:-rwxr-----\n");
    }

    #[test]
    fn file_filename_padding_matches_recorded_reference() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/a", b"hello\n").unwrap();
        fixture_file(&fs, "/longname", b"{\"x\":1}\n").unwrap();
        fixture_file(&fs, "/names", b"a\nlongname\n").unwrap();
        fixture_file(&fs, "/shortnames", b"a\n").unwrap();
        // Recorded file/libmagic 5.45 output; no host executable is used by tests.
        for (options, expected) in [
            (
                vec!["a", "longname"],
                "a:        ASCII text\nlongname: JSON text data\n",
            ),
            (
                vec!["-N", "a", "longname"],
                "a: ASCII text\nlongname: JSON text data\n",
            ),
            (
                vec!["--no-pad", "a", "longname"],
                "a: ASCII text\nlongname: JSON text data\n",
            ),
            (
                vec!["-i", "a", "longname"],
                "a:        text/plain; charset=us-ascii\nlongname: application/json; charset=us-ascii\n",
            ),
            (
                vec!["-iN", "a", "longname"],
                "a: text/plain; charset=us-ascii\nlongname: application/json; charset=us-ascii\n",
            ),
            (
                vec!["-F", "=>", "a", "longname"],
                "a=>        ASCII text\nlongname=> JSON text data\n",
            ),
            (vec!["-b", "a", "longname"], "ASCII text\nJSON text data\n"),
            (vec!["-bN", "a", "longname"], "ASCII text\nJSON text data\n"),
            (
                vec!["-0", "a", "longname"],
                "a\0:        ASCII text\nlongname\0: JSON text data\n",
            ),
            (
                vec!["-0N", "a", "longname"],
                "a\0: ASCII text\nlongname\0: JSON text data\n",
            ),
            (
                vec!["-00", "a", "longname"],
                "a\0ASCII text\0longname\0JSON text data\0",
            ),
            (
                vec!["-b00", "a", "longname"],
                "ASCII text\0JSON text data\0",
            ),
            (
                vec!["-f", "names"],
                "a:        ASCII text\nlongname: JSON text data\n",
            ),
            (
                vec!["-f", "shortnames", "longname"],
                "a: ASCII text\nlongname: JSON text data\n",
            ),
            (
                vec!["-f", "names", "a"],
                "a:        ASCII text\nlongname: JSON text data\na: ASCII text\n",
            ),
            (
                vec!["-f", "names", "-N", "a", "longname"],
                "a:        ASCII text\nlongname: JSON text data\na: ASCII text\nlongname: JSON text data\n",
            ),
            (
                vec!["-f", "shortnames", "-f", "names"],
                "a: ASCII text\na:        ASCII text\nlongname: JSON text data\n",
            ),
        ] {
            let result =
                try_run_fs_command("file", &args(&options), "", "/", &BTreeMap::new(), &fs)
                    .unwrap();
            assert_eq!(result.exit_code, 0, "{options:?}: {}", result.stderr);
            assert_eq!(result.stderr, "", "{options:?}");
            assert_eq!(result.stdout, expected, "{options:?}");
        }
    }

    #[test]
    fn file_padding_is_bounded_before_rendering() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/a", b"hello\n").unwrap();
        fixture_file(&fs, "/longname", b"{\"x\":1}\n").unwrap();
        let expected = "a:        ASCII text\nlongname: JSON text data\n";
        for (output_limit, memory_limit, succeeds) in [
            (expected.len(), 1024, true),
            (expected.len() - 1, 1024, false),
            (1024, 10, false),
        ] {
            let budget = ExecutionBudget::new(
                crate::ShellLimits {
                    max_output_bytes: output_limit,
                    max_memory_bytes: memory_limit,
                    ..Default::default()
                },
                None,
            );
            let result = cmd_file(
                &args(&["a", "longname"]),
                CommandInput {
                    text: &mut String::new(),
                    file: None,
                },
                "/",
                &BTreeMap::new(),
                &fs,
                &budget,
                &mut |fd, text, out| {
                    let admission = if fd == 1 {
                        budget.record_stdout(text.len())
                    } else {
                        budget.record_stderr(text.len())
                    };
                    if let Err(error) = admission {
                        out.exit_code = 1;
                        out.stderr = error;
                        return false;
                    }
                    super::super::capture_write(fd, text, out)
                },
            );
            assert_eq!(result.exit_code, i32::from(!succeeds), "{}", result.stderr);
            if succeeds {
                assert_eq!(result.stdout, expected);
            } else {
                assert!(
                    result.stderr.contains("limit exceeded"),
                    "{}",
                    result.stderr
                );
                assert!(result.stdout.len() <= output_limit.min(memory_limit));
            }
        }
    }

    #[test]
    fn file_padding_preserves_cancellation() {
        let fs = MemoryVfs::new().fuse();
        let budget = ExecutionBudget::default();
        budget.cancel_token.cancel();
        let result = cmd_file(
            &args(&["a", "longname"]),
            CommandInput {
                text: &mut String::new(),
                file: None,
            },
            "/",
            &BTreeMap::new(),
            &fs,
            &budget,
            &mut super::super::capture_write,
        );
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "");
        assert!(result.stderr.contains("cancelled"), "{}", result.stderr);
    }

    #[test]
    fn unit_file_binary_signatures_and_char_device_classification() {
        let vfs = MemoryVfs::new().fuse();
        fixture_dir(&vfs, "/work").unwrap();
        let env = BTreeMap::new();

        // BMP (header size 40 at offset 14)
        let mut bmp = vec![0u8; 26];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[14..18].copy_from_slice(&40u32.to_le_bytes());
        fixture_file(&vfs, "/work/pic.bmp", &bmp).unwrap();

        // ICO (00 00 01 00, count 1 at offset 4)
        let mut ico = vec![0u8; 22];
        ico[0..6].copy_from_slice(&[0, 0, 1, 0, 1, 0]);
        fixture_file(&vfs, "/work/app.ico", &ico).unwrap();

        // RAR v5 (Rar!\x1a\x07\x01\x00 + 8 bytes)
        let mut rar = vec![0u8; 16];
        rar[0..8].copy_from_slice(b"Rar!\x1a\x07\x01\x00");
        fixture_file(&vfs, "/work/arch.rar", &rar).unwrap();

        // ELF 64-bit shared object (class=2, data=1, version=1, type=3 at offset 16)
        let mut elf = vec![0u8; 64];
        elf[0..7].copy_from_slice(b"\x7fELF\x02\x01\x01");
        elf[16..18].copy_from_slice(&3u16.to_le_bytes());
        fixture_file(&vfs, "/work/lib.so", &elf).unwrap();

        // PE executable (MZ, PE offset 64 at 60..64, PE\0\0 at 64..68, total >= 88 bytes)
        let mut pe = vec![0u8; 88];
        pe[0..2].copy_from_slice(b"MZ");
        pe[60..64].copy_from_slice(&64u32.to_le_bytes());
        pe[64..68].copy_from_slice(b"PE\x00\x00");
        fixture_file(&vfs, "/work/app.exe", &pe).unwrap();

        // OLE Compound Document (512 bytes, magic at 0..8, FE FF at 28..30)
        let mut ole = vec![0u8; 512];
        ole[0..8].copy_from_slice(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
        ole[28..30].copy_from_slice(&[0xfe, 0xff]);
        fixture_file(&vfs, "/work/legacy.doc", &ole).unwrap();

        let desc = try_run_fs_command(
            "file",
            &args(&[
                "-b",
                "/work/pic.bmp",
                "/work/app.ico",
                "/work/arch.rar",
                "/work/lib.so",
                "/work/app.exe",
                "/work/legacy.doc",
                "/dev/null",
            ]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(desc.exit_code, 0);
        assert_eq!(
            desc.stdout,
            concat!(
                "PC bitmap image data\n",
                "MS Windows icon resource\n",
                "RAR archive data\n",
                "ELF 64-bit shared object\n",
                "PE executable\n",
                "OLE Compound Document\n",
                "character special\n",
            )
        );

        let mime = try_run_fs_command(
            "file",
            &args(&[
                "-b",
                "--mime-type",
                "/work/pic.bmp",
                "/work/app.ico",
                "/work/arch.rar",
                "/work/lib.so",
                "/work/app.exe",
                "/work/legacy.doc",
                "/dev/null",
            ]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(mime.exit_code, 0);
        assert_eq!(
            mime.stdout,
            concat!(
                "image/bmp\n",
                "image/vnd.microsoft.icon\n",
                "application/x-rar\n",
                "application/x-sharedlib\n",
                "application/vnd.microsoft.portable-executable\n",
                "application/x-ole-storage\n",
                "inode/chardevice\n",
            )
        );
    }

    #[test]
    fn path_limits_report_resolution_after_charging_the_operation() {
        let (mut shell, _) = crate::Shell::with_memory_fs();
        for (script, label) in [
            ("du -b /a/b", "du: \"/a/b\": "),
            ("du -b -X /a/b /x", "du: "),
            ("stat /a/b", "stat: ENAMETOOLONG: "),
            ("cp /a/b /c", "cp: ENAMETOOLONG: "),
        ] {
            shell.set_limits(crate::ShellLimits {
                max_pathname_components: 1,
                max_filesystem_operations: 0,
                ..Default::default()
            });
            assert!(
                shell
                    .exec(script)
                    .unwrap_err()
                    .contains("maxFileSystemOperations"),
                "{script}"
            );
            shell.set_limits(crate::ShellLimits {
                max_pathname_components: 1,
                ..Default::default()
            });
            assert_eq!(
                shell.exec(script).unwrap().stderr,
                format!("{label}name too long, resolve '/a/b'\n")
            );
        }
    }

    #[test]
    fn du_excludes_children_and_explicit_operands_before_lookup() {
        let (mut shell, memory) = crate::Shell::with_memory_fs();
        let fs = memory.fuse();
        fixture_dir(&fs, "/tree/sub").unwrap();
        fixture_file(&fs, "/tree/a", b"abc").unwrap();
        fixture_file(&fs, "/tree/sub/b", b"12345").unwrap();
        fixture_file(&fs, "/tree/b.skip", b"0123456789").unwrap();
        shell.set_limits(crate::ShellLimits {
            max_filesystem_operations: 2,
            ..Default::default()
        });
        let result = shell
            .exec("du -bc --exclude=sub --exclude=a --exclude='*.skip' tree")
            .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "0\ttree\n0\ttotal\n");
        assert_eq!(result.stderr, "");
        shell.set_limits(crate::ShellLimits {
            max_filesystem_operations: 0,
            ..Default::default()
        });
        let result = shell.exec("du -b --exclude=missing missing").unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
    }

    #[test]
    fn du_apparent_directories_are_zero_and_final_symlinks_use_own_length() {
        let (mut shell, memory) = crate::Shell::with_memory_fs();
        let fs = memory.fuse();
        fixture_dir(&fs, "/tree/sub").unwrap();
        fixture_file(&fs, "/tree/a", b"abc").unwrap();
        fixture_file(&fs, "/tree/sub/b", b"12345").unwrap();
        fixture_symlink(&fs, "tree", "/link").unwrap();
        fixture_symlink(&fs, "absent", "/broken").unwrap();
        let result = shell.exec("du -bc tree link broken").unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(
            result.stdout,
            "5\ttree/sub\n8\ttree\n4\tlink\n6\tbroken\n18\ttotal\n"
        );
        assert_eq!(result.stderr, "");
    }

    #[test]
    fn du_charges_one_operation_per_metadata_lookup_listing_and_exclusion_read() {
        let (mut shell, memory) = crate::Shell::with_memory_fs();
        let fs = memory.fuse();
        fixture_dir(&fs, "/d").unwrap();
        fixture_file(&fs, "/d/f", b"abc").unwrap();
        fixture_file(&fs, "/exclude", b"absent").unwrap();
        fixture_symlink(&fs, "/d", "/link").unwrap();
        for (script, required) in [
            ("du -b /d/f", 1),
            ("du -Lab /link", 4),
            ("du -b -X /exclude /d/f", 2),
        ] {
            shell.set_limits(crate::ShellLimits {
                max_filesystem_operations: required - 1,
                ..Default::default()
            });
            assert!(
                shell
                    .exec(script)
                    .unwrap_err()
                    .contains("maxFileSystemOperations"),
                "{script}"
            );
            shell.set_limits(crate::ShellLimits {
                max_filesystem_operations: required,
                ..Default::default()
            });
            assert_eq!(shell.exec(script).unwrap().exit_code, 0, "{script}");
        }
    }

    #[test]
    fn du_resolves_operands_in_order_and_skips_empty_names() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/t/d").unwrap();
        fixture_file(&fs, "/t/data", b"abc").unwrap();
        fixture_symlink(&fs, "/t/d", "/s").unwrap();
        let result = cmd_du(
            &args(&["-abc", "", "/missing/../t/data", "/t/data/", "/s/../data"]),
            CommandInput { text: &mut String::new(), file: None },
            "/",
            &Default::default(),
            &fs,
            &ExecutionBudget::default(),
        );
        assert_eq!(result.exit_code, 1);
        assert_eq!(result.stdout, "3\t/s/../data\n");
        assert_eq!(
            result.stderr,
            concat!(
                "du: invalid zero-length file name\n",
                "du: \"/missing/../t/data\": no such file or directory, lstat '/missing/../t/data'\n",
                "du: \"/t/data/\": not a directory, lstat '/t/data/'\n"
            )
        );
    }

    #[test]
    fn du_reports_incomplete_subtrees_and_detects_directory_cycles() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/d").unwrap();
        fixture_file(&fs, "/d/f", b"abc").unwrap();
        fixture_symlink(&fs, ".", "/d/loop").unwrap();
        let run = |flags| {
            cmd_du(
                &args(&[flags, "/d"]),
                CommandInput { text: &mut String::new(), file: None },
                "/",
                &Default::default(),
                &fs,
                &ExecutionBudget::default(),
            )
        };
        let allocated = run("-ac");
        assert_eq!(allocated.exit_code, 1);
        assert_eq!(allocated.stdout, "");
        assert_eq!(
            allocated.stderr,
            ["d", "d/f", "d/loop"]
                .map(|p| format!("du: \"/{p}\": allocated bytes unknown; total suppressed\n"))
                .concat()
        );
        let apparent = run("-ablL");
        assert_eq!(apparent.stdout, "3\t/d/f\n");
        assert_eq!(
            apparent.stderr,
            "du: \"/d/loop\": directory cycle detected\n"
        );
    }

    #[cfg(all(target_os = "linux", any(target_arch = "x86_64", target_arch = "aarch64")))]
    #[test]
    fn du_uses_host_allocation_for_regular_files() {
        use std::os::unix::fs::MetadataExt;
        let root = env!("CARGO_MANIFEST_DIR");
        let fs = crate::vfs::real::RealFuse::open(root, &Default::default()).unwrap();
        let allocated = std::fs::metadata(std::path::Path::new(root).join("Cargo.toml"))
            .unwrap()
            .blocks()
            * 512;
        let result = cmd_du(
            &args(&["-B1", "Cargo.toml"]),
            CommandInput { text: &mut String::new(), file: None },
            "/",
            &Default::default(),
            &fs,
            &ExecutionBudget::default(),
        );
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, format!("{allocated}\tCargo.toml\n"));
    }

    #[test]
    fn mkdir_verbose_skips_an_existing_dot_directory() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/dir").unwrap();
        let out = cmd_mkdir(
            &args(&["-pv", "/dir/."]),
            "/",
            &BTreeMap::new(),
            &fs,
            &ExecutionBudget::default(),
        );
        assert!(out.stdout.is_empty());
        assert!(out.stderr.is_empty());
        assert_eq!(metadata(&fs, "/dir", true).unwrap().kind, VfsEntryKind::Directory);
        assert_eq!(out.exit_code, 0);
    }

    #[test]
    fn mkdir_queries_the_default_device_view_before_creating_with_an_implicit_mode() {
        let memory = MemoryVfs::new();
        memory.set_devices(crate::vfs::memory::Devices::Null);
        let fs = memory.fuse();
        fixture_symlink(&fs, "/nowhere", "/alias").unwrap();
        let run = |a: &[&str]| {
            cmd_mkdir(
                &args(a),
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            )
        };
        assert_eq!(
            run(&["/missing/child"]).stderr,
            "mkdir: ENOENT: no such file or directory, mkdir '/missing/child'\n"
        );
        assert_eq!(run(&["-p", "/new//child"]).exit_code, 0);
        assert_eq!(metadata(&fs, "/new", false).unwrap().kind, VfsEntryKind::Directory);
        assert_eq!(run(&["-pm", "700", "/missing/../out"]).exit_code, 0);
        assert_eq!(metadata(&fs, "/missing", false).unwrap().kind, VfsEntryKind::Directory);
        assert_eq!(metadata(&fs, "/out", false).unwrap().mode & 0o777, 0o700);
        assert_eq!(run(&["-pm", "700", "/new//child"]).exit_code, 0);
        assert!(
            metadata(&fs, "/new/child", true).is_ok_and(|st| st.kind == VfsEntryKind::Directory)
        );
    }

    #[test]
    fn mkdir_walks_the_operand_before_resolving_parent_components() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/dir/child").unwrap();
        fixture_symlink(&fs, "/dir/child", "/alias").unwrap();
        let run = |a: &[&str]| {
            cmd_mkdir(
                &args(a),
                "/",
                &BTreeMap::new(),
                &fs,
                &ExecutionBudget::default(),
            )
        };
        let r = run(&["/alias/../out"]);
        assert_eq!(r.exit_code, 0, "{}", r.stderr);
        assert!(metadata(&fs, "/dir/out", true).is_ok_and(|st| st.kind == VfsEntryKind::Directory));
        assert!(!metadata(&fs, "/out", false).is_ok());

        fixture_file(&fs, "/file", b"x").unwrap();
        let r = run(&["-pv", "/new/../file/child"]);
        assert_eq!(
            r.stderr,
            "mkdir: ENOTDIR: not a directory, mkdir '/new/../file/child'\n"
        );
        assert_eq!(r.stdout, "mkdir: created directory '/new'\n");
        assert_eq!(contents(&fs, "/file").unwrap(), b"x");
        assert!(metadata(&fs, "/new", true).is_ok_and(|st| st.kind == VfsEntryKind::Directory));

        fixture_symlink(&fs, "/absent", "/dead").unwrap();
        let r = run(&["-pvm", "500", "/dead/out"]);
        assert_eq!(r.exit_code, 1);
        assert!(r.stderr.contains("EEXIST:") && r.stderr.contains("/dead/out"), "{}", r.stderr);
        assert!(r.stdout.is_empty());
        assert_eq!(metadata(&fs, "/dead", false).unwrap().kind, VfsEntryKind::Symlink);
        assert!(metadata(&fs, "/absent", false).unwrap_err().starts_with("ENOENT:"));
    }

    #[test]
    fn unit_fs_diagnostics_help_version_and_validation_match_typescript() {
        let vfs = MemoryVfs::new().fuse();
        fixture_dir(&vfs, "/work/dir").unwrap();
        fixture_file(&vfs, "/work/dir/inside.txt", b"hi\n").unwrap();
        fixture_file(&vfs, "/work/f.txt", b"hello\n").unwrap();
        let env = BTreeMap::new();

        // ls invalid option & missing path
        let ls_opt =
            try_run_fs_command("ls", &args(&["--bogus"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(ls_opt.exit_code, 2);
        assert_eq!(ls_opt.stderr, "ls: unrecognized option '--bogus'\n");
        let ls_miss = try_run_fs_command("ls", &args(&["/nope"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(ls_miss.exit_code, 2);
        assert_eq!(
            ls_miss.stderr,
            "ls: ENOENT: no such file or directory, lstat '/nope'\n"
        );

        // mkdir invalid mode, EEXIST, ENOENT parent
        let mkdir_mode = try_run_fs_command(
            "mkdir",
            &args(&["-m", "999", "/work/m"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(mkdir_mode.exit_code, 2);
        assert_eq!(mkdir_mode.stderr, "mkdir: invalid mode: '999'\n");
        let mkdir_exist =
            try_run_fs_command("mkdir", &args(&["/work/dir"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(mkdir_exist.exit_code, 1);
        assert_eq!(
            mkdir_exist.stderr,
            "mkdir: EEXIST: file already exists, mkdir '/work/dir'\n"
        );
        let mkdir_parent =
            try_run_fs_command("mkdir", &args(&["/work/no/sub"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(mkdir_parent.exit_code, 1);
        assert_eq!(
            mkdir_parent.stderr,
            "mkdir: ENOENT: no such file or directory, mkdir '/work/no/sub'\n"
        );

        // rmdir ENOENT, ENOTDIR, ENOTEMPTY
        let rmdir_miss =
            try_run_fs_command("rmdir", &args(&["/work/nope"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(
            rmdir_miss.stderr,
            "rmdir: ENOENT: no such file or directory, rmdir '/work/nope'\n"
        );
        let rmdir_file =
            try_run_fs_command("rmdir", &args(&["/work/f.txt"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(
            rmdir_file.stderr,
            "rmdir: ENOTDIR: not a directory, rmdir '/work/f.txt'\n"
        );
        let rmdir_nonempty =
            try_run_fs_command("rmdir", &args(&["/work/dir"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(
            rmdir_nonempty.stderr,
            "rmdir: ENOTEMPTY: directory not empty, rmdir '/work/dir'\n"
        );

        // rm ENOENT, EISDIR, ENOTEMPTY (-d)
        let rm_miss =
            try_run_fs_command("rm", &args(&["/work/nope"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(
            rm_miss.stderr,
            "rm: ENOENT: no such file or directory, rm '/work/nope'\n"
        );
        let rm_dir =
            try_run_fs_command("rm", &args(&["/work/dir"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(
            rm_dir.stderr,
            "rm: EISDIR: illegal operation on a directory, rm '/work/dir'\n"
        );
        let rm_d =
            try_run_fs_command("rm", &args(&["-d", "/work/dir"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(
            rm_d.stderr,
            "rm: ENOTEMPTY: directory not empty, rmdir '/work/dir'\n"
        );

        // cp & mv diagnostics
        let cp_op = try_run_fs_command("cp", &args(&[]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(cp_op.exit_code, 2);
        assert_eq!(cp_op.stderr, "cp: missing operand\n");
        let cp_dir = try_run_fs_command(
            "cp",
            &args(&["/work/dir", "/work/dir2"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(
            cp_dir.stderr,
            "cp: EISDIR: omitting directory (use -R) '/work/dir'\n"
        );
        let mv_miss = try_run_fs_command(
            "mv",
            &args(&["/work/nope", "/work/dst"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(
            mv_miss.stderr,
            "mv: ENOENT: no such file or directory, rename '/work/nope' -> '/work/dst'\n"
        );

        // ln hardlink directory EPERM & EEXIST
        let ln_dir = try_run_fs_command(
            "ln",
            &args(&["/work/dir", "/work/dir_hl"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(ln_dir.exit_code, 1);
        assert_eq!(
            ln_dir.stderr,
            "ln: EPERM: operation not permitted, link '/work/dir' -> '/work/dir_hl'\n"
        );

        // touch invalid date & stamp
        let touch_d = try_run_fs_command(
            "touch",
            &args(&["-d", "not-a-date", "/work/f.txt"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(touch_d.exit_code, 1);
        assert_eq!(
            touch_d.stderr,
            "touch: unsupported or invalid date: not-a-date\n"
        );
        let touch_t = try_run_fs_command(
            "touch",
            &args(&["-t", "bad", "/work/f.txt"]),
            "",
            "/work",
            &env,
            &vfs,
        )
        .unwrap();
        assert_eq!(touch_t.exit_code, 1);
        assert_eq!(touch_t.stderr, "touch: invalid date format 'bad'\n");

        let usage =
            try_run_fs_command("du", &args(&["-ck", "f.txt"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(usage.stdout, "");
        assert_eq!(
            usage.stderr,
            "du: \"f.txt\": allocated bytes unknown; total suppressed\n"
        );
        assert_eq!(usage.exit_code, 1);

        // du invalid max-depth & missing operand
        let du_bad =
            try_run_fs_command("du", &args(&["-d", "abc"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(du_bad.exit_code, 1);
        assert_eq!(du_bad.stderr, "du: invalid maximum depth 'abc'\n");
        let du_miss =
            try_run_fs_command("du", &args(&["-c", "/nope"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(du_miss.exit_code, 1);
        assert_eq!(du_miss.stdout, "");
        assert_eq!(
            du_miss.stderr,
            "du: \"/nope\": no such file or directory, lstat '/nope'\n"
        );

        // tree invalid -L and missing operand
        let tree_l =
            try_run_fs_command("tree", &args(&["-L", "0"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(tree_l.exit_code, 1);
        assert_eq!(tree_l.stderr, "tree: -L must be between 1 and Infinity\n");
        let tree_miss =
            try_run_fs_command("tree", &args(&["/nope"]), "", "/work", &env, &vfs).unwrap();
        assert_eq!(tree_miss.exit_code, 1);
        assert!(
            tree_miss
                .stdout
                .starts_with("/nope  [no such file or directory, lstat '/nope']\n")
        );
        assert_eq!(
            tree_miss.stderr,
            "tree: /nope: no such file or directory, lstat '/nope'\n"
        );
    }
}
