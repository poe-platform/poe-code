use super::{CommandInput, collect_operand, operand_stat};
use crate::budget::ExecutionBudget;
use crate::vfs::fuse::{FuseAttributes, FuseCreateFlag, FuseCreation, FuseDirectoryEntry, FuseEntry, FuseEntryBinding, FuseExpected, FuseFileSystem, FuseLinkOptions, FuseOptions, FusePublicationBackup, FusePublicationOptions, FuseRenameOptions, FuseRevision, FuseSetattrOptions, FuseMutationOptions, FuseRemoveOptions};
use crate::vfs::fuse_runtime::{
    FuseMkdirPathOptions, FuseReadDirectoryOptions, OpenFuseOutputOptions, FusePublicationTarget, ResolvedFusePath, resolve_fuse_publication_target, open_fuse_output, mkdir_fuse_path, combine_cleanup, read_fuse_directory,
    resolve_fuse_parent, resolve_fuse_path, run_fuse_future,
};
use crate::vfs::{bytes_to_stream_string, stream_string_to_bytes};
use crate::shell::builtins::BuiltinOutcome;
use crate::vfs::path::absolute_operand;
use crate::vfs::{
    EntryIdentity, FileStat, SafeBashFs, VfsEntryKind, basename_posix_path, normalize_posix_path,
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
    )
}

pub(super) fn try_run_fs_with_input(
    cmd: &str,
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    env: &BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Option<BuiltinOutcome> {
    Some(match cmd {
        "ls" => cmd_ls(args, cwd, fs, budget),
        "mkdir" => cmd_mkdir(args, cwd, env, fs, budget),
        "rmdir" => cmd_rmdir(args, cwd, fs, budget),
        "rm" => cmd_rm(args, stdin, cwd, fs, budget),
        "trash-put" | "trash-list" | "trash-restore" => match safe_bash_command_trash::run(
            cmd, args, cwd,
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
        ) {
            Ok(output) => ok_out(&output),
            Err(error) => err_out(&format!("{cmd}: {error}\n"), 1),
        },
        "cp" => cmd_cp(args, stdin, cwd, env, fs, budget),
        "mv" => cmd_mv(args, stdin, cwd, env, fs, budget),
        "touch" => cmd_touch(args, cwd, env, fs, budget),
        "ln" => cmd_ln(args, stdin, cwd, env, fs, budget),
        "readlink" => cmd_readlink(args, cwd, fs, budget),
        "realpath" => cmd_realpath(args, cwd, fs, budget),
        "chmod" => cmd_chmod(args, cwd, env, fs, budget),
        "stat" => cmd_stat(args, cwd, env, fs, budget),
        "du" => cmd_du(args, cwd, env, fs, budget),
        "df" => cmd_df(args, cwd, env, fs, budget),
        "mktemp" => cmd_mktemp(args, cwd, env, fs, budget),
        "tree" => cmd_tree(args, cwd, env, fs, budget),
        "file" => cmd_file(args, stdin, cwd, fs, budget),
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
) -> Result<(String, FileStat), String> {
    let mut entry = resolve_operand(fs, budget, path, follow)?;
    let canonical = bytes_to_stream_string(&entry.canonical_path);
    entry.forget()?;
    Ok((canonical, entry.entry.stat.metadata))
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

fn rename_observed(
    fs: &dyn FuseFileSystem, controls: &FuseOptions<'_>,
    from: &FusePublicationTarget<'_>, source: FuseRevision,
    to: &FusePublicationTarget<'_>, destination: Option<FuseRevision>, no_replace: bool,
) -> Result<(), String> {
    let entries = [
        FuseEntryBinding { parent: from.parent, name: from.name.clone(), expected: Some(source) },
        FuseEntryBinding { parent: to.parent, name: to.name.clone(), expected: destination },
    ];
    let mut ancestors = from.ancestors.clone();
    ancestors.extend_from_slice(&to.ancestors);
    run_fuse_future(fs.rename(from.parent, &from.name, to.parent, &to.name, &FuseRenameOptions {
        no_replace, mutation: FuseMutationOptions { operation: controls.clone(), entries: &entries, ancestors: &ancestors, ..Default::default() },
    }))
}

fn read_link_operand(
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

fn natural_version_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let mut ia = 0usize;
    let mut ib = 0usize;
    while ia < ab.len() && ib < bb.len() {
        if ab[ia].is_ascii_digit() && bb[ib].is_ascii_digit() {
            let sa = ia;
            while ia < ab.len() && ab[ia].is_ascii_digit() {
                ia += 1;
            }
            let sb = ib;
            while ib < bb.len() && bb[ib].is_ascii_digit() {
                ib += 1;
            }
            let na = a[sa..ia].parse::<u64>().unwrap_or(0);
            let nb = b[sb..ib].parse::<u64>().unwrap_or(0);
            let ord = na.cmp(&nb);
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
    ab.len().cmp(&bb.len())
}

fn file_ext_key(name: &str) -> &str {
    let base = basename_posix_path(name);
    match base.rfind('.') {
        Some(idx) if idx > 0 => {
            let (_, after) = name.rsplit_once('.').unwrap_or(("", ""));
            after
        }
        _ => "",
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

fn cmd_ls(args: &[String], cwd: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
    let mut show_all = false;
    let mut show_dots = false;
    let mut ignore_backups = false;
    let mut dir_only = false;
    let mut recursive = false;
    let mut sort_mode = "name";
    let mut reverse = false;
    let mut long = false;
    let mut inode = false;
    let mut follow = false;
    let mut human = false;
    let mut time_key = "mtime";
    let mut indicator = "none";
    let mut quote_name = false;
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
        if a == "--time" || a.starts_with("--time=") {
            let sel = if let Some(value) = a.strip_prefix("--time=") {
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
        if a == "--sort" || a.starts_with("--sort=") {
            let sel = if a == "--sort" {
                if i + 1 >= args.len() {
                    return err_out("ls: --sort requires 'time' or 'size'\n", 2);
                }
                i += 1;
                args[i].as_str()
            } else {
                &a["--sort=".len()..]
            };
            sort_mode = match sel {
                "time" => "time",
                "size" => "size",
                "version" => "version",
                "extension" => "ext",
                "none" => "none",
                "name" => "name",
                _ => return err_out("ls: --sort requires 'time' or 'size'\n", 2),
            };
            i += 1;
            continue;
        }
        if a == "--indicator-style" || a.starts_with("--indicator-style=") {
            let sel = if a == "--indicator-style" {
                if i + 1 >= args.len() {
                    return err_out("ls: option '--indicator-style' requires an argument\n", 2);
                }
                i += 1;
                args[i].as_str()
            } else {
                &a["--indicator-style=".len()..]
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
        if a == "--all" {
            show_all = true;
            show_dots = true;
        } else if a == "--almost-all" {
            show_all = true;
            show_dots = false;
        } else if a == "--ignore-backups" {
            ignore_backups = true;
        } else if a == "--directory" {
            dir_only = true;
        } else if a == "--recursive" {
            recursive = true;
        } else if a == "--reverse" {
            reverse = true;
        } else if a == "--quote-name" {
            quote_name = true;
        } else if a == "--classify" {
            indicator = "classify";
        } else if a == "--file-type" {
            indicator = "file-type";
        } else if a == "--inode" {
            inode = true;
        } else if a == "--dereference" {
            follow = true;
        } else if a == "--human-readable" {
            human = true;
        } else if a.starts_with('-') && !a.starts_with("--") && a.len() > 1 {
            for ch in a[1..].chars() {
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
                    'Q' => quote_name = true,
                    'l' => long = true,
                    'i' => inode = true,
                    '1' => {}
                    'h' => human = true,
                    'L' => follow = true,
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

    if sort_mode == "name" && time_key != "mtime" && !long {
        sort_mode = "time";
    }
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
                    let reason = if e.ends_with("(os error 2)") {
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
        let mut st = checked(follow)?;
        if operand
            && st.kind == VfsEntryKind::Symlink
            && !dir_only
            && !long
            && indicator != "classify"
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
    let order = |entries: &mut [Entry], lexical: bool| {
        if sort_mode == "none" {
            return;
        }
        if sort_mode != "name" || !lexical {
            entries.sort_by(|a, b| {
                (match sort_mode {
                    "time" => b
                        .time
                        .partial_cmp(&a.time)
                        .unwrap_or(std::cmp::Ordering::Equal),
                    "size" => b
                        .stat
                        .as_ref()
                        .unwrap()
                        .size
                        .cmp(&a.stat.as_ref().unwrap().size),
                    "version" => natural_version_cmp(&a.name, &b.name),
                    "ext" => file_ext_key(&a.name)
                        .encode_utf16()
                        .cmp(file_ext_key(&b.name).encode_utf16()),
                    _ => std::cmp::Ordering::Equal,
                })
                .then_with(|| a.name.encode_utf16().cmp(b.name.encode_utf16()))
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
    let render = |entry: &Entry, out: &mut String| -> Result<(), String> {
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
            let st = entry.stat.as_ref().unwrap();
            let kind = match entry.mode & 0o170000 {
                0o040000 => 'd',
                0o120000 => 'l',
                0o020000 => 'c',
                _ => '-',
            };
            let size = if kind == 'c' {
                "?, ?".into()
            } else if human && st.size >= 1024 {
                let bytes = st.size as u128;
                let mut scale = 1024;
                let mut units = "KMGTPEZY".chars();
                let mut unit = units.next().unwrap();
                while bytes > 1023 * scale {
                    unit = units.next().unwrap();
                    scale *= 1024;
                }
                let tenths = (bytes * 10).div_ceil(scale);
                if tenths < 100 {
                    format!("{}.{}{unit}", tenths / 10, tenths % 10)
                } else {
                    format!("{}{unit}", bytes.div_ceil(scale))
                }
            } else {
                st.size.to_string()
            };
            let date = format_iso_stat_timestamp(entry.time.trunc()).ok_or("internal error")?;
            write!(
                row,
                "{kind}{} {} {} {} {size} {} ",
                format_perm_9(st.mode),
                st.nlink.unwrap_or(1),
                st.uid.unwrap_or(0),
                st.gid.unwrap_or(0),
                &date[..16]
            )
            .unwrap();
        }
        write_display_name(&mut row, &entry.name, quote_name);
        if long && entry.mode & 0o170000 == 0o120000 {
            let target = read_link_operand(fs, budget, &entry.path)?;
            row.push_str(" -> ");
            write_display_name(&mut row, &target, quote_name);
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
        out.push_str(&row);
        out.push('\n');
        Ok(())
    };
    let mut files = Vec::new();
    let mut dirs = Vec::new();
    let mut stderr = String::new();
    let mut out = String::new();
    let mut code = 0;
    let mut error = |e: String| {
        stderr.push_str(&format!("ls: {e}\n"));
        code = 1;
    };
    let header = targets.len() > 1 || recursive;
    for name in targets {
        match inspect(absolute_operand(cwd, &name), name, true) {
            Ok(e) if !dir_only && e.mode & 0o170000 == 0o040000 => dirs.push(e),
            Ok(e) => files.push(e),
            Err(e) => error(e),
        }
    }
    order(&mut files, false);
    order(&mut dirs, false);
    for e in files {
        if let Err(e) = render(&e, &mut out) {
            error(e);
        }
    }
    let needs_stat = long || inode || matches!(sort_mode, "size" | "time");
    for root in dirs {
        let mut pending = vec![(root, 0)];
        let mut ancestors = Vec::new();
        let result = (|| -> Result<(), String> {
            while let Some((dir, depth)) = pending.pop() {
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
                    write_display_name(&mut out, &dir.name, quote_name);
                    out.push_str(":\n");
                }
                let entries = directory_entries(fs, budget, &dir.path).map_err(|e| {
                    if e.starts_with("EACCES:") {
                        format!("EACCES: permission denied, readdir '{}'", dir.path)
                    } else {
                        e
                    }
                })?;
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
                entries.sort_unstable_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
                entries.retain(|(n, _)| {
                    (show_all || !n.starts_with('.')) && !(ignore_backups && n.ends_with('~'))
                });
                if show_dots {
                    for dot in [".", ".."] {
                        let pos = entries
                            .iter()
                            .position(|(n, _)| n.as_str() > dot)
                            .unwrap_or(entries.len());
                        entries.insert(pos, (dot.into(), 0o040000));
                    }
                }
                let mut children = Vec::with_capacity(entries.len());
                let base = normalize_posix_path(&dir.path);
                for (name, mode) in entries {
                    let path = match name.as_str() {
                        "." => base.clone(),
                        ".." => crate::vfs::dirname_posix_path(&base),
                        _ => child_disp_path(&base, &name),
                    };
                    children.push(
                        if needs_stat
                            || follow && mode == 0o120000
                            || indicator == "classify" && mode == 0o100000
                        {
                            inspect(path, name, false)?
                        } else {
                            Entry {
                                name,
                                path,
                                mode,
                                stat: None,
                                time: 0.0,
                            }
                        },
                    );
                }
                order(&mut children, true);
                for child in &children {
                    render(child, &mut out)?;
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
            }
            Ok(())
        })();
        if let Err(e) = result {
            error(e);
        }
    }
    BuiltinOutcome {
        stdout: out,
        stderr,
        exit_code: code,
    }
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
                Err(error) => return Err(copy_error(&error, "lstat", ancestor)),
            }
        };
        if preflight {return Ok(());}
        let mut created = Vec::new();
        if verbose && existing.is_none() {
            if recursive {
                let mut seen = std::collections::BTreeSet::new();
                for (index, _) in operand.match_indices('/') {
                    if index == 0 || operand.as_bytes()[index - 1] == b'/' {continue;}
                    let display = &operand[..index];
                    let prefix = absolute_operand(cwd, display);
                    if prefix != path && seen.insert(prefix.clone()) {
                        match operand_stat(fs, budget, &prefix, true) {
                            Err(error) if error.starts_with("ENOENT:") => created.push(display),
                            Err(error) => return Err(copy_error(&error, "mkdir", &prefix)),
                            Ok(_) => {}
                        }
                    }
                }
            }
            created.push(operand);
        }
        let mkdir = |p: &str, parents, mode| {
            run_fuse_future(mkdir_fuse_path(fs, &stream_string_to_bytes(p), &FuseMkdirPathOptions {
                resolution: budget.fuse_path_options(p)?,
                recursive: parents,
                mode,
            })).map_err(|error| copy_error(&error, "mkdir", p))
        };
        if recursive && existing.is_none() && (explicit_mode.is_some() || umask_val & 0o300 != 0) {
            mkdir(parent, true, permissions.then_some(default_mode | 0o300))?;
        }
        mkdir(&path, recursive, explicit_mode.or(permissions.then_some(default_mode)))?;
        for display in created {
            stdout.push_str(&format!("mkdir: created directory {}\n", display_operand(display)));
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
            let result = if authority.path.entry.stat.snapshot_rmdir {
                Err(format!("ENOTSUP: operation not supported, rmdir '{path}'"))
            } else if preflight {
                Ok(())
            } else {
                run_fuse_future(fs.rmdir(
                    authority.path.entry.ino,
                    &authority.name,
                    &FuseRemoveOptions {
                        mutation: FuseMutationOptions {
                            operation: options.operation,
                            ..Default::default()
                        },
                        ..Default::default()
                    },
                ))
                .map(|_| ())
            };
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

mod rm;
use rm::cmd_rm;

fn unlink_destination(path: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> Result<(), String> {
    match fs.remove_one(path, false) {
        Ok(()) => Ok(()),
        Err(e) if e.starts_with("ENOENT:") => Ok(()),
        Err(e) if e.starts_with("EISDIR:") => {
            Err(format!("EISDIR: illegal operation on a directory '{path}'"))
        }
        Err(e) => Err(format!("{e}, rm '{path}'")),
    }
}

#[derive(Default)]
struct CopyLinks {
    first: BTreeMap<EntryIdentity, (String, Option<EntryIdentity>)>,
    targets: BTreeMap<String, EntryIdentity>,
}

#[derive(Default)]
struct CopySettings {
    one_file_system: bool,
    root_identity: Option<EntryIdentity>,
    links: Option<CopyLinks>,
    symbolic_cwd: Option<String>,
    hard_link: bool,
    attributes_only: bool,
    recursive: bool,
    no_clobber: bool,
    update_only: bool,
    archive: bool,
    dereference: char,
    mode: bool,
    timestamps: bool,
    force: bool,
    remove_destination: bool,
    backup: Option<(BackupMode, String)>,
}

impl CopySettings {
    fn skip_existing(&self, source: &FileStat, target: &FileStat) -> bool {
        self.no_clobber
            || self.update_only
                && source.kind != VfsEntryKind::Directory
                && target.kind != VfsEntryKind::Directory
                && source.mtime_ms <= target.mtime_ms
    }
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
    if error.starts_with("EBUSY:") {
        format!("{error} '{source}'")
    } else if error.starts_with("ENOENT:") || error.starts_with("EACCES:") {
        copy_error(error, "link", destination)
    } else {
        format!("{error}, link '{source}' -> '{destination}'")
    }
}

fn backup_copy_target(
    fs: &dyn FuseFileSystem,
    src: &str,
    target: &str,
    mode: BackupMode,
    suffix: &str,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    let (backup, _) = backup_path(target, mode, suffix, fs, budget)?;
    let from = fs.access_path(src, false)?;
    let referent = |p: &str| match fs.inspect_command_entry(p, true, "realpath") {
        Ok((path, _)) => Ok(Some(path)),
        Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => Ok(None),
        Err(e) => Err(e),
    };
    let existing = referent(&backup)?;
    if from == backup || existing.is_some() && existing == referent(src)? {
        return Err(format!("EINVAL: backup would destroy source '{backup}'"));
    }
    fs.rename(target, &backup, false)
        .map_err(|e| format!("{e}, rename '{target}' -> '{backup}'"))
}

struct CopyReport<'a> {
    answers: Option<PromptAnswers<'a>>,
    verbose: bool,
    stdout: String,
    stderr: String,
    declined: bool,
    destinations: BTreeMap<String, Option<EntryIdentity>>,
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

impl CopyReport<'_> {
    fn confirm(&mut self, dst: &str) -> Result<bool, String> {
        let Some(lines) = self.answers.as_mut() else {
            return Ok(true);
        };
        self.stderr
            .push_str(&format!("cp: overwrite {}? ", shell_quoted_operand(dst)));
        let yes = lines.yes(false)?;
        self.declined |= !yes;
        Ok(yes)
    }

    fn copied(&mut self, (src, dst): (&str, &str)) {
        if self.verbose {
            self.stdout.push_str(&format!(
                "{} -> {}\n",
                display_operand(src),
                display_operand(dst)
            ));
        }
    }
}

enum CopyPass<'a, 'b> {
    Admit { missing_parent: bool },
    Publish(&'a mut CopyReport<'b>),
}

fn read_copy_source(
    fs: &dyn FuseFileSystem,
    source: &str,
    expected: &FileStat,
    budget: &ExecutionBudget,
) -> Result<Vec<u8>, String> {
    if expected.mode & 0o400 == 0 {
        return Err(format!(
            "EACCES: permission denied, openReadFile '{source}'"
        ));
    }
    let reader = fs.open_read_file(source, false).map_err(|e| {
        if e.starts_with("ENOTSUP:") {
            format!("ENOTSUP: copy requires retained reads '{source}'")
        } else {
            e
        }
    })?;
    fs.command_descriptor_op()?;
    let opened = reader.stat()?;
    if [expected, &opened].iter().any(|s| {
        matches!(
            s.identity,
            None | Some(EntryIdentity::Host { scope: 0, .. })
        )
    }) {
        return Err(format!(
            "ENOTSUP: copy reader is not bound to the inspected source identity '{source}'"
        ));
    }
    if opened.identity != expected.identity {
        return Err(format!(
            "EBUSY: copy reader is not bound to the inspected source identity '{source}'"
        ));
    }
    let limit = fs.max_input_bytes();
    if opened.size > limit as u64 {
        return Err(fs.limit_error("maxInputBytes", limit));
    }
    let mut bytes = Vec::new();
    loop {
        fs.command_descriptor_op()?;
        let count = (limit - bytes.len()).saturating_add(1).min(65536);
        let chunk = reader.read(bytes.len() as u64, count)?;
        if chunk.len() > count {
            return Err("EIO: invalid retained read size".into());
        }
        if chunk.len() > limit - bytes.len() {
            return Err(fs.limit_error("maxInputBytes", limit));
        }
        if chunk.is_empty() {
            return Ok(bytes);
        }
        bytes.extend(chunk);
    }
}

fn copy_entry(
    src: &str,
    dst: &str,
    display: (&str, &str),
    fs: &dyn FuseFileSystem,
    settings: &mut CopySettings,
    mut pass: CopyPass<'_, '_>,
    ancestors: &mut std::collections::BTreeSet<String>,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    let source_entry = fs
        .access_path(src, false)
        .map_err(|e| copy_error(&e, "lstat", src))?;
    let link = fs
        .lstat(&source_entry)
        .map_err(|e| copy_error(&e, "lstat", src))?;
    let link_mode = settings.symbolic_cwd.is_some() || settings.hard_link;
    let link_id = link.identity.clone();
    let preserve_link = link.kind == VfsEntryKind::Symlink
        && (settings.dereference == 'P' || settings.dereference == 'H' && !ancestors.is_empty());
    let (source, st) = if link.kind == VfsEntryKind::Symlink && !preserve_link {
        fs.inspect_command_entry(src, true, "stat")
            .map_err(|e| copy_error(&e, "stat", src))?
    } else {
        (source_entry, link)
    };
    let directory = st.kind == VfsEntryKind::Directory;
    let replace = !directory && settings.remove_destination;
    let (entry, existing) = if matches!(
        pass,
        CopyPass::Admit {
            missing_parent: true
        }
    ) {
        (dst.to_owned(), None)
    } else {
        let entry = fs
            .access_path(dst, false)
            .map_err(|e| copy_error(&e, if directory { "mkdir" } else { "writeStream" }, dst))?;
        let existing = match fs.lstat(&entry) {
            Ok(st) => Some(st),
            Err(e) if e.starts_with("ENOENT:") || e.ends_with("(os error 2)") => None,
            Err(e) => return Err(e),
        };
        (entry, existing)
    };
    let (mut target, mut target_stat) = if !link_mode
        && !preserve_link
        && !replace
        && existing
            .as_ref()
            .is_some_and(|st| st.kind == VfsEntryKind::Symlink)
    {
        let (p, st) = fs
            .inspect_command_entry(dst, true, "realpath")
            .map_err(|e| copy_error(&e, "realpath", dst))?;
        (p, Some(st))
    } else {
        (entry.clone(), existing.clone())
    };
    if target == source
        || target_stat
            .as_ref()
            .is_some_and(|t| t.identity.is_some() && t.identity == st.identity)
    {
        return Err(format!(
            "{} and {} are the same file",
            shell_quoted_operand(display.0),
            shell_quoted_operand(display.1)
        ));
    }
    if target_stat
        .as_ref()
        .is_some_and(|t| settings.skip_existing(&st, t))
    {
        return Ok(());
    }
    if !directory
        && target_stat
            .as_ref()
            .is_some_and(|t| t.kind != VfsEntryKind::Directory)
        && let CopyPass::Publish(report) = &mut pass
        && !report.confirm(display.1)?
    {
        return Ok(());
    }
    // Only top-level operands collide: recursive directory operands may merge.
    if !directory
        && ancestors.is_empty()
        && !matches!(settings.backup, Some((BackupMode::Numbered, _)))
        && let CopyPass::Publish(report) = &pass
        && report
            .destinations
            .get(dst)
            .is_some_and(|prior| prior.is_none() || *prior != st.identity)
    {
        return Err(format!(
            "will not overwrite just-created {} with {}",
            shell_quoted_operand(display.1),
            shell_quoted_operand(display.0)
        ));
    }
    if preserve_link && settings.timestamps && !settings.archive {
        return Err(format!("ENOTSUP: operation not supported, utimes '{dst}'"));
    }
    let copy_id = if let Some(links) = &settings.links {
        if links
            .targets
            .get(&target)
            .is_some_and(|prior| Some(prior) != st.identity.as_ref())
        {
            return Err(format!(
                "will not overwrite just-created '{}' with '{}'",
                display.1, display.0
            ));
        }
        if directory {
            None
        } else {
            Some(st.identity.clone().ok_or_else(|| {
                format!("ENOTSUP: preserving links requires scoped file identity, cp '{src}'")
            })?)
        }
    } else {
        None
    };
    let physical_target = copy_id.as_ref().map(|_| target.clone());
    let previous = copy_id
        .as_ref()
        .and_then(|id| settings.links.as_ref()?.first.get(id))
        .cloned();
    if previous.is_none()
        && preserve_link
        && !link_mode
        && settings.attributes_only
        && target_stat.is_some()
        && settings.backup.is_none()
        && !replace
    {
        return Err(format!("EEXIST: file already exists, symlink '{dst}'"));
    }
    if !directory
        && let Some(cwd) = &settings.symbolic_cwd
        && !display.0.starts_with('/')
        && crate::vfs::dirname_posix_path(&entry) != *cwd
    {
        return Err("can make relative symbolic links only in current directory".into());
    }
    if link_mode
        && !directory
        && let Some(t) = &target_stat
        && (link_id.is_none()
            || st.identity.is_none()
            || t.identity.is_none()
            || t.identity == link_id)
    {
        return Err(format!(
            "ENOTSUP: link copy unlink lacks authoritative distinctness '{dst}'"
        ));
    }
    if !directory && (settings.hard_link || previous.is_some()) {
        for path in [
            previous.as_ref().map_or(src, |(path, _)| path.as_str()),
            dst,
        ] {
            if !fs.supports_hard_links(path) {
                return Err(format!("ENOTSUP: operation not supported, cp '{path}'"));
            }
        }
    }
    if let Some((path, recorded)) = &previous {
        // The first copy may itself be a symlink. Link its directory entry,
        // and never unlink a replacement if the first copy has changed.
        target_stat = existing;
        if matches!(pass, CopyPass::Publish(_)) {
            if recorded.is_none() || fs.lstat(path)?.identity != *recorded {
                return Err(format!(
                    "ENOTSUP: copied hard-link source changed, cp '{path}'"
                ));
            }
            if target_stat
                .as_ref()
                .is_some_and(|t| t.identity == *recorded)
            {
                return Ok(());
            }
        }
        if let Some(t) = &target_stat
            && (t.identity.is_none() || t.identity == st.identity || t.identity == link_id)
        {
            return Err(format!(
                "ENOTSUP: hard-link copy unlink lacks authoritative distinctness '{dst}'"
            ));
        }
    }
    if !directory
        && target_stat
            .as_ref()
            .is_some_and(|t| t.kind == VfsEntryKind::Directory)
    {
        return Err(format!("EISDIR: illegal operation on a directory '{dst}'"));
    }
    if directory {
        if !settings.recursive {
            return Err(format!("EISDIR: omitting directory (use -R) '{src}'"));
        }
        if crate::vfs::is_path_within(&source, &target) {
            return Err(format!(
                "EINVAL: cannot copy a directory into itself '{dst}'"
            ));
        }
        if target_stat
            .as_ref()
            .is_some_and(|t| t.kind != VfsEntryKind::Directory)
        {
            return Err(format!("ENOTDIR: not a directory '{dst}'"));
        }
    } else if matches!(pass, CopyPass::Admit { .. }) {
        if let (Some(links), Some(id), Some(target)) =
            (&mut settings.links, copy_id, physical_target)
        {
            links
                .first
                .entry(id.clone())
                .or_insert_with(|| (dst.to_owned(), None));
            links.targets.insert(target, id);
        }
        return Ok(());
    }
    // Acquire and validate the source before any backup, unlink or destination write.
    let data = if !directory
        && !link_mode
        && !preserve_link
        && previous.is_none()
        && !settings.attributes_only
    {
        Some(read_copy_source(fs, &source, &st, budget)?)
    } else {
        None
    };
    if !directory
        && target_stat.is_some()
        && let Some((mode, suffix)) = &settings.backup
    {
        backup_copy_target(fs, src, &entry, *mode, suffix, budget)?;
        target = entry.clone();
        target_stat = None;
    }
    if !directory && (settings.hard_link || previous.is_some()) {
        let from = previous.as_ref().map_or(source.as_str(), |(path, _)| path);
        if target_stat.is_some() {
            unlink_destination(&entry, fs, budget)?;
        }
        fs.hard_link(from, &entry)
            .map_err(|e| hard_link_error(&e, from, dst))?;
        if previous.is_some() && settings.mode && !preserve_link {
            fs.chmod(&entry, st.mode & 0o7777)?;
        }
        target = entry;
    } else if !directory && (settings.symbolic_cwd.is_some() || preserve_link) {
        let text = if settings.symbolic_cwd.is_some() {
            display.0.to_owned()
        } else {
            fs.readlink(&source)?
        };
        if target_stat.is_some() {
            unlink_destination(&entry, fs, budget)?;
        }
        if fs.stat(&crate::vfs::dirname_posix_path(&entry))?.mode & 0o300 != 0o300 {
            return Err(format!("EACCES: permission denied, symlink '{dst}'"));
        }
        fs.symlink(&text, &entry)?;
        if settings.mode && !preserve_link {
            fs.chmod(&entry, st.mode & 0o7777)?;
        }
        target = entry;
    } else if directory {
        if !ancestors.insert(source.clone()) {
            return Err(format!(
                "ELOOP: too many symbolic links encountered '{src}'"
            ));
        }
        let created = target_stat.is_none();
        let mode = st.mode & 0o777;
        let publish = matches!(pass, CopyPass::Publish(_));
        if publish && created {
            fs.mkdir_one(&target, mode | 0o700)
                .map_err(|e| copy_error(&e, "mkdir", dst))?;
        }
        if settings.one_file_system && ancestors.len() == 1 {
            settings.root_identity = st.identity.clone();
        }
        let crosses_device = settings.one_file_system
            && ancestors.len() > 1
            && settings
                .root_identity
                .as_ref()
                .zip(st.identity.as_ref())
                .is_some_and(|(root, child)| !root.same_filesystem(child));
        let children = if crosses_device {
            Ok(Vec::new())
        } else {
            fs.list_dir(&source)
        };
        let copied = children.map_err(|e| copy_error(&e, "readdir", src)).and_then(|mut names| {
            names.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
            for name in names {
                let display_names = (settings.links.is_some() || settings.symbolic_cwd.is_some() || matches!(&pass, CopyPass::Publish(r) if r.verbose || r.answers.is_some()))
                    .then(|| (child_disp_path(display.0, &name), child_disp_path(display.1, &name)));
                let child_pass = match &mut pass {
                    CopyPass::Publish(report) => CopyPass::Publish(report),
                    CopyPass::Admit { .. } => CopyPass::Admit { missing_parent: created },
                };
                let display = display_names.as_ref().map_or(("", ""), |(s, d)| (s.as_str(), d.as_str()));
                copy_entry(&child_disp_path(src, &name), &child_disp_path(dst, &name), display, fs, settings, child_pass, ancestors, budget)?;
            }
            Ok(())
        });
        ancestors.remove(&source);
        if publish && (created && mode & 0o700 != 0o700 || copied.is_ok() && settings.mode) {
            fs.chmod(&target, mode)?;
        }
        copied?;
    } else if settings.attributes_only {
        if replace && target_stat.is_some() {
            unlink_destination(&entry, fs, budget)?;
            target_stat = None;
        }
        if target_stat.is_none() {
            fs.create_file(&target, &[], st.mode & 0o777)
                .map_err(|e| copy_error(&e, "writeFile", dst))?;
        }
        if settings.mode {
            fs.chmod(&target, st.mode & 0o7777)?;
        }
    } else {
        if replace
            || settings.force
                && target_stat
                    .as_ref()
                    .is_some_and(|t| t.mode & 0o200 == 0 && t.mode & 0o170000 != 0o020000)
        {
            if target_stat.is_some() {
                unlink_destination(&entry, fs, budget)?;
            }
            target = entry;
            target_stat = None;
        }
        if let Some(t) = &target_stat {
            if t.mode & 0o200 == 0 {
                return Err(format!("EACCES: permission denied, writeStream '{dst}'"));
            }
        } else if fs
            .stat(&crate::vfs::dirname_posix_path(&target))
            .map_err(|e| copy_error(&e, "writeStream", dst))?
            .mode
            & 0o300
            != 0o300
        {
            return Err(format!("EACCES: permission denied, writeStream '{dst}'"));
        }
        let data = data.as_deref().expect("regular copy source");
        if let Some(t) = target_stat {
            fs.write_file(&target, data)?;
            if t.mode & 0o170000 != 0o020000 {
                fs.chmod(
                    &target,
                    (if settings.mode { st.mode } else { t.mode }) & 0o7777,
                )?;
            }
        } else {
            fs.create_file(&target, data, st.mode & 0o7777)
                .map_err(|e| copy_error(&e, "writeStream", dst))?;
        }
    }
    if settings.timestamps && !preserve_link && matches!(pass, CopyPass::Publish(_)) {
        fs.set_times(&target, Some(st.atime_ms), Some(st.mtime_ms))?;
    }
    if let (Some(links), Some(id), Some(target)) = (&mut settings.links, copy_id, physical_target) {
        if previous.is_none() {
            links
                .first
                .insert(id.clone(), (dst.to_owned(), fs.lstat(dst)?.identity));
        }
        links.targets.insert(target, id);
    }
    if let CopyPass::Publish(report) = pass {
        if !directory && ancestors.is_empty() {
            report.destinations.insert(dst.to_owned(), st.identity);
        }
        report.copied(display);
    }
    Ok(())
}

fn cmd_cp(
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
    let mut hard_link = false;
    let mut sym_link = false;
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
    let mut deref_opt: Option<char> = None;
    let mut settings = CopySettings::default();
    let mut preserve_links = false;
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
            if a == "--no-clobber" {
                overwrite = Some('n');
            } else if a == "--interactive" {
                overwrite = Some('i');
            } else if a == "--force" {
                settings.force = true;
            } else if a == "--update" {
                settings.update_only = true;
            } else if a == "--link" {
                hard_link = true;
            } else if a == "--symbolic-link" {
                sym_link = true;
            } else if a == "--verbose" {
                verbose = true;
            } else if a == "--no-target-directory" {
                no_target_dir = true;
            } else if let Some(td) = a.strip_prefix("--target-directory=") {
                target_dir = Some(td.to_string());
                t_count += 1;
            } else if a == "--dereference" {
                deref_opt = Some('L');
            } else if a == "--no-dereference" {
                deref_opt = Some('P');
            } else if a == "--archive" {
                settings.archive = true;
                settings.recursive = true;
                deref_opt = Some('P');
                preserve_links = true;
                settings.mode = true;
                settings.timestamps = true;
            } else if a == "--preserve" {
                settings.mode = true;
                settings.timestamps = true;
            } else if let Some(attrs) = a.strip_prefix("--preserve=") {
                for attr in attrs.split(',') {
                    match attr {
                        "mode" => settings.mode = true,
                        "timestamps" => settings.timestamps = true,
                        "ownership" => {}
                        "links" => preserve_links = true,
                        "all" | "context" | "xattr" => {
                            return err_out(&format!("cp: preserving {attr} is unavailable\n"), 1);
                        }
                        _ => {
                            return err_out(
                                &format!("cp: invalid argument '{attr}' for 'preserve'\n"),
                                2,
                            );
                        }
                    }
                }
            } else if a == "--remove-destination" {
                settings.remove_destination = true;
            } else if a == "--attributes-only" {
                settings.attributes_only = true;
            } else if a == "--one-file-system" {
                settings.one_file_system = true;
            } else if a == "--recursive" {
                settings.recursive = true;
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
                        'n' => overwrite = Some('n'),
                        'i' => overwrite = Some('i'),
                        'f' => settings.force = true,
                        'p' => {
                            settings.mode = true;
                            settings.timestamps = true;
                        }
                        'x' => settings.one_file_system = true,
                        'u' => settings.update_only = true,
                        'l' => hard_link = true,
                        's' => sym_link = true,
                        'b' => backup_flag = true,
                        'v' => verbose = true,
                        'T' => no_target_dir = true,
                        't' => {
                            t_count += 1;
                            let rest: String = chars[j + 1..].iter().collect();
                            if !rest.is_empty() {
                                target_dir = Some(rest);
                            } else if i + 1 < args.len() {
                                i += 1;
                                target_dir = Some(args[i].clone());
                            } else {
                                return err_out("cp: option requires an argument -- 't'\n", 2);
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
                                return err_out("cp: option requires an argument -- 'S'\n", 2);
                            }
                            break;
                        }
                        'r' | 'R' => settings.recursive = true,
                        'a' => {
                            settings.archive = true;
                            settings.recursive = true;
                            deref_opt = Some('P');
                            preserve_links = true;
                            settings.mode = true;
                            settings.timestamps = true;
                        }
                        'd' => {
                            deref_opt = Some('P');
                            preserve_links = true;
                        }
                        'P' => deref_opt = Some('P'),
                        'L' => deref_opt = Some('L'),
                        'H' => deref_opt = Some('H'),
                        ch => return err_out(&format!("cp: invalid option -- '{ch}'\n"), 2),
                    }
                    j += 1;
                }
            } else {
                return err_out(&format!("cp: unrecognized option '{a}'\n"), 2);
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
        return err_out("cp: multiple target directories specified\n", 2);
    }
    if hard_link && sym_link {
        return err_out("cp: cannot make both hard and symbolic links\n", 2);
    }
    if target_dir.is_some() && no_target_dir {
        return err_out(
            "cp: cannot combine --target-directory and --no-target-directory\n",
            2,
        );
    }
    if no_target_dir && operands.len() != 2 {
        return err_out("cp: invalid number of operands with -T\n", 2);
    }
    let eff_operands: Vec<String> = if let Some(ref td) = target_dir {
        let mut v = operands;
        v.push(td.clone());
        v
    } else {
        operands
    };
    if eff_operands.len() < 2 {
        return err_out("cp: missing operand\n", 2);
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
        Err(e) => return err_out(&format!("cp: {e}\n"), 2),
    };
    if backup_mode != BackupMode::None && no_clobber {
        return err_out(
            "cp: options --backup and --no-clobber are mutually exclusive\n",
            2,
        );
    }
    let deref_mode = deref_opt.unwrap_or(if settings.recursive { 'P' } else { 'H' });
    settings.symbolic_cwd =
        sym_link.then(|| fs.access_path(cwd, true).unwrap_or_else(|_| cwd.to_owned()));
    settings.hard_link = hard_link;
    settings.dereference = deref_mode;
    settings.no_clobber = no_clobber;
    if backup_mode != BackupMode::None {
        settings.backup = Some((backup_mode, backup_suffix));
    }
    let dst_raw = eff_operands.last().unwrap();
    let dst_operand = match command_operand(cwd, dst_raw) {
        Ok(p) => p,
        Err(e) => return err_out(&format!("cp: {e}\n"), 1),
    };
    let dst_base = match fs.access_path(&dst_operand, false) {
        Ok(entry) => entry,
        Err(e) => {
            if (sym_link || hard_link) && e.starts_with("ENOENT:") {
                let error = copy_error(
                    &e,
                    "realpath",
                    &crate::vfs::dirname_posix_path(&dst_operand),
                );
                return err_out(&format!("cp: {error}\n"), 1);
            }
            let op = if e.starts_with("ENOENT:") {
                "writeStream"
            } else if dst_operand.ends_with('/') {
                "lstat"
            } else {
                "stat"
            };
            let error = if e.contains(", lstat '") && !dst_operand.contains("/../") {
                e
            } else {
                copy_error(&e, op, &dst_operand)
            };
            return err_out(&format!("cp: {error}\n"), 1);
        }
    };
    let dst_is_dir = !no_target_dir && fs.is_dir(&dst_base);
    if (target_dir.is_some() || eff_operands.len() > 2) && !dst_is_dir {
        return err_out(&format!("cp: target '{dst_raw}' is not a directory\n"), 1);
    }
    let mut report = CopyReport {
        answers: interactive.then(|| PromptAnswers::new(stdin)),
        verbose,
        stdout: String::new(),
        stderr: String::new(),
        declined: false,
        destinations: BTreeMap::new(),
    };
    let mut code = 0;
    settings.links = preserve_links.then(CopyLinks::default);

    // Check link and timestamp support before publishing any part of the copy.
    let sources = &eff_operands[..eff_operands.len() - 1];
    if preserve_links
        || sym_link
        || hard_link
        || settings.timestamps
            && !settings.archive
            && (deref_mode == 'P' || settings.recursive && deref_mode == 'H')
    {
        for operand in sources {
            let Ok(src) = command_operand(cwd, operand) else {
                continue;
            };
            let target = if dst_is_dir {
                child_disp_path(&dst_base, &basename_posix_path(&src))
            } else {
                dst_base.clone()
            };
            if let Err(e) = copy_entry(
                &src,
                &target,
                (operand, &target),
                fs,
                &mut settings,
                CopyPass::Admit {
                    missing_parent: false,
                },
                &mut Default::default(),
                budget,
            ) && e.starts_with("ENOTSUP:")
            {
                return err_out(&format!("cp: {e}\n"), 1);
            }
        }
    }
    settings.links = preserve_links.then(CopyLinks::default);
    for src_raw in sources {
        let operand = match command_operand(cwd, src_raw) {
            Ok(p) => p,
            Err(e) => {
                report.stderr.push_str(&format!("cp: {e}\n"));
                code = 1;
                continue;
            }
        };
        let (src, link) = match fs.inspect_command_entry(&operand, false, "lstat") {
            Ok(v) => v,
            Err(e) => {
                report
                    .stderr
                    .push_str(&format!("cp: {}\n", copy_error(&e, "lstat", &operand)));
                code = 1;
                continue;
            }
        };
        let src_is_sym = link.kind == VfsEntryKind::Symlink;
        let preserve_top_link = src_is_sym && deref_mode == 'P';
        let (phys_src, source_stat) = if src_is_sym && !preserve_top_link {
            match fs.inspect_command_entry(&src, true, "stat") {
                Ok(v) => v,
                Err(e) => {
                    report
                        .stderr
                        .push_str(&format!("cp: {}\n", copy_error(&e, "stat", &operand)));
                    code = 1;
                    continue;
                }
            }
        } else {
            (src.clone(), link)
        };
        let src_is_dir = source_stat.kind == VfsEntryKind::Directory;
        if src_is_dir && !settings.recursive {
            report.stderr.push_str(&format!(
                "cp: EISDIR: omitting directory (use -R) '{src}'\n"
            ));
            code = 1;
            continue;
        }
        let name = basename_posix_path(&src);
        let target = if dst_is_dir {
            child_disp_path(&dst_base, &name)
        } else {
            dst_base.clone()
        };
        let disp_target = if dst_is_dir {
            child_disp_path(dst_raw, &name)
        } else {
            dst_raw.clone()
        };
        let dest_entry = fs.lstat(&target).ok();
        let follow_target = !preserve_top_link
            && !(settings.remove_destination && !src_is_dir)
            && !sym_link
            && !hard_link;
        let destination = if follow_target
            && dest_entry
                .as_ref()
                .is_some_and(|t| t.kind == VfsEntryKind::Symlink)
        {
            fs.inspect_command_entry(&target, true, "realpath")
                .map(|(p, t)| (p, Some(t)))
        } else {
            fs.access_path(&target, false).map(|p| (p, dest_entry))
        };
        let (phys_dst, dest_stat) = match destination {
            Ok(v) => v,
            Err(e) => {
                report
                    .stderr
                    .push_str(&format!("cp: {}\n", copy_error(&e, "realpath", &target)));
                code = 1;
                continue;
            }
        };
        if phys_src == phys_dst
            || source_stat.identity.is_some()
                && dest_stat
                    .as_ref()
                    .is_some_and(|t| t.identity == source_stat.identity)
        {
            report.stderr.push_str(&format!(
                "cp: {} and {} are the same file\n",
                shell_quoted_operand(src_raw),
                shell_quoted_operand(&disp_target)
            ));
            code = 1;
            continue;
        }
        if dest_stat
            .as_ref()
            .is_some_and(|t| settings.skip_existing(&source_stat, t))
        {
            continue;
        }
        if no_target_dir
            && !src_is_dir
            && dest_stat
                .as_ref()
                .is_some_and(|t| t.kind == VfsEntryKind::Directory)
        {
            report.stderr.push_str(&format!(
                "cp: EISDIR: illegal operation on a directory '{target}'\n"
            ));
            code = 1;
            continue;
        }
        if src_is_dir && phys_dst.starts_with(&format!("{}/", phys_src.trim_end_matches('/'))) {
            report.stderr.push_str(&format!(
                "cp: cannot copy a directory, '{src_raw}', into itself, '{disp_target}'\n"
            ));
            code = 1;
            continue;
        }
        if let Err(e) = copy_entry(
            &src,
            &target,
            (src_raw, &disp_target),
            fs,
            &mut settings,
            CopyPass::Publish(&mut report),
            &mut Default::default(),
            budget,
        ) {
            report.stderr.push_str(&format!("cp: {e}\n"));
            code = 1;
        }
    }
    BuiltinOutcome {
        stdout: report.stdout,
        stderr: report.stderr,
        exit_code: if report.declined { 1 } else { code },
    }
}

fn direct_memory_capabilities(fs: &dyn FuseFileSystem, path: &str, budget: &ExecutionBudget) -> bool {
    path != "/dev"
        && !path.starts_with("/dev/")
        && normalize_posix_path(path) == path
        && path.split('/').all(|part| part.len() <= 255)
        && path.match_indices('/').all(|(end, _)| {
            match fs.lstat(if end == 0 { "/" } else { &path[..end] }) {
                Ok(st) => st.kind == VfsEntryKind::Directory && st.mode & 0o100 != 0,
                Err(e) => e.starts_with("ENOENT:"),
            }
        })
}

mod mv;
use mv::cmd_mv;

fn cmd_touch(
    args: &[String],
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut no_create = false;
    let mut follow = true;
    let mut only_atime = false;
    let mut only_mtime = false;
    let mut has_r = false;
    let mut has_d = false;
    let mut has_t = false;
    let mut ref_file: Option<String> = None;
    let mut ref_mtime: Option<f64> = None;
    let mut ref_atime: Option<f64> = None;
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
        if (a == "-r" || a == "--reference") && i + 1 < args.len() {
            has_r = true;
            ref_file = Some(args[i + 1].clone());
            i += 2;
            continue;
        }
        if let Some(rf) = a.strip_prefix("--reference=") {
            has_r = true;
            ref_file = Some(rf.to_string());
            i += 1;
            continue;
        }
        if (a == "-d" || a == "--date") && i + 1 < args.len() {
            has_d = true;
            let Some(ts) = parse_touch_date_checked(&args[i + 1]) else {
                return err_out(
                    &format!("touch: unsupported or invalid date: {}\n", args[i + 1]),
                    1,
                );
            };
            ref_mtime = Some(ts);
            ref_atime = Some(ts);
            i += 2;
            continue;
        }
        if let Some(ds) = a.strip_prefix("--date=") {
            has_d = true;
            let Some(ts) = parse_touch_date_checked(ds) else {
                return err_out(&format!("touch: unsupported or invalid date: {ds}\n"), 1);
            };
            ref_mtime = Some(ts);
            ref_atime = Some(ts);
            i += 1;
            continue;
        }
        if a == "-t" && i + 1 < args.len() {
            has_t = true;
            let Some(ts) = parse_touch_stamp_checked(&args[i + 1]) else {
                return err_out(
                    &format!("touch: invalid date format '{}'\n", args[i + 1]),
                    1,
                );
            };
            ref_mtime = Some(ts as f64);
            ref_atime = Some(ts as f64);
            i += 2;
            continue;
        }
        if a == "--time" || a.starts_with("--time=") {
            let val = if a == "--time" {
                if i + 1 >= args.len() {
                    return err_out("touch: option '--time' requires an argument\n", 2);
                }
                i += 1;
                args[i].as_str()
            } else {
                &a["--time=".len()..]
            };
            match val {
                "atime" | "access" | "use" => only_atime = true,
                "mtime" | "modify" => only_mtime = true,
                _ => {
                    return err_out(
                        &format!("touch: invalid argument '{val}' for '--time'\n"),
                        2,
                    );
                }
            }
            i += 1;
            continue;
        }
        if a == "--no-create" {
            no_create = true;
            i += 1;
            continue;
        }
        if a == "--no-dereference" {
            follow = false;
            i += 1;
            continue;
        }
        if a.starts_with("--") {
            return err_out(&format!("touch: unrecognized option '{a}'\n"), 2);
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
                        has_d = true;
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
                            rest
                        } else if i + 1 < args.len() {
                            i += 1;
                            args[i].clone()
                        } else {
                            return err_out("touch: option requires an argument -- 'd'\n", 2);
                        };
                        let Some(ts) = parse_touch_date_checked(&val) else {
                            return err_out(
                                &format!("touch: unsupported or invalid date: {val}\n"),
                                1,
                            );
                        };
                        ref_mtime = Some(ts);
                        ref_atime = Some(ts);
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
                        let Some(ts) = parse_touch_stamp_checked(&val) else {
                            return err_out(&format!("touch: invalid date format '{val}'\n"), 1);
                        };
                        ref_mtime = Some(ts as f64);
                        ref_atime = Some(ts as f64);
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
    if has_t && (has_d || has_r) {
        return err_out("touch: cannot specify times from more than one source\n", 1);
    }
    let mut reference_ns = (None, None);
    if let Some(ref rf) = ref_file {
        let rp = match command_operand(cwd, rf) {
            Ok(p) => p,
            Err(e) => return err_out(&format!("touch: {e}\n"), 1),
        };
        let syscall = if follow { "stat" } else { "lstat" };
        match operand_stat(fs, budget, &rp, follow) {
            Ok(st) => {
                if !has_d && !has_t {
                    ref_mtime = Some(st.metadata.mtime_ms);
                    ref_atime = Some(st.metadata.atime_ms);
                    reference_ns = (st.atime_ns, st.mtime_ns);
                }
            }
            Err(e) => {
                return err_out(&format!("touch: {}\n", copy_error(&e, syscall, &rp)), 1);
            }
        }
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
    let now = crate::vfs::now_ms();
    let syscall = if follow { "stat" } else { "lstat" };
    let touch = |operand: &str| -> Result<(), String> {
        let path = command_operand(cwd, operand)?;
        let mut options = budget.fuse_path_options(&path)?;
        options.follow_final = follow;
        let changes = FuseAttributes {
            atime_ns: touch_a.then(|| reference_ns.0.unwrap_or_else(|| (ref_atime.unwrap_or(now) * 1_000_000.0).round() as i128)),
            mtime_ns: touch_m.then(|| reference_ns.1.unwrap_or_else(|| (ref_mtime.unwrap_or(now) * 1_000_000.0).round() as i128)),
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
            Err(error) if error.starts_with("ENOENT:") => {
                let mut file = run_fuse_future(open_fuse_output(fs, &stream_string_to_bytes(&path), &OpenFuseOutputOptions {
                    resolution: options.clone(),
                    flag: if follow { FuseCreateFlag::Append } else { FuseCreateFlag::WriteExclusive },
                    mode: 0o666 & !umask_val,
                    ..Default::default()
                })).map_err(|error| copy_error(&error, "writeFile", &path))?;
                let result = if file.creation == FuseCreation::Created && !has_r && !has_t && !has_d {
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

fn parse_touch_stamp_checked(s: &str) -> Option<u64> {
    let trimmed = s.trim();
    let (main_part, sec_frac) = match trimmed.split_once('.') {
        Some((m, f)) => {
            if f.len() != 2 || !f.chars().all(|c| c.is_ascii_digit()) {
                return None;
            }
            (m, f)
        }
        None => (trimmed, ""),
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
        (1970, main_part)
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
    let secs = days * 86400 + hh * 3600 + mm * 60 + ss;
    Some(secs.max(0) as u64 * 1000)
}

fn parse_touch_date_checked(s: &str) -> Option<f64> {
    let trimmed = s.trim();
    if trimmed.starts_with('@') {
        let (seconds, nanos) = super::coreutils::parse_epoch_ns(trimmed)?;
        return Some(
            (i128::from(seconds) * 1_000_000_000 + i128::from(nanos)) as f64 / 1_000_000.0,
        );
    }
    if let Some(st) = parse_touch_stamp_checked(trimmed) {
        return Some(st as f64);
    }
    let digits: Vec<u64> = trimmed
        .split(|c: char| !c.is_ascii_digit())
        .filter(|p| !p.is_empty())
        .filter_map(|p| p.parse::<u64>().ok())
        .collect();
    if digits.len() >= 3 && digits[0] >= 1970 {
        let y = digits[0] as i64;
        let m = digits.get(1).copied().unwrap_or(1).clamp(1, 12) as i64;
        let d = digits.get(2).copied().unwrap_or(1).clamp(1, 31) as i64;
        let hh = digits.get(3).copied().unwrap_or(0).clamp(0, 23) as i64;
        let mm = digits.get(4).copied().unwrap_or(0).clamp(0, 59) as i64;
        let ss = digits.get(5).copied().unwrap_or(0).clamp(0, 59) as i64;
        let days = civil_to_epoch_days(y, m, d);
        let secs = days * 86400 + hh * 3600 + mm * 60 + ss;
        return Some(secs.max(0) as f64 * 1000.0);
    }
    None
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
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut code = 0;
    let mut declined = false;
    let mut answers = PromptAnswers::new(stdin);

    for src_op in &eff_operands[..eff_operands.len() - 1] {
        let destination = destination_for(src_op);
        let display = if directory { child_disp_path(last_op, &basename_posix_path(src_op)) } else { last_op.clone() };
        let result = with_publication_target(fs, budget, &destination, false, |target, controls| {
            let old = target.entry.as_ref();
            let replace = old.is_some() && (force || interactive || backup_mode != BackupMode::None);
            let source_path = if !symbolic || replace {
                command_operand(cwd, src_op)?
            } else if relative && src_op.is_empty() { cwd.to_owned() } else { absolute_operand(cwd, src_op) };
            let source = if !symbolic {
                Some(resolve_operand(fs, budget, &source_path, logical)?)
            } else { None };
            let mut source = source;
            let action = (|| {
                if let Some(existing) = old {
                    if !replace { return Err(format!("EEXIST: file already exists, link '{source_path}' -> '{destination}'")); }
                    if existing.stat.metadata.kind == VfsEntryKind::Directory { return Err(format!("EISDIR: illegal operation on a directory '{destination}'")); }
                    if source_path == destination || source.as_ref().is_some_and(|e| e.canonical_path == target.canonical_path) {
                        return Err(format!("EEXIST: source and destination are the same file '{destination}'"));
                    }
                    if interactive {
                        stderr.push_str(&format!("ln: replace {}? ", display_operand(&display)));
                        if !answers.yes(true)? { declined = true; return Ok(()); }
                    }
                }
                let stored = if relative {
                    let canonical = canonicalize_posix_path(&source_path, 'm', false, fs, budget)?;
                    relative_posix_path(&crate::vfs::dirname_posix_path(&bytes_to_stream_string(&target.canonical_path)), &canonical)
                } else { src_op.clone() };
                let backup = if replace && backup_mode != BackupMode::None {
                    Some(backup_path(&destination, backup_mode, backup_suffix, fs, budget)?.0)
                } else { None };
                let write = |backup: Option<&FusePublicationTarget<'_>>| -> Result<(), String> {
                    let expected = expected_revision(old)?;
                    if let Some(b) = backup {
                        if b.canonical_path == target.canonical_path || source.as_ref().is_some_and(|src| src.canonical_path == b.canonical_path) {
                            return Err("EINVAL: backup would overwrite source or destination".into());
                        }
                        if let (Some(src), Some(other)) = (source.as_ref(), b.entry.as_ref())
                            && fs.same_inode(src.entry.ino, other.ino, controls)? != Some(false) {
                            return Err("EINVAL: backup would overwrite source".into());
                        }
                    }
                    if symbolic {
                        let text = stream_string_to_bytes(&stored);
                        let created = if replace {
                            let backup = backup.map(|b| Ok::<_,String>(FusePublicationBackup {
                                mutation: FuseMutationOptions { operation: controls.clone(), ancestors: &b.ancestors, ..Default::default() },
                                parent: b.parent, name: b.name.clone(), expected: expected_revision(b.entry.as_ref())?,
                            })).transpose()?;
                            run_fuse_future(fs.publish_symlink(target.parent, &target.name, &text, &FusePublicationOptions {
                                mutation: FuseMutationOptions { operation: controls.clone(), ancestors: &target.ancestors, ..Default::default() },
                                expected, backup, ..Default::default()
                            }))?
                        } else {
                            run_fuse_future(fs.symlink(target.parent, &target.name, &text, &FuseMutationOptions { operation: controls.clone(), ..Default::default() }))?
                        };
                        return fs.forget(created.ino, 1);
                    }
                    let source = &source.as_ref().unwrap().entry;
                    if let Some(b) = backup {
                        rename_observed(fs, controls, target, expected.clone().unwrap(), b, expected_revision(b.entry.as_ref())?, false)?;
                    }
                    let result = run_fuse_future(fs.link(source.ino, target.parent, &target.name, &FuseLinkOptions {
                        mutation: FuseMutationOptions { operation: controls.clone(), ancestors: if replace { &target.ancestors } else { &[] }, ..Default::default() },
                        expected: if backup.is_some() { FuseExpected::Absent } else { expected.map_or(FuseExpected::Absent, FuseExpected::Revision) },
                    }));
                    match result {
                        Ok(entry) => fs.forget(entry.ino, 1),
                        Err(error) => {
                            if let Some(b) = backup {
                                let moved = fs.getattr(old.unwrap().ino, None, controls)?.revision.ok_or("ENOTSUP: backup lacks a conditional revision")?;
                                return combine_cleanup(Err(error), rename_observed(fs, controls, b, moved, target, None, true));
                            }
                            Err(hard_link_error(&error, &source_path, &destination))
                        }
                    }
                };
                if let Some(backup) = backup { with_publication_target(fs, budget, &backup, false, |b,_| write(Some(b)))?; }
                else { write(None)?; }
                if verbose {
                    stdout.push_str(&format!("{} {} {}\n", display_operand(&display), if symbolic { "->" } else { "=>" }, display_operand(&stored)));
                }
                Ok(())
            })();
            combine_cleanup(action, source.as_mut().map_or(Ok(()), |entry| entry.forget()))
        });
        if let Err(error) = result {
            code = 1;
            stderr.push_str(&format!("ln: {error}\n"));
        }
    }
    BuiltinOutcome {
        stdout,
        stderr,
        exit_code: if declined { 1 } else { code },
    }
}
fn cmd_readlink(args: &[String], cwd: &str, fs: &dyn FuseFileSystem, budget: &ExecutionBudget) -> BuiltinOutcome {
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
            "--canonicalize-existing" => mode = 'e',
            "--canonicalize-missing" => mode = 'm',
            "--no-newline" => no_newline = true,
            "--zero" => zero = true,
            "--verbose" => verbose_mode = "verbose",
            "--quiet" | "--silent" => verbose_mode = "quiet",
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
                            return err_out(&format!("readlink: invalid option -- '{ch}'\n"), 2);
                        }
                    }
                }
            }
            s if s.starts_with("--") => {
                return err_out(&format!("readlink: unrecognized option '{s}'\n"), 2);
            }
            _ => targets.push(a.clone()),
        }
    }
    if targets.is_empty() {
        return err_out("readlink: missing operand\n", 2);
    }
    let mut out = String::new();
    let mut err_buf = String::new();
    if no_newline && targets.len() > 1 && verbose_mode != "quiet" {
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
                    if verbose_mode == "verbose" {
                        err_buf.push_str(&format!("readlink: {e}\n"));
                    }
                    exit_code = 1;
                }
            }
        } else {
            let raw = if target.starts_with('/') {
                target.clone()
            } else {
                format!("{}/{target}", cwd.trim_end_matches('/'))
            };
            match canonicalize_posix_path(&raw, mode, false, fs, budget) {
                Ok(resolved) => {
                    out.push_str(&resolved);
                    out.push_str(term);
                }
                Err(msg) => {
                    if verbose_mode == "verbose" {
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
    no_symlinks: bool,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<String, String> {
    if no_symlinks {
        let lexical = normalize_posix_path(raw);
        if mode == 'e' {
            if !optional_operand_stat(fs, budget, &lexical, true)?.is_some() {
                return Err(format!(
                    "ENOENT: no such file or directory, stat '{lexical}'"
                ));
            }
            let segs: Vec<&str> = lexical.split('/').filter(|s| !s.is_empty()).collect();
            let mut prefix = String::new();
            for seg in segs.iter().take(segs.len().saturating_sub(1)) {
                prefix.push('/');
                prefix.push_str(seg);
                if !optional_operand_stat(fs, budget, &prefix, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                    return Err(format!("ENOTDIR: not a directory, stat '{lexical}'"));
                }
            }
        } else if mode != 'm' {
            let parent = crate::vfs::dirname_posix_path(&lexical);
            if !optional_operand_stat(fs, budget, &parent, true)?.is_some() {
                return Err(format!(
                    "ENOENT: no such file or directory, stat '{parent}'"
                ));
            }
            if !optional_operand_stat(fs, budget, &parent, true)?.is_some_and(|stat| stat.metadata.kind == VfsEntryKind::Directory) {
                return Err(format!("ENOTDIR: not a directory, stat '{parent}'"));
            }
        }
        return Ok(lexical);
    }

    enum Pending {
        Component(String),
        EndLink(String),
    }
    let mut expanding = std::collections::BTreeSet::new();
    let mut queue: VecDeque<Pending> = raw
        .split('/')
        .filter(|s| !s.is_empty())
        .map(|s| Pending::Component(s.to_string()))
        .collect();
    let mut cur = String::from("/");
    let mut hops = 0usize;
    while let Some(item) = queue.pop_front() {
        let part = match item {
            Pending::Component(part) => part,
            Pending::EndLink(path) => {
                expanding.remove(&path);
                continue;
            }
        };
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
        if let Ok(link_t) = read_link_operand(fs, budget, &next) {
            if mode == 'm' {
                if !expanding.insert(next.clone()) {
                    cur = next;
                    continue;
                }
                queue.push_front(Pending::EndLink(next));
            }
            hops += 1;
            if hops > 40 {
                return Err(format!(
                    "ELOOP: too many symbolic links encountered '{raw}'"
                ));
            }
            if link_t.starts_with('/') {
                cur = "/".to_string();
            }
            for seg in link_t.split('/').filter(|s| !s.is_empty()).rev() {
                queue.push_front(Pending::Component(seg.to_string()));
            }
            continue;
        }
        if !queue.is_empty() {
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
            return Ok(lexical);
        }
        let next_raw = if raw != "/" && raw.ends_with('/') && lexical != "/" {
            format!("{lexical}/")
        } else {
            lexical
        };
        return canonicalize_posix_path(&next_raw, mode, false, fs, budget);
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
        } else if let Some(r) = a.strip_prefix("--relative-to=") {
            rel_to = Some(r.to_string());
            i += 1;
        } else if a == "--relative-to" {
            if i + 1 >= args.len() {
                return err_out("realpath: option '--relative-to' requires an argument\n", 2);
            }
            rel_to = Some(args[i + 1].clone());
            i += 2;
        } else if let Some(r) = a.strip_prefix("--relative-base=") {
            rel_base = Some(r.to_string());
            i += 1;
        } else if a == "--relative-base" {
            if i + 1 >= args.len() {
                return err_out(
                    "realpath: option '--relative-base' requires an argument\n",
                    2,
                );
            }
            rel_base = Some(args[i + 1].clone());
            i += 2;
        } else if a == "--canonicalize" {
            mode = 'E';
            i += 1;
        } else if a == "--canonicalize-existing" {
            mode = 'e';
            i += 1;
        } else if a == "--canonicalize-missing" {
            mode = 'm';
            i += 1;
        } else if a == "--strip" || a == "--no-symlinks" {
            no_symlinks = true;
            i += 1;
        } else if a == "--physical" {
            no_symlinks = false;
            logical = false;
            i += 1;
        } else if a == "--logical" {
            logical = true;
            i += 1;
        } else if a == "--quiet" {
            quiet = true;
            i += 1;
        } else if a == "--zero" {
            zero = true;
            i += 1;
        } else if a.starts_with('-') && !a.starts_with("--") && a.len() > 1 {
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
                    _ => return err_out(&format!("realpath: invalid option -- '{ch}'\n"), 2),
                }
            }
            i += 1;
        } else if a.starts_with("--") {
            return err_out(&format!("realpath: unrecognized option '{a}'\n"), 2);
        } else {
            targets.push(a.clone());
            i += 1;
        }
    }
    if targets.is_empty() {
        return err_out("realpath: missing operand\n", 2);
    }
    let raw_for = |op: &str| {
        if op.starts_with('/') {
            op.to_string()
        } else {
            format!("{}/{op}", cwd.trim_end_matches('/'))
        }
    };
    let base_operand = rel_base.as_deref();
    let to_operand = rel_to.as_deref().or(base_operand);
    let base_resolved = match base_operand {
        Some(b) => match canonicalize_realpath_operand(&raw_for(b), mode, no_symlinks, logical, fs, budget)
        {
            Ok(r) => Some(r),
            Err(msg) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: if quiet {
                        String::new()
                    } else {
                        format!("realpath: {msg}\n")
                    },
                    exit_code: 1,
                };
            }
        },
        None => None,
    };
    let to_resolved = match to_operand {
        Some(t) => match canonicalize_realpath_operand(&raw_for(t), mode, no_symlinks, logical, fs, budget)
        {
            Ok(r) => Some(r),
            Err(msg) => {
                return BuiltinOutcome {
                    stdout: String::new(),
                    stderr: if quiet {
                        String::new()
                    } else {
                        format!("realpath: {msg}\n")
                    },
                    exit_code: 1,
                };
            }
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

fn format_perm_9(perm: u32) -> String {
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
        Children {
            directory: ResolvedFusePath<'a>,
            display: String,
            names: std::vec::IntoIter<FuseDirectoryEntry>,
            deferred: Option<(u32, u32)>,
        },
    }
    let mut result = ok_out("");
    let mut change = |entry: &ResolvedFusePath<'_>, display: &str, old: u32, new: u32| -> Result<(), String> {
        let options = budget.fuse_path_options(&absolute_operand(cwd, display))?;
        run_fuse_future(fs.setattr(entry.entry.ino, &FuseAttributes { mode: Some(new), ..Default::default() }, None,
            &FuseSetattrOptions { mutation: FuseMutationOptions { operation: options.operation, ..Default::default() }, ..Default::default() }))?;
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
        Ok(())
    };
    for operand in targets_slice {
        let path = absolute_operand(cwd, operand);
        let mut pending = Vec::new();
        match resolve_operand(fs, budget, &path, true) {
            Ok(entry) => pending.push(Step::Visit(entry, operand.clone())),
            Err(error) => {
                if !silent { result.stderr.push_str(&format!("chmod: {}\n", copy_error(&error, "stat", &path))); }
                result.exit_code = 1;
                continue;
            }
        }
        while let Some(step) = pending.pop() {
            let visit = (|| -> Result<(), String> {
                match step {
                    Step::Visit(mut entry, display) => {
                        let directory = entry.entry.stat.metadata.kind == VfsEntryKind::Directory;
                        if recursive && preserve_root && directory && entry.entry.ino == fs.root() {
                            return combine_cleanup(Err(format!("EBUSY: refusing recursive mode changes at virtual root, chmod '{display}'")), entry.forget());
                        }
                        let old = entry.entry.stat.metadata.mode & 0o7777;
                        let prepared = (|| {
                            let new = match ref_mode {
                                Some(mode) => mode,
                                None => eval_chmod_mode_checked(&mode_str, old, directory, Some(umask_val))?.0,
                            };
                            let defer = recursive && directory && old & 0o777 & !new != 0;
                            if !defer { change(&entry, &display, old, new)?; }
                            if !recursive || !directory { return Ok(None); }
                            let mut resolution = budget.fuse_path_options(&absolute_operand(cwd, &display))?;
                            resolution.root = Some(entry.entry.ino);
                            let names = read_fuse_directory(fs, b".", &FuseReadDirectoryOptions {
                                resolution, max_entries: Some(budget.limits.max_memory_bytes / std::mem::size_of::<FuseDirectoryEntry>()),
                                max_bytes: Some(budget.limits.max_memory_bytes),
                            })?;
                            Ok(Some((names, defer.then_some((old, new)))))
                        })();
                        match prepared {
                            Ok(Some((names, deferred))) => pending.push(Step::Children { directory: entry, display, names: names.into_iter(), deferred }),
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
                            if child_entry.entry.stat.metadata.kind == VfsEntryKind::Symlink {
                                child_entry.forget()?;
                            } else { pending.push(Step::Visit(child_entry, child)); }
                        } else {
                            let updated = deferred.map_or(Ok(()), |(old,new)| change(&directory, &display, old, new));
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

fn format_iso_stat_timestamp(ms: f64) -> Option<String> {
    let (secs, nanos) = calendar_instant(ms, true)?;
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

fn format_epoch_stat(ms: f64, precision: usize) -> String {
    let (mut seconds, frac) = stat_seconds(ms);
    let count = frac.len().min(precision).min(9);
    let fraction = &frac[..count];
    if ms < 0.0 && fraction.bytes().all(|b| b == b'0') {
        seconds = (ms / 1000.0).floor().abs().to_string();
    }
    let sign = if ms < 0.0 { "-" } else { "" };
    if precision == 0 {
        format!("{sign}{seconds}")
    } else {
        format!("{sign}{seconds}.{fraction:0<precision$}")
    }
}

fn quote_stat_name(text: &str, style: Option<&str>) -> String {
    if style == Some("literal") {
        text.to_string()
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
        } else if a == "--dereference" {
            deref = true;
        } else if a == "--file-system" {
            filesystem = true;
        } else if matches!(a, "--cached=never" | "--cached=always" | "--cached=default") {
            continue;
        } else if a == "--terse" {
            terse = true;
        } else if a.starts_with("--") {
            let (option, inline) = a.split_once('=').map_or((a, None), |(o, v)| (o, Some(v)));
            if !matches!(option, "--format" | "--printf") {
                return err_out(&format!("stat: unrecognized option '{a}'\n"), 1);
            }
            let Some(value) = inline.or_else(|| operands.next()) else {
                return err_out(&format!("stat: missing format for '{a}'\n"), 1);
            };
            fmt_spec = Some(value);
            is_printf = option == "--printf";
            is_bsd = false;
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
                                && !v.starts_with("--format=")
                                && !v.starts_with("--printf=")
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
    let mut out = Vec::new();
    let mut stderr = String::new();
    let mut code = 0;

    'operand: for t in targets {
        let path = absolute_operand(cwd, &t);
        let follow = deref || filesystem;
        let syscall = if follow { "stat" } else { "lstat" };
        match display_metadata(fs, budget, &path, follow) {
            Ok((p, st)) => {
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
                    if bytes[idx] != b'%' {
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
                        if ch != '%' && !ch.is_ascii_alphabetic() {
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
                        break Some(format!(
                            "ENOTSUP: unsupported filesystem stat format: %{dir_code}"
                        ));
                    }
                    let val_text = match dir_code {
                        "X" | "Y" | "Z" | "W" | "x" | "y" | "z" | "w" => {
                            let ms = match dir_code {
                                "X" | "x" => Some(st.atime_ms),
                                "Y" | "y" => Some(st.mtime_ms),
                                "Z" | "z" => st.ctime_ms,
                                _ => st.birthtime_ms,
                            };
                            match ms {
                                Some(ms) if epoch_code => {
                                    numeric = true;
                                    format_epoch_stat(ms, precision.unwrap_or(0))
                                }
                                Some(ms) => match format_iso_stat_timestamp(ms) {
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
                                read_link_operand(fs, budget, &p).unwrap_or_default()
                            } else {
                                String::new()
                            }
                        }
                        "n" => t.clone(),
                        "N" => {
                            if st.kind == VfsEntryKind::Symlink
                                && let Ok(lt) = read_link_operand(fs, budget, &p)
                            {
                                link_text = Some(quote_stat_name(&lt, quoting_style));
                            }
                            quote_stat_name(&t, quoting_style)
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
                                    | EntryIdentity::Host { dev, .. } => *dev,
                                    _ => 0,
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
                        other => break Some(format!("ENOTSUP: unsupported stat format: %{other}")),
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
    let digits = value.bytes().take_while(u8::is_ascii_digit).count();
    let suffix = &value[digits..];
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
    let significant = value[..digits].trim_start_matches('0');
    if significant.len() > 16 {
        return Err(format!("block size exceeds safe integer range '{value}'"));
    }
    let multiplier = if digits == 0 {
        1
    } else {
        significant.parse().unwrap_or(0)
    };
    let unit = if multiplier == 0 {
        Some(0)
    } else {
        base.checked_pow(power)
            .and_then(|n| n.checked_mul(multiplier))
    };
    let Some(unit) = unit.filter(|n| (*n > 0 || allow_zero) && *n <= DU_MAX_SAFE_INTEGER) else {
        return Err(format!("invalid or unsafe block size '{value}'"));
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
    let mut max_depth: Option<usize> = None;
    let mut format = None;
    let mut threshold: Option<i64> = None;
    let mut excludes: Vec<String> = Vec::new();
    let mut exclude_files: Vec<String> = Vec::new();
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
                rest.split_once('=')
                    .map_or((rest, None), |(f, v)| (f, Some(v)))
            } else {
                let (flag, after) = rest.split_at(rest.chars().next().unwrap().len_utf8());
                rest = after;
                (flag, None)
            };
            let takes_value = if long {
                matches!(
                    flag,
                    "block-size" | "max-depth" | "exclude" | "exclude-from" | "threshold"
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
                            Ok(DuFormat::Blocks(n, _)) if n != 0 || !v.starts_with('-') => {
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
                    "exclude" => excludes.push(v.into()),
                    "X" | "exclude-from" => exclude_files.push(v.into()),
                    _ => {
                        let Some(n) = v.parse::<u64>().ok().filter(|n| {
                            *n <= DU_MAX_SAFE_INTEGER && v.bytes().all(|c| c.is_ascii_digit())
                        }) else {
                            return err_out(&format!("du: invalid maximum depth '{v}'\n"), 1);
                        };
                        max_depth = Some(usize::try_from(n).unwrap_or(usize::MAX));
                    }
                }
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
            "  -D, -H, --dereference-args follow operand symlinks\n",
            "  -L, --dereference         follow all symlinks\n",
            "  -P, --no-dereference      count symlinks themselves (default)\n",
            "  -S, --separate-dirs       omit subdirectory usage from directory rows\n",
            "  -t, --threshold=SIZE      report sizes >= SIZE, or <= abs(negative SIZE)\n",
            "  -x, --one-file-system     skip directories on other devices\n",
            "No mutation calls by this command; content reads only for exclusion files.\n",
            "Incomplete totals are suppressed. Unknown identities count independently.\n",
            "Traversal and output limits apply; adapters may have their own side effects.\n",
        ));
    }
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
        let bytes = match collect_operand(fs, budget, &p) {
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
        .map(|s| du_exclude::Pattern::new(&crate::vfs::host_text(s)))
        .collect();
    if targets.is_empty() {
        targets.push(".".to_string());
    }
    let eff_depth = if summary_only { Some(0) } else { max_depth };
    let term = if null_output { "\0" } else { "\n" };

    let emit_line = |amt: u64, disp: &str, out: &mut String| {
        if let Some(th) = threshold {
            let signed = amt as i64;
            if th >= 0 {
                if signed < th {
                    return;
                }
            } else if signed > -th {
                return;
            }
        }
        let val = if inodes {
            amt.to_string()
        } else {
            format_du_amount(amt, &format)
        };
        out.push_str(&format!("{val}\t{disp}{term}"));
    };

    // Size and identity come from metadata. Looking up an inode must never read a file's contents.
    enum Visit {
        Entry(String, String),
        Finish(String, Option<crate::vfs::EntryIdentity>),
    }
    let mut out = String::new();
    let mut stderr = String::new();
    let mut seen = std::collections::BTreeSet::new();
    let mut total = Some(0u64);
    const MAX_AMOUNT: u64 = (1 << 53) - 1;
    let add = |amount: &mut Option<u64>, child: Option<u64>, disp: &str, errors: &mut String| {
        *amount = match (*amount, child) {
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
    for operand in targets {
        if operand.is_empty() {
            stderr.push_str("du: invalid zero-length file name\n");
            total = None;
            continue;
        }
        let mut pending = vec![Visit::Entry(absolute_operand(cwd, &operand), operand)];
        let mut ancestors = std::collections::BTreeSet::new();
        let mut dirs: Vec<(Option<u64>, Option<u64>)> = Vec::new(); // recursive total and direct children
        let mut root_device = None;
        while let Some(visit) = pending.pop() {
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
                        let units: Vec<_> = crate::vfs::host_text(&disp).encode_utf16().collect();
                        if excludes.iter().any(|pat| pat.matches(&units)) {
                            continue;
                        }
                    }
                    let depth = dirs.len();
                    let inspect = |follow, syscall| {
                        display_metadata(fs, budget, &full, follow)
                            .map_err(|e| copy_error(&e, syscall, &full))
                    };
                    let stat = inspect(false, "lstat").and_then(|entry| {
                        if entry.1.kind == crate::vfs::VfsEntryKind::Symlink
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
                    let (resolved, stat) = match stat {
                        Ok(s) => s,
                        Err(err) => {
                            failure(err.split_once(": ").map_or(err.as_str(), |(_, msg)| msg));
                            if let Some((amount, own)) = dirs.last_mut() {
                                *amount = None;
                                *own = None;
                            }
                            total = None;
                            continue;
                        }
                    };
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
                                *amount = None;
                            }
                            total = None;
                            continue;
                        };
                        if !root.same_filesystem(device) {
                            continue;
                        }
                    }
                    if is_dir
                        && stat
                            .identity
                            .as_ref()
                            .is_some_and(|id| ancestors.contains(id))
                    {
                        failure("directory cycle detected");
                        if let Some((amount, own)) = dirs.last_mut() {
                            *amount = None;
                            *own = None;
                        }
                        total = None;
                        continue;
                    }
                    let bytes = if inodes {
                        Some(1)
                    } else if apparent {
                        Some(if is_dir { 0 } else { stat.size })
                    } else {
                        stat.allocated_bytes
                    };
                    let amount = bytes.filter(|v| *v <= MAX_AMOUNT);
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
                    if !count_links
                        && let Some(id) = &stat.identity
                        && !seen.insert(id.clone())
                    {
                        if amount.is_none() {
                            if let Some((amount, own)) = dirs.last_mut() {
                                *amount = None;
                                *own = None;
                            }
                            total = None;
                        }
                        continue;
                    }
                    if is_dir {
                        let listing = directory_entries(fs, budget, &full)
                            .map(|entries| entries.into_iter().map(|entry| bytes_to_stream_string(&entry.name)).collect::<Vec<_>>())
                            .map_err(|e| copy_error(&e, "readdir", &full))
                            .and_then(|mut names| {
                                names.sort_unstable_by(|a, b| {
                                    crate::vfs::host_text(a)
                                        .encode_utf16()
                                        .cmp(crate::vfs::host_text(b).encode_utf16())
                                });
                                if names.iter().any(|n| {
                                    matches!(n.as_str(), "" | "." | "..")
                                        || n.contains(['/', '\\', '\0'])
                                }) || names.windows(2).any(|pair| pair[0] == pair[1])
                                {
                                    return Err("invalid or duplicate directory entry name".into());
                                }
                                Ok(names)
                            });
                        match listing {
                            Ok(names) => {
                                if let Some(id) = &stat.identity {
                                    ancestors.insert(id.clone());
                                }
                                pending.push(Visit::Finish(disp.clone(), stat.identity));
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
                                    *amount = None;
                                }
                                total = None;
                                continue;
                            }
                        }
                    }
                    (disp, amount, amount, false)
                }
            };
            let depth = dirs.len();
            if (depth == 0 || (eff_depth.is_none_or(|d| depth <= d) && (is_dir || all)))
                && let Some(n) = if separate { own } else { amount }
            {
                emit_line(n, &disp, &mut out);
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
    if show_total && let Some(total) = total {
        emit_line(total, "total", &mut out);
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

fn compute_df_vfs_usage(
    root_path: &str,
    mount_targets: &[&str],
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> (u64, u64) {
    let mut used_bytes: u64 = 4096;
    let mut used_inodes: u64 = 1;
    let mut queue = std::collections::VecDeque::new();
    queue.push_back(root_path.to_string());
    while let Some(cur) = queue.pop_front() {
        let mut entries = directory_entries(fs, budget, &cur).unwrap_or_default();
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
            used_inodes += 1;
            if let Ok(entry) = operand_stat(fs, budget, &child, false) {
                let st = entry.metadata;
                if st.kind == VfsEntryKind::Directory {
                    used_bytes += 4096;
                    queue.push_back(child);
                } else {
                    used_bytes += st.size;
                }
            }
        }
    }
    (used_bytes, used_inodes)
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
    let (root_used_b, root_used_i) = compute_df_vfs_usage("/", &mount_targets, fs, budget);
    let (tmp_used_b, tmp_used_i) = compute_df_vfs_usage("/tmp", &mount_targets, fs, budget);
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
            i += 1;
        } else if a == "--" {
            ended = true;
            i += 1;
        } else if a == "--directory" {
            is_dir = true;
            i += 1;
        } else if a == "--dry-run" {
            dry_run = true;
            i += 1;
        } else if a == "--quiet" {
            quiet = true;
            i += 1;
        } else if a == "--tmpdir" {
            use_tmpdir = true;
            tmpdir = Some(String::new());
            i += 1;
        } else if let Some(p) = a.strip_prefix("--tmpdir=") {
            use_tmpdir = true;
            tmpdir = Some(p.to_string());
            i += 1;
        } else if let Some(sf) = a.strip_prefix("--suffix=") {
            suffix = Some(sf.to_string());
            i += 1;
        } else if a == "--suffix" {
            if i + 1 >= args.len() {
                return err_out("mktemp: option '--suffix' requires an argument\n", 1);
            }
            suffix = Some(args[i + 1].clone());
            i += 2;
        } else if !a.starts_with("--") {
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
        } else {
            return err_out(&format!("mktemp: unrecognized option '{a}'\n"), 1);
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
                run_fuse_future(mkdir_fuse_path(fs, &stream_string_to_bytes(&path), &FuseMkdirPathOptions {
                    resolution: options, mode: Some(mode), recursive: false,
                })).map(|_| ())
            } else {
                let mut opened = run_fuse_future(open_fuse_output(fs, &stream_string_to_bytes(&path), &OpenFuseOutputOptions {
                    resolution: options, mode, flag: FuseCreateFlag::WriteExclusive, ..Default::default()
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
            if let Err(e) = run_fuse_future(mkdir_fuse_path(fs, b"/tmp", &FuseMkdirPathOptions {resolution, mode: Some(0o777),recursive: false}))
                && !e.starts_with("EEXIST:")
            {
                return failed(&e);
            }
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

fn tree_matches_pattern(pat: &str, name: &str) -> bool {
    pat.split('|')
        .any(|alt| crate::shell::expand::glob_match(alt, name))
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

#[derive(Clone)]
struct TreeEntry {
    path: String,
    display: String,
    name: String,
    is_symlink: bool,
    is_dir: bool,
    target: Option<String>,
    cycle: bool,
    limited: Option<String>,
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
    let is_dir = operand_stat(fs, budget, &path, true).is_ok_and(|e| e.metadata.kind == VfsEntryKind::Directory);
    TreeEntry {
        path,
        display,
        name,
        is_symlink,
        is_dir,
        target,
        cycle: false,
        limited: None,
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
    follow_links: bool,
    dirs_first: bool,
    sort_mode: &str,
    reverse: bool,
    filelimit: Option<usize>,
    include_pats: &[String],
    exclude_pats: &[String],
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Vec<TreeEntry> {
    if !entry.is_dir || (entry.is_symlink && !follow_links) {
        return Vec::new();
    }
    let canon = canonicalize_posix_path(&entry.path, 'e', false, fs, budget)
        .unwrap_or_else(|_| normalize_posix_path(&entry.path));
    let check_set: &[String] = if entry.is_symlink {
        observed_dirs.as_slice()
    } else {
        ancestors
    };
    if check_set.iter().any(|a| a == &canon) {
        entry.cycle = true;
        return Vec::new();
    }
    if follow_links {
        observed_dirs.push(canon);
    }
    if let Some(md) = max_depth
        && depth >= md
    {
        return Vec::new();
    }
    let Ok(listing) = directory_entries(fs, budget, &entry.path) else {
        return Vec::new();
    };
    let mut candidates: Vec<String> = listing
        .into_iter()
        .map(|entry| bytes_to_stream_string(&entry.name))
        .filter(|name| {
            if name == "." || name == ".." {
                return false;
            }
            if !show_all && name.starts_with('.') {
                return false;
            }
            if exclude_pats.iter().any(|p| tree_matches_pattern(p, name)) {
                return false;
            }
            true
        })
        .collect();
    if sort_mode != "none" {
        candidates.sort_by(|a, b| {
            let ord = if sort_mode == "version" {
                tree_version_cmp(a.as_bytes(), b.as_bytes())
            } else {
                a.as_bytes().cmp(b.as_bytes())
            };
            if reverse { ord.reverse() } else { ord }
        });
    }
    let mut children = Vec::new();
    for item_name in candidates {
        let child_path = resolve_posix_path(&entry.path, &item_name);
        let child_disp = format!("{}/{item_name}", entry.display.trim_end_matches('/'));
        let child = inspect_tree_entry(child_path, child_disp, item_name.clone(), fs, budget);
        if dirs_only && !child.is_dir {
            continue;
        }
        let include_dir = (child.is_dir && !child.is_symlink) || (follow_links && child.is_dir);
        if !include_dir
            && !include_pats.is_empty()
            && !include_pats
                .iter()
                .any(|p| tree_matches_pattern(p, &item_name))
        {
            continue;
        }
        children.push(child);
    }
    if let Some(limit) = filelimit
        && limit > 0
        && children.len() > limit
    {
        entry.limited = Some(format!(
            "{} entries exceeds filelimit, not opening dir",
            children.len()
        ));
        return Vec::new();
    }
    if dirs_first {
        children.sort_by(|a, b| b.is_dir.cmp(&a.is_dir));
    }
    children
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
    follow_links: bool,
    full_path: bool,
    indent: bool,
    json_mode: bool,
    dirs_first: bool,
    sort_mode: &str,
    reverse: bool,
    filelimit: Option<usize>,
    utf8: bool,
    include_pats: &[String],
    exclude_pats: &[String],
    fs: &dyn FuseFileSystem,
    dir_count: &mut usize,
    file_count: &mut usize,
    out: &mut String,
    budget: &ExecutionBudget,
) {
    let children = collect_tree_children(
        &mut entry,
        ancestors,
        observed_dirs,
        depth,
        max_depth,
        show_all,
        dirs_only,
        follow_links,
        dirs_first,
        sort_mode,
        reverse,
        filelimit,
        include_pats,
        exclude_pats,
        fs,
        budget,
    );
    if entry.is_dir {
        if depth > 0 || !children.is_empty() || entry.limited.is_some() {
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
    let canon = canonicalize_posix_path(&entry.path, 'e', false, fs, budget)
        .unwrap_or_else(|_| normalize_posix_path(&entry.path));
    let mut next_ancestors = ancestors.to_vec();
    next_ancestors.push(canon);

    if json_mode {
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
        out.push_str(&format!(
            "{{\"type\":\"{type_str}\",\"name\":{}",
            tree_json_escape(shown_name)
        ));
        if let Some(ref lt) = entry.target {
            out.push_str(&format!(",\"target\":{}", tree_json_escape(lt)));
        }
        if entry.cycle {
            out.push_str(",\"contents\":[{\"error\":\"recursive, not followed\"}]");
        } else if let Some(ref lim) = entry.limited {
            out.push_str(&format!(
                ",\"contents\":[{{\"error\":{}}}]",
                tree_json_escape(lim)
            ));
        } else if !children.is_empty() {
            out.push_str(&format!(",\"contents\":[{nl}"));
            let len = children.len();
            for (idx, ch) in children.into_iter().enumerate() {
                if idx > 0 {
                    out.push_str(&format!(",{nl}"));
                }
                visit_tree_entry(
                    ch,
                    &next_ancestors,
                    observed_dirs,
                    "",
                    idx + 1 == len,
                    depth + 1,
                    max_depth,
                    show_all,
                    dirs_only,
                    follow_links,
                    full_path,
                    indent,
                    true,
                    dirs_first,
                    sort_mode,
                    reverse,
                    filelimit,
                    utf8,
                    include_pats,
                    exclude_pats,
                    fs,
                    dir_count,
                    file_count,
                    out,
                    budget,
                );
            }
            out.push_str(&format!("{nl}{}]", pad(depth + 1)));
        }
        out.push('}');
    } else {
        let branch = if indent && depth > 0 {
            let connector = if last {
                if utf8 { "└── " } else { "`-- " }
            } else if utf8 {
                "├── "
            } else {
                "|-- "
            };
            format!("{prefix}{connector}")
        } else {
            String::new()
        };
        let target_str = match entry.target {
            Some(ref lt) => format!(" -> {lt}"),
            None => String::new(),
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
        out.push_str(&format!("{branch}{shown_name}{target_str}{annot_str}\n"));
        let child_prefix = if depth == 0 {
            String::new()
        } else {
            let seg = if last {
                "    "
            } else if utf8 {
                "│   "
            } else {
                "|   "
            };
            format!("{prefix}{seg}")
        };
        let len = children.len();
        for (idx, ch) in children.into_iter().enumerate() {
            visit_tree_entry(
                ch,
                &next_ancestors,
                observed_dirs,
                &child_prefix,
                idx + 1 == len,
                depth + 1,
                max_depth,
                show_all,
                dirs_only,
                follow_links,
                full_path,
                indent,
                false,
                dirs_first,
                sort_mode,
                reverse,
                filelimit,
                utf8,
                include_pats,
                exclude_pats,
                fs,
                dir_count,
                file_count,
                out,
                budget,
            );
        }
    }
}

fn cmd_tree(
    args: &[String],
    cwd: &str,
    env: &std::collections::BTreeMap<String, String>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut json_mode = false;
    let mut show_all = false;
    let mut dirs_only = false;
    let mut follow_links = false;
    let mut full_path = false;
    let mut indent = true;
    let mut report = true;
    let mut reverse = false;
    let mut dirs_first = false;
    let mut sort_mode = "name".to_string();
    let mut filelimit: Option<usize> = None;
    let mut max_depth: Option<usize> = None;
    let mut include_pats: Vec<String> = Vec::new();
    let mut exclude_pats: Vec<String> = Vec::new();
    let mut explicit_charset: Option<String> = None;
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
        if a == "--help" {
            return ok_out(concat!(
                "Usage: tree [-adlfirnJvU] [-L depth] [-P pattern] [-I pattern] [--dirsfirst]\n",
                "            [--sort=name|version|none] [--filelimit=number]\n",
                "            [--charset=ASCII|US-ASCII|UTF-8|UTF8] [--noreport] [--] [path ...]\n",
                "Virtual filesystem tree; no native processes or implicit host access.\n",
                "Default: visible entries, no symlink traversal, C/UTF-8-byte name order,\n",
                "escaped filenames. Branch charset: --charset, TREE_CHARSET, virtual locale,\n",
                "then ASCII; UTF-8 changes branches only. -l follows directory links; ancestor\n",
                "cycles are skipped. -P includes files; -I excludes files and directories.\n",
                "Basename patterns: *, ?, bracket ranges, | alternatives, backslash literals.\n",
                "-J emits JSON; -i removes text branches or JSON formatting whitespace.\n",
                "Unsupported options and path/globstar patterns are rejected before VFS I/O.\n",
            ));
        }
        if a == "--version" {
            return ok_out("tree (virtual-bash bounded profile) 1\n");
        }
        if a == "--noreport" {
            report = false;
            i += 1;
        } else if a == "--dirsfirst" {
            dirs_first = true;
            i += 1;
        } else if let Some(s) = a.strip_prefix("--sort=") {
            sort_mode = s.to_string();
            i += 1;
        } else if a == "--sort" && i + 1 < args.len() {
            sort_mode = args[i + 1].clone();
            i += 2;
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
                    'f' => full_path = true,
                    'i' => indent = false,
                    'J' => json_mode = true,
                    'r' => reverse = true,
                    'v' => sort_mode = "version".to_string(),
                    'U' => sort_mode = "none".to_string(),
                    'n' => {}
                    'L' | 'P' | 'I' => {
                        let flag = chars[j];
                        let rest: String = chars[j + 1..].iter().collect();
                        let val = if !rest.is_empty() {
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
                                    return err_out("tree: -L must be between 1 and Infinity\n", 2);
                                }
                            },
                            'P' => include_pats.push(val),
                            'I' => exclude_pats.push(val),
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
    let utf8 = detect_tree_utf8(explicit_charset.as_deref(), env);
    let nl = if indent { "\n" } else { "" };
    let pad1 = if indent { "  " } else { "" };
    let mut out = String::new();
    let mut err_buf = String::new();
    let mut exit_code = 0;
    if json_mode {
        out.push_str(&format!("[{nl}"));
    }
    let mut dir_count = 0usize;
    let mut file_count = 0usize;
    for (idx, op) in operands.iter().enumerate() {
        if json_mode && idx > 0 {
            out.push_str(&format!(",{nl}"));
        }
        let root_path = resolve_posix_path(cwd, op);
        if operand_stat(fs, budget, &root_path, false).is_err() {
            let msg = format!("no such file or directory, lstat '{root_path}'");
            if json_mode {
                out.push_str(&format!(
                    "{pad1}{{\"type\":\"unknown\",\"name\":{},\"error\":{}}}",
                    tree_json_escape(op),
                    tree_json_escape(&msg)
                ));
            } else {
                out.push_str(&format!("{op}  [{msg}]\n"));
            }
            err_buf.push_str(&format!("tree: {op}: {msg}\n"));
            exit_code = 1;
            continue;
        }
        let entry = inspect_tree_entry(root_path, op.clone(), op.clone(), fs, budget);
        let mut observed_dirs = Vec::new();
        visit_tree_entry(
            entry,
            &[],
            &mut observed_dirs,
            "",
            true,
            0,
            max_depth,
            show_all,
            dirs_only,
            follow_links,
            full_path,
            indent,
            json_mode,
            dirs_first,
            &sort_mode,
            reverse,
            filelimit,
            utf8,
            &include_pats,
            &exclude_pats,
            fs,
            &mut dir_count,
            &mut file_count,
            &mut out,
            budget,
        );
    }
    if report {
        if json_mode {
            if dirs_only {
                out.push_str(&format!(
                    ",{nl}{pad1}{{\"type\":\"report\",\"directories\":{dir_count}}}"
                ));
            } else {
                out.push_str(&format!(
                    ",{nl}{pad1}{{\"type\":\"report\",\"directories\":{dir_count},\"files\":{file_count}}}"
                ));
            }
        } else {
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
        }
    }
    if json_mode {
        out.push_str(&format!("{nl}]\n"));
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
        if interp == "python"
            || (interp.starts_with("python")
                && interp.len() > 6
                && interp.as_bytes()[6].is_ascii_digit()
                && interp[6..].chars().all(|c| c.is_ascii_digit() || c == '.'))
        {
            return Some(("Python script", "text/x-script.python"));
        }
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
    if is_csv_text(text) {
        return Some(("CSV text", "text/csv"));
    }
    None
}

fn classify_file_bytes(bytes: &[u8]) -> (String, &'static str, &'static str) {
    if bytes.is_empty() {
        return ("empty".to_string(), "inode/x-empty", "binary");
    }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return ("PNG image data".to_string(), "image/png", "binary");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return ("GIF image data".to_string(), "image/gif", "binary");
    }
    if bytes.starts_with(b"\xff\xd8\xff") {
        return ("JPEG image data".to_string(), "image/jpeg", "binary");
    }
    if bytes.len() >= 12 && bytes.starts_with(b"RIFF") && &bytes[8..12] == b"WEBP" {
        return ("WebP image data".to_string(), "image/webp", "binary");
    }
    if bytes.starts_with(b"II*\x00") || bytes.starts_with(b"MM\x00*") {
        return ("TIFF image data".to_string(), "image/tiff", "binary");
    }
    if bytes.len() >= 26
        && &bytes[0..2] == b"BM"
        && matches!(
            u32::from_le_bytes([bytes[14], bytes[15], bytes[16], bytes[17]]),
            12 | 40 | 52 | 56 | 108 | 124
        )
    {
        return ("PC bitmap image data".to_string(), "image/bmp", "binary");
    }
    if bytes.len() >= 22
        && &bytes[0..4] == b"\x00\x00\x01\x00"
        && u16::from_le_bytes([bytes[4], bytes[5]]) > 0
    {
        return (
            "MS Windows icon resource".to_string(),
            "image/vnd.microsoft.icon",
            "binary",
        );
    }
    if bytes.starts_with(b"%PDF-") {
        return ("PDF document".to_string(), "application/pdf", "binary");
    }
    if bytes.starts_with(b"\x1f\x8b") {
        return (
            "gzip compressed data".to_string(),
            "application/gzip",
            "binary",
        );
    }
    if bytes.starts_with(b"BZh") {
        return (
            "bzip2 compressed data".to_string(),
            "application/x-bzip2",
            "binary",
        );
    }
    if bytes.starts_with(b"\xfd7zXZ\x00") {
        return (
            "XZ compressed data".to_string(),
            "application/x-xz",
            "binary",
        );
    }
    if bytes.starts_with(b"\x28\xb5\x2f\xfd") {
        return (
            "Zstandard compressed data".to_string(),
            "application/zstd",
            "binary",
        );
    }
    if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        return ("Zip archive data".to_string(), "application/zip", "binary");
    }
    if bytes.starts_with(b"7z\xbc\xaf\x27\x1c") {
        return (
            "7-zip archive data".to_string(),
            "application/x-7z-compressed",
            "binary",
        );
    }
    if (bytes.len() >= 14 && bytes.starts_with(b"Rar!\x1a\x07\x00"))
        || (bytes.len() >= 16 && bytes.starts_with(b"Rar!\x1a\x07\x01\x00"))
    {
        return (
            "RAR archive data".to_string(),
            "application/x-rar",
            "binary",
        );
    }
    if bytes.len() >= 262 && &bytes[257..262] == b"ustar" {
        return (
            "POSIX tar archive".to_string(),
            "application/x-tar",
            "binary",
        );
    }
    if bytes.len() >= 52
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
    if bytes.len() >= 64 && &bytes[0..2] == b"MZ" {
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
    if bytes.starts_with(b"\x00asm") {
        return (
            "WebAssembly binary module".to_string(),
            "application/wasm",
            "binary",
        );
    }
    if bytes.starts_with(b"SQLite format 3\x00") {
        return (
            "SQLite 3.x database".to_string(),
            "application/vnd.sqlite3",
            "binary",
        );
    }
    if bytes.len() >= 512
        && bytes.starts_with(&[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])
        && bytes[28..30] == [0xfe, 0xff]
    {
        return (
            "OLE Compound Document".to_string(),
            "application/x-ole-storage",
            "binary",
        );
    }
    if bytes.starts_with(&[0xff, 0xfe, 0x00, 0x00]) || bytes.starts_with(&[0x00, 0x00, 0xfe, 0xff])
    {
        return ("data".to_string(), "application/octet-stream", "binary");
    }

    let mut encoding = "utf-8";
    let mut bom = 0usize;
    if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        bom = 3;
    } else if bytes.starts_with(&[0xff, 0xfe]) {
        encoding = "utf-16le";
        bom = 2;
    } else if bytes.starts_with(&[0xfe, 0xff]) {
        encoding = "utf-16be";
        bom = 2;
    }

    let text: String = if encoding == "utf-16le" || encoding == "utf-16be" {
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
        if (code < 32 && !matches!(code, 8 | 9 | 10 | 12 | 13 | 27)) || (127..=159).contains(&code)
        {
            return ("data".to_string(), "application/octet-stream", "binary");
        }
    }
    if bom == 0 && encoding == "utf-8" && bytes.iter().all(|&b| b < 128) {
        encoding = "us-ascii";
    }
    let trimmed = text.trim_start_matches([' ', '\t', '\r', '\n']);
    if (trimmed.starts_with('{') || trimmed.starts_with('['))
        && mcp_protocol_rust::json::parse(
            text.as_bytes(),
            mcp_protocol_rust::json::Limits::default(),
        )
        .is_ok()
    {
        return ("JSON text data".to_string(), "application/json", encoding);
    }
    let base_desc = match encoding {
        "us-ascii" => "ASCII text",
        "iso-8859-1" => "ISO-8859 text",
        "utf-8" => "Unicode text, UTF-8",
        "utf-16le" => "Unicode text, UTF-16, little-endian",
        "utf-16be" => "Unicode text, UTF-16, big-endian",
        _ => "ASCII text",
    };
    if let Some((fmt_desc, fmt_mime)) = detect_text_format(&text) {
        (format!("{fmt_desc}, {base_desc}"), fmt_mime, encoding)
    } else {
        (base_desc.to_string(), "text/plain", encoding)
    }
}

#[derive(Clone)]
struct FileFormatOpts {
    brief: bool,
    follow: bool,
    mime_type: bool,
    mime_encoding: bool,
    separator: String,
    print0: usize,
}

fn cmd_file(
    args: &[String],
    stdin: CommandInput,
    cwd: &str,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> BuiltinOutcome {
    let mut fmt = FileFormatOpts {
        brief: false,
        follow: false,
        mime_type: false,
        mime_encoding: false,
        separator: ":".to_string(),
        print0: 0,
    };
    let mut listed: Vec<(String, FileFormatOpts)> = Vec::new();
    let mut names: Vec<String> = Vec::new();
    let mut input = Some(stdin);
    let mut read_stdin = || {
        let mut bytes = Vec::new();
        if let Some(mut stdin) = input.take() {
            stdin.append_bytes(&mut bytes)?;
        }
        Ok::<_, String>(bytes)
    };
    let mut has_list = false;
    let mut action: Option<&'static str> = None;
    let mut options = true;
    let mut i = 0usize;
    while i < args.len() {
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
            vec![match eq {
                Some(idx) => a[..idx].to_string(),
                None => a.clone(),
            }]
        } else {
            a[1..].chars().map(|c| format!("-{c}")).collect()
        };
        for (pos, flag) in flags.iter().enumerate() {
            if flag == "-F" || flag == "--separator" || flag == "-f" || flag == "--files-from" {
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
                        return err_out(
                            &format!("file: option '{flag}' requires an argument\n"),
                            2,
                        );
                    }
                };
                if flag == "-F" || flag == "--separator" {
                    fmt.separator = val;
                } else {
                    has_list = true;
                    let bytes = if val == "-" {
                        match read_stdin() {
                            Ok(bytes) => bytes,
                            Err(e) => return err_out(&format!("file: {e}\n"), 1),
                        }
                    } else {
                        let p = resolve_posix_path(cwd, &val);
                        match collect_operand(fs, budget, &p) {
                            Ok(bytes) => bytes,
                            Err(e) => return err_out(&format!("file: {val}: {e}\n"), 1),
                        }
                    };
                    let Ok(list_text) = std::str::from_utf8(&bytes) else {
                        return err_out("file: filename list must contain UTF-8 names\n", 2);
                    };
                    let snap = fmt.clone();
                    for line in list_text.split_terminator('\n') {
                        listed.push((line.to_string(), snap.clone()));
                    }
                }
                break;
            }
            if long && eq.is_some() {
                return err_out(&format!("file: unsupported option '{a}'\n"), 2);
            }
            match flag.as_str() {
                "-b" | "--brief" => fmt.brief = true,
                "-L" | "--dereference" => fmt.follow = true,
                "-h" | "--no-dereference" => fmt.follow = false,
                "-i" | "--mime" => {
                    fmt.mime_type = true;
                    fmt.mime_encoding = true;
                }
                "--mime-type" => fmt.mime_type = true,
                "--mime-encoding" => fmt.mime_encoding = true,
                "-0" | "--print0" => fmt.print0 = (fmt.print0 + 1).min(2),
                "--help" => action = Some("help"),
                "--version" => action = Some("version"),
                _ => return err_out(&format!("file: unsupported option '{flag}'\n"), 2),
            }
        }
        i += 1;
    }

    if let Some(act) = action {
        if act == "help" {
            return ok_out(
                "Usage: file [-bihL0] [-F SEPARATOR] [-f NAMEFILE] [--mime-type] [--mime-encoding] [--] FILE...\nClassify bounded VFS content; '-' reads stdin. -h is the default.\nOptions: --brief, --mime, --dereference, --no-dereference, --separator, --print0, --files-from, --help, --version\nNo decompression, external magic database, or complete format validation.\n",
            );
        }
        return ok_out("file (virtual-bash-file-v1)\n");
    }

    let mut all_items: Vec<(String, FileFormatOpts)> = listed;
    for n in names {
        all_items.push((n, fmt.clone()));
    }
    if all_items.is_empty() && !has_list {
        return err_out("file: missing file operand (use '-' for stdin)\n", 2);
    }

    let mut out = String::new();
    let mut stderr = String::new();
    for (name, fopts) in all_items {
        let describe = !fopts.mime_type && !fopts.mime_encoding;
        let content: String = if name == "-" {
            let (desc, mime, enc) = match read_stdin() {
                Ok(bytes) => classify_file_bytes(&bytes),
                Err(e) => {
                    stderr.push_str(&format!("file: -: {e}\n"));
                    continue;
                }
            };
            if fopts.mime_type && fopts.mime_encoding {
                format!("{mime}; charset={enc}")
            } else if fopts.mime_type {
                mime.to_string()
            } else if fopts.mime_encoding {
                enc.to_string()
            } else {
                desc
            }
        } else {
            let p = resolve_posix_path(cwd, &name);
            let st_res = if fopts.follow {
                operand_stat(fs, budget, &p, true).map(|entry| entry.metadata)
            } else {
                operand_stat(fs, budget, &p, false).map(|entry| entry.metadata)
            };
            match st_res {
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
                            let target = read_link_operand(fs, budget, &p).unwrap_or_default();
                            let d = if describe && !target.is_empty() {
                                format!("symbolic link to {target}")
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
                                let bytes = collect_operand(fs, budget, &p).unwrap_or_default();
                                classify_file_bytes(&bytes)
                            }
                        }
                    };
                    if fopts.mime_type && fopts.mime_encoding {
                        format!("{mime}; charset={enc}")
                    } else if fopts.mime_type {
                        mime.to_string()
                    } else if fopts.mime_encoding {
                        enc.to_string()
                    } else {
                        desc
                    }
                }
            }
        };
        let label = if fopts.brief || name.is_empty() {
            String::new()
        } else {
            let disp = if name == "-" {
                "/dev/stdin"
            } else {
                name.as_str()
            };
            let nul_after = if fopts.print0 > 0 { "\0" } else { "" };
            let sep_part = if fopts.print0 >= 2 {
                String::new()
            } else {
                format!("{} ", fopts.separator)
            };
            format!("{disp}{nul_after}{sep_part}")
        };
        let term = if fopts.print0 >= 2 { "\0" } else { "\n" };
        out.push_str(&format!("{label}{content}{term}"));
    }
    BuiltinOutcome {
        stdout: out,
        exit_code: i32::from(!stderr.is_empty()),
        stderr,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::vfs::MemoryVfs;
    use crate::vfs::fuse_runtime::{
        FuseRemovePathOptions, link_fuse_path, remove_fuse_path, rename_fuse_path,
        setattr_fuse_path, symlink_fuse_path,
    };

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
                mode: 0o644,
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
        fixture_hard_link(&first, "/clock", "/alias").unwrap();
        let touched = cmd_touch(
            &args(&["-a", "-t", "200001010000", "/clock"]),
            "/",
            &BTreeMap::new(),
            &first,
            &ExecutionBudget::default(),
        );
        assert_eq!(touched.exit_code, 0, "{}", touched.stderr);
        let listing = |fs: &dyn FuseFileSystem, path| {
            cmd_ls(&args(&["-lu", path]), "/", fs, &ExecutionBudget::default()).stdout
        };
        assert_eq!(
            metadata(&second, "/clock", true).unwrap().atime_ms,
            metadata(&second, "/clock", true).unwrap().mtime_ms
        );
        assert!(listing(&first, "/alias").contains("2000-01-01 00:00"));
        run_fuse_future(remove_fuse_path(&first, b"/clock", &Default::default())).unwrap();
        fixture_file(&first, "/clock", b"new").unwrap();
        assert_eq!(
            metadata(&first, "/clock", true).unwrap().atime_ms,
            metadata(&first, "/clock", true).unwrap().mtime_ms
        );
    }

    #[test]
    fn ls_directory_reads_are_lexical_even_without_a_sort_key() {
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/alpha", b"").unwrap();
        fixture_file(&fs, "/\u{10000}", b"").unwrap();
        fixture_file(&fs, "/\u{e000}", b"").unwrap();
        assert_eq!(
            cmd_ls(&args(&["-U"]), "/", &fs, &ExecutionBudget::default()).stdout,
            "alpha\ndev\n\\360\\220\\200\\200\n\\356\\200\\200\n"
        );
        fixture_symlink(&fs, ".", "/cycle").unwrap();
        let result = cmd_ls(&args(&["-LR"]), "/", &fs, &ExecutionBudget::default());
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
        let ls = |flags, path| cmd_ls(&args(&[flags, path]), "/", &fs, &ExecutionBudget::default());
        assert_eq!(
            ls("-lhFQ", "/d/prog").stdout,
            "-rwsr-xr-x 2 0 0 1.1K 1970-01-01 00:00 \"/d/prog\"*\n"
        );
        assert!(ls("-lF", "/d/link").stdout.ends_with(" /d/link -> prog*\n"));
        assert_eq!(
            ls("-liL", "/d/link").stdout.split_once(' ').unwrap().0,
            ls("-i", "/d/also").stdout.split_once(' ').unwrap().0
        );
        fixture_symlink(&fs, "absent", "/d/dangling").unwrap();
        let failed = ls("-lL", "/d");
        assert_eq!(
            (failed.stdout.as_str(), failed.stderr.as_str()),
            (
                "",
                "ls: ENOENT: no such file or directory, stat '/d/dangling'\n"
            )
        );
    }

    #[test]
    fn ls_rejects_unsupported_options_before_listing() {
        let fs = MemoryVfs::new().fuse();
        for ch in "sgonCxmkqNbH".chars() {
            let result = cmd_ls(
                &[format!("-l{ch}"), "missing".into()],
                "/",
                &fs,
                &ExecutionBudget::default(),
            );
            assert_eq!(
                (result.exit_code, result.stdout.as_str(), result.stderr),
                (2, "", format!("ls: invalid option -- '{ch}'\n"))
            );
        }
        assert_eq!(
            cmd_ls(&args(&["--sort"]), "/", &fs, &ExecutionBudget::default()).stderr,
            "ls: --sort requires 'time' or 'size'\n"
        );
        assert_eq!(
            cmd_ls(
                &args(&["--indicator-style="]),
                "/",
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
    fn empty_filesystem_operands_fail_before_force_recursive_or_no_create_modes() {
        for (cmd, operands) in [
            ("rm", vec!["-rf", ""]),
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
        let fs = MemoryVfs::new().fuse();
        fixture_file(&fs, "/src", b"keep").unwrap();
        fixture_dir(&fs, "/tree").unwrap();
        let args = args(&["src", "tree/."]);
        let plain = try_run_fs_command("mv", &args, "", "/", &BTreeMap::new(), &fs).unwrap();
        assert_eq!(
            plain.stderr,
            "mv: EINVAL: invalid argument, rename '/src' -> '/tree/.'\n"
        );
        assert_eq!(contents(&fs, "/src").unwrap(), b"keep");

        let repeated = try_run_fs_command(
            "mv",
            &["src".into(), "tree//.".into()],
            "",
            "/",
            &BTreeMap::new(),
            &fs,
        )
        .unwrap();
        assert_eq!(repeated.exit_code, 0, "{}", repeated.stderr);
        run_fuse_future(rename_fuse_path(
            &fs,
            "/tree/src".as_bytes(),
            "/src".as_bytes(),
            false,
            &Default::default(),
        ))
        .unwrap();
        fixture_symlink(&fs, "tree", "/link").unwrap();
        let linked = try_run_fs_command("mv", &args, "", "/", &BTreeMap::new(), &fs).unwrap();
        assert_eq!(linked.exit_code, 0, "{}", linked.stderr);
        assert_eq!(contents(&fs, "/tree/src").unwrap(), b"keep");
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
        let moved = mv(&["/peer", "/mnt/dest"]);
        assert_eq!(moved.exit_code, 0, "{}", moved.stderr);
        assert!(!metadata(root.as_ref(), "/peer", false).is_ok());
        assert_eq!(contents(dest.as_ref(), "/dest").unwrap(), b"source");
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
        let fs = MemoryVfs::new();
        fs.write_file("/src/a", b"NEW").unwrap();
        fs.write_file("/dst/a", b"OLD").unwrap();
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
        assert_eq!(fs.read_file("/dst/a~").unwrap(), b"OLD");
        assert!(!fs.exists("/dst~"));
        assert_eq!(fs.read_file("/dst/a").unwrap(), b"NEW");
    }

    #[test]
    fn attributes_only_keeps_existing_contents_and_does_not_read_source_data() {
        let fs = MemoryVfs::new();
        fs.write_file("/src/a", b"NEW").unwrap();
        fs.write_file("/dst/a", b"KEEP").unwrap();
        fs.chmod("/src/a", 0o200).unwrap();
        fs.chmod("/dst/a", 0o400).unwrap();
        fs.set_mtime("/src/a", 1234).unwrap();
        fs.set_mtime("/dst/a", 5678).unwrap();
        let copy = |argv: &[&str]| {
            try_run_fs_command("cp", &args(argv), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        for argv in [
            ["--attributes-only", "-f", "/src/a", "/dst/a"],
            ["--attributes-only", "-RT", "/src", "/dst"],
        ] {
            let result = copy(&argv);
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let st = fs.stat("/dst/a").unwrap();
            assert_eq!((st.mode & 0o777, st.mtime_ms), (0o400, 5678.0));
            assert_eq!(fs.read_file("/dst/a").unwrap(), b"KEEP");
        }
        let result = copy(&["--attributes-only", "-RbT", "/src", "/dst"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_file("/dst/a~").unwrap(), b"KEEP");
        let st = fs.stat("/dst/a").unwrap();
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
        let fs = MemoryVfs::new();
        fs.write_file("/src/a", b"NEW").unwrap();
        fs.write_file("/dst/a", b"KEEP").unwrap();
        fs.symlink("a", "/src/z").unwrap();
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
            assert!(!fs.exists("/dst/src"));
            assert_eq!(fs.read_file("/dst/a").unwrap(), b"KEEP");
        }
        let result = copy(&["-RpnT", "/src", "/dst"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!fs.exists("/dst/z"));
        assert_eq!(copy(&["-RLp", "/src", "/new"]).exit_code, 0);
        assert_eq!(fs.read_file("/new/z").unwrap(), b"NEW");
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
        let fs = MemoryVfs::new();
        fs.write_file("/src/a", b"NEW").unwrap();
        fs.hard_link("/src/a", "/src/b").unwrap();
        fs.symlink("a", "/src/s").unwrap();
        fs.hard_link("/src/s", "/src/t").unwrap();
        fs.write_file("/dst/a", b"OLD").unwrap();
        fs.mkdir_all("/dst/keep").unwrap();
        fs.symlink("keep", "/dst/b").unwrap();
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
            let stat = |dir: &str, name: &str| fs.lstat(&format!("/{dir}/{name}")).unwrap();
            assert_ne!(stat("dst", a).identity, stat("src", a).identity);
            assert_eq!(stat("dst", a).identity, stat("dst", b).identity);
            assert_eq!(stat("dst", a).nlink, Some(2));
        }
        assert_eq!(fs.readlink("/dst/b~").unwrap(), "keep");
        assert!(fs.is_dir("/dst/keep"));
    }

    #[test]
    fn preserve_links_rejects_unsupported_aliases_before_copying_earlier_operands() {
        let lower = MemoryVfs::new();
        lower.write_file("/first", b"A").unwrap();
        lower.hard_link("/first", "/second").unwrap();
        lower.mkdir_all("/dst").unwrap();
        let fs = crate::vfs::OverlayVfs::new(
            std::sync::Arc::new(lower),
            std::sync::Arc::new(MemoryVfs::new()),
        );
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
        assert!(!fs.exists("/dst/first"));
    }

    #[test]
    fn copy_does_not_dereference_an_overlay_symlink_unconfirmed_by_its_layer() {
        let lower = MemoryVfs::new();
        lower.write_file("/src/below/data", b"lower").unwrap();
        let upper = MemoryVfs::new();
        upper.mkdir_all("/src").unwrap();
        upper.symlink("below", "/src/a").unwrap();
        let fs =
            crate::vfs::OverlayVfs::new(std::sync::Arc::new(lower), std::sync::Arc::new(upper));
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
        assert!(!fs.exists("/dst/a"));
        assert_eq!(fs.readlink("/src/a").unwrap(), "below");
    }

    #[test]
    fn copy_one_file_system_keeps_mount_directories_and_resets_the_boundary_per_operand() {
        let root = MemoryVfs::new();
        root.write_file("/src/plain", b"root").unwrap();
        root.mkdir_all("/dst").unwrap();
        let other = MemoryVfs::new();
        other.write_file("/nested/data", b"mounted").unwrap();
        let fs = crate::vfs::MountVfs::new(std::sync::Arc::new(root))
            .with_mount("/src/volume", std::sync::Arc::new(other));
        for flag in ["-Rx", "--one-file-system"] {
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
            assert_eq!(fs.read_file("/dst/src/plain").unwrap(), b"root");
            assert_eq!(fs.read_file("/dst/volume/nested/data").unwrap(), b"mounted");
            assert!(fs.list_dir("/dst/src/volume").unwrap().is_empty());
            assert!(r.stdout.contains("'/src/volume' -> '/dst/src/volume'"));
        }
    }

    #[test]
    fn recursive_hardlink_copy_links_the_selected_entry() {
        for (flags, physical) in [("-RPlT", true), ("-RLlT", false)] {
            let fs = MemoryVfs::new();
            fs.write_file("/src/a", b"DATA").unwrap();
            fs.symlink("a", "/src/l").unwrap();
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
                fs.lstat("/dst/a").unwrap().identity,
                fs.lstat("/src/a").unwrap().identity
            );
            assert_eq!(
                fs.lstat("/dst/l").unwrap().identity,
                fs.lstat(if physical { "/src/l" } else { "/src/a" })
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
        let fs = MemoryVfs::new();
        fs.write_file("/src/sub/a", b"NEW").unwrap();
        fs.symlink("sub/a", "/src/ref").unwrap();
        fs.write_file("/dst/sub/a", b"KEEP").unwrap();
        let run = |argv: &[&str]| {
            try_run_fs_command("cp", &args(argv), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        assert_eq!(
            run(&["-sT", "/src", "/new"]).stderr,
            "cp: EISDIR: omitting directory (use -R) '/src'\n"
        );
        assert!(!fs.exists("/new"));
        assert_eq!(
            run(&["-RsbT", "src", "dst"]).stderr,
            "cp: can make relative symbolic links only in current directory\n"
        );
        assert!(!fs.exists("/dst/sub/a~"));
        let r = run(&["-RsbT", "/src", "/dst"]);
        assert_eq!(r.exit_code, 0, "{}", r.stderr);
        assert_eq!(fs.read_file("/dst/sub/a~").unwrap(), b"KEEP");
        assert_eq!(fs.readlink("/dst/sub/a").unwrap(), "/src/sub/a");
        assert_eq!(fs.readlink("/dst/ref").unwrap(), "/src/ref");
    }

    #[test]
    fn link_copy_must_not_unlink_a_followed_source_symlink() {
        let fs = MemoryVfs::new();
        fs.write_file("/file", b"DATA").unwrap();
        fs.symlink("file", "/alias").unwrap();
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
            assert_eq!(fs.readlink("/alias").unwrap(), "file");
            assert!(fs.lstat("/alias~").is_err());
        }
    }

    #[test]
    fn copy_consumes_answers_in_javascript_filename_order() {
        let fs = MemoryVfs::new();
        for name in ["𐀀", "\u{e000}"] {
            fs.write_file(&format!("/src/{name}"), b"NEW").unwrap();
            fs.write_file(&format!("/dst/{name}"), b"OLD").unwrap();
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
        assert_eq!(fs.read_file("/dst/𐀀").unwrap(), b"OLD");
        assert_eq!(fs.read_file("/dst/\u{e000}").unwrap(), b"NEW");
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
        let fs = MemoryVfs::new();
        fs.write_file("/src", b"new").unwrap();
        fs.write_file("/é\na", b"old").unwrap();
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
        assert_eq!(r.stdout, "'src' -> '\\303\\251\\na'\n");
    }

    #[test]
    fn recursive_interactive_copy_prompts_before_backups_and_reports_only_completed_entries() {
        let fs = MemoryVfs::new();
        fs.write_file("/src/a", b"A").unwrap();
        fs.write_file("/src/sub/b", b"B").unwrap();
        fs.write_file("/dst/a", b"KEEP").unwrap();
        fs.write_file("/dst/sub/b", b"OLD").unwrap();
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
            "'src/sub/b' -> 'dst/sub/b'\n'src/sub' -> 'dst/sub'\n'src' -> 'dst'\n"
        );
        assert_eq!(fs.read_file("/dst/a").unwrap(), b"KEEP");
        assert!(!fs.exists("/dst/a~"));
        assert_eq!(fs.read_file("/dst/sub/b~").unwrap(), b"OLD");
        assert_eq!(fs.read_file("/dst/sub/b").unwrap(), b"B");
    }

    #[test]
    fn copy_checks_source_identity_and_dangling_links_before_skipping() {
        let fs = MemoryVfs::new();
        fs.write_file("/file", b"KEEP").unwrap();
        fs.symlink("file", "/alias").unwrap();
        fs.symlink("absent", "/dang").unwrap();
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
        let fs = MemoryVfs::new();
        fs.write_file("/src/a", b"NEW").unwrap();
        fs.symlink("a", "/src/z").unwrap();
        fs.write_file("/dst/a", b"KEEP").unwrap();
        fs.write_file("/dst/z", b"KEEP").unwrap();
        for path in ["/dst/a", "/dst/z"] {
            fs.set_mtime(path, u64::MAX).unwrap();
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
        assert_eq!(fs.read_file("/dst/a").unwrap(), b"KEEP");
        assert_eq!(fs.read_file("/dst/z").unwrap(), b"KEEP");
    }

    #[test]
    fn attributes_only_copies_symlinks_without_mutating_their_referents() {
        let fs = MemoryVfs::new();
        fs.write_file("/file", b"KEEP").unwrap();
        fs.symlink("file", "/src").unwrap();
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
        assert!(!fs.exists("/file~"));
        assert_eq!(fs.read_file("/file").unwrap(), b"KEEP");
        let result = copy(&["--attributes-only", "-ab", "/src", "/dst"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.readlink("/dst").unwrap(), "file");
    }

    #[test]
    fn cp_follows_destination_links_and_only_preserves_requested_metadata() {
        let fs = MemoryVfs::new();
        fs.write_file("/src", b"new").unwrap();
        fs.chmod("/src", 0o600).unwrap();
        fs.write_file("/dst", b"old").unwrap();
        fs.symlink("dst", "/link").unwrap();
        fs.symlink("missing", "/dang").unwrap();
        let copy = |flags: &[&str]| {
            try_run_fs_command("cp", &args(flags), "", "/", &BTreeMap::new(), &fs).unwrap()
        };
        assert_eq!(copy(&["/src", "/link"]).exit_code, 0);
        assert_eq!(fs.readlink("/link").unwrap(), "dst");
        assert_eq!(fs.read_file("/dst").unwrap(), b"new");
        assert_eq!(fs.stat("/dst").unwrap().mode & 0o777, 0o644);
        assert_eq!(copy(&["-p", "/src", "/link"]).exit_code, 0);
        assert_eq!(fs.stat("/dst").unwrap().mode & 0o777, 0o600);
        assert_eq!(copy(&["/src", "/dang"]).exit_code, 1);
        assert_eq!(fs.readlink("/dang").unwrap(), "missing");
        assert!(!fs.exists("/missing"));
        assert_eq!(
            copy(&["--remove-destination", "/src", "/dang"]).exit_code,
            0
        );
        assert_eq!(fs.read_file("/dang").unwrap(), b"new");
    }

    #[test]
    fn recursive_cp_respects_existing_directory_permissions() {
        let fs = MemoryVfs::new();
        fs.write_file("/src/file", b"new").unwrap();
        fs.mkdir_all("/dst").unwrap();
        fs.chmod("/dst", 0o500).unwrap();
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
            assert!(!fs.exists("/dst/file"));
            assert_eq!(fs.stat("/dst").unwrap().mode & 0o777, 0o500);
        }
        fs.chmod("/dst", 0o750).unwrap();
        fs.chmod("/src", 0o500).unwrap();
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
            assert_eq!(fs.stat("/dst").unwrap().mode & 0o777, mode);
        }
    }

    #[test]
    fn copying_a_link_cannot_replace_a_nonempty_directory() {
        for argv in [["-P", "/src/item", "/dst"], ["-RT", "/src", "/dst"]] {
            let fs = MemoryVfs::new();
            fs.write_file("/dst/item/child", b"KEEP").unwrap();
            fs.mkdir_all("/src").unwrap();
            fs.symlink("target", "/src/item").unwrap();
            let result =
                try_run_fs_command("cp", &args(&argv), "", "/", &BTreeMap::new(), &fs).unwrap();
            assert_eq!(fs.read_file("/dst/item/child").unwrap(), b"KEEP");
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
        assert_eq!(
            run(&["--terse", "/dev/null"]).stdout,
            "/dev/null 0 0 21b6 0 0 0 1 1 ? ? 0 0 0 0 ?\n"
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
            ("-c", "%", "invalid stat format directive"),
            ("-c", "%q", "ENOTSUP: unsupported stat format: %q"),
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

    #[cfg(unix)]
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
            "/",
            &Default::default(),
            &fs,
            &ExecutionBudget::default(),
        );
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, format!("{allocated}\tCargo.toml\n"));
    }

    #[test]
    fn mkdir_verbose_uses_the_memory_directory_index_for_dot_operands() {
        let fs = MemoryVfs::new().fuse();
        fixture_dir(&fs, "/dir").unwrap();
        let out = cmd_mkdir(
            &args(&["-pv", "/dir/."]),
            "/",
            &BTreeMap::new(),
            &fs,
            &ExecutionBudget::default(),
        );
        assert_eq!(out.stdout, "mkdir: created directory '/dir/.'\n");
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
            "mkdir: ENOENT: no such file or directory, lstat '/missing'\n"
        );
        assert_eq!(
            run(&["-p", "/new//child"]).stderr,
            "mkdir: EISDIR: illegal operation on a directory '/new/'\n"
        );
        assert!(!metadata(&fs, "/new", false).is_ok());
        assert_eq!(
            run(&["-pm", "700", "/missing/../out"]).stderr,
            "mkdir: ENOENT: no such file or directory, lstat '/missing'\n"
        );
        assert!(!metadata(&fs, "/missing", false).is_ok());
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
        assert_eq!(r.stdout, "");
        assert!(metadata(&fs, "/new", true).is_ok_and(|st| st.kind == VfsEntryKind::Directory));

        fixture_symlink(&fs, "/absent", "/dead").unwrap();
        let r = run(&["-pvm", "500", "/dead/out"]);
        assert_eq!(r.exit_code, 0, "{}", r.stderr);
        assert_eq!(
            r.stdout,
            "mkdir: created directory '/dead'\nmkdir: created directory '/dead/out'\n"
        );
        assert_eq!(metadata(&fs, "/absent", false).unwrap().mode & 0o777, 0o755);
        assert_eq!(
            metadata(&fs, "/absent/out", false).unwrap().mode & 0o777,
            0o500
        );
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
        assert_eq!(ls_miss.exit_code, 1);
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
        assert_eq!(tree_l.exit_code, 2);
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
