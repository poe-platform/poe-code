use std::collections::{BTreeMap, BTreeSet};

use crate::commands::plumbing::{
    find_merge_base, is_descendent, read_blob, read_commit, read_tree, write_blob, write_commit,
};
use crate::errors::{ErrorCode, GitError};
use crate::fs::{assert_no_symlink_in_leading_path, discover_gitdir, FileStat, MemoryFs, NodeKind};
use crate::managers::{
    GitConfigManager, GitIgnoreManager, GitIndexManager, GitRefManager, GitStashManager,
};
use crate::models::{CommitObject, GitIndex, GitTree, TreeEntry};
use crate::storage::{_write_object, resolve_filepath_entry};
use crate::utils::{
    is_binary, join, merge_file_bytes, Author,
};


pub fn list_files(
    fs: &MemoryFs,
    gitdir: &str,
    ref_name: Option<&str>,
) -> Result<Vec<String>, GitError> {
    let gdir = discover_gitdir(fs, gitdir);
    if let Some(r) = ref_name {
        let oid = GitRefManager::resolve(fs, &gdir, r, None)?;
        let mut filenames = Vec::new();
        accumulate_files_from_oid(fs, &gdir, &oid, "", &mut filenames)?;
        Ok(filenames)
    } else {
        GitIndexManager::acquire(fs, &gdir, |index| {
            Ok(index.entries().into_iter().map(|e| e.path).collect())
        })
    }
}

fn accumulate_files_from_oid(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
    prefix: &str,
    filenames: &mut Vec<String>,
) -> Result<(), GitError> {
    let res = read_tree(fs, gitdir, oid, None)?;
    for entry in res.tree {
        let path = if prefix.is_empty() {
            entry.path
        } else {
            join(&[prefix, &entry.path])
        };
        if entry.entry_type == "tree" {
            accumulate_files_from_oid(fs, gitdir, &entry.oid, &path, filenames)?;
        } else {
            filenames.push(path);
        }
    }
    Ok(())
}

pub fn collect_tree_map(
    fs: &MemoryFs,
    gitdir: &str,
    oid: &str,
    prefix: &str,
    map: &mut BTreeMap<String, TreeEntry>,
) -> Result<(), GitError> {
    let res = read_tree(fs, gitdir, oid, None)?;
    for mut entry in res.tree {
        let full_path = if prefix.is_empty() {
            entry.path.clone()
        } else {
            join(&[prefix, &entry.path])
        };
        if entry.entry_type == "tree" {
            collect_tree_map(fs, gitdir, &entry.oid, &full_path, map)?;
        } else {
            entry.path = full_path.clone();
            map.insert(full_path, entry);
        }
    }
    Ok(())
}

fn get_head_tree_map(fs: &MemoryFs, gitdir: &str, ref_name: &str) -> Result<BTreeMap<String, TreeEntry>, GitError> {
    let mut map = BTreeMap::new();
    let Ok(oid) = GitRefManager::resolve(fs, gitdir, ref_name, None) else {
        return Ok(map);
    };
    collect_tree_map(fs, gitdir, &oid, "", &mut map)?;
    Ok(map)
}

fn compute_workdir_oid(fs: &MemoryFs, dir: &str, gitdir: &str, filepath: &str) -> Option<(String, FileStat)> {
    let full = join(&[dir, filepath]);
    let stat = fs.lstat(&full).ok()?;
    if stat.is_directory() {
        return None;
    }
    let bytes = if stat.is_symbolic_link() {
        fs.readlink(&full).ok()?
    } else {
        let cfg = GitConfigManager::get(fs, gitdir);
        let autocrlf = cfg.get("core.autocrlf").and_then(|v| v.as_bool()).unwrap_or(false);
        fs.read_file_auto_crlf(&full, autocrlf)?
    };
    Some((crate::ObjectFormat::from_repo(fs, gitdir).hash_object("blob", &bytes), stat))
}

pub fn status(
    fs: &MemoryFs,
    dir: &str,
    gitdir: Option<&str>,
    filepath: &str,
) -> Result<String, GitError> {
    let raw_gdir = gitdir
        .map(|s| s.to_string())
        .unwrap_or_else(|| join(&[dir, ".git"]));
    let gdir = discover_gitdir(fs, &raw_gdir);

    let head_map = get_head_tree_map(fs, &gdir, "HEAD")?;
    let tree_oid = head_map.get(filepath).map(|e| e.oid.clone());

    let index_oid = GitIndexManager::acquire(fs, &gdir, |index| {
        Ok(index
            .entries()
            .into_iter()
            .find(|e| e.path == filepath)
            .map(|e| e.oid))
    })?;

    if tree_oid.is_none() && index_oid.is_none()
        && GitIgnoreManager::is_ignored(fs, dir, Some(&gdir), filepath) {
            return Ok("ignored".to_string());
        }

    let workdir_info = compute_workdir_oid(fs, dir, &gdir, filepath);
    let h = tree_oid.is_some();
    let i = index_oid.is_some();
    let w = workdir_info.is_some();

    match (h, w, i) {
        (false, false, false) => Ok("absent".to_string()),
        (false, false, true) => Ok("*absent".to_string()),
        (false, true, false) => Ok("*added".to_string()),
        (false, true, true) => {
            let (w_oid, _) = workdir_info.unwrap();
            if Some(&w_oid) == index_oid.as_ref() {
                Ok("added".to_string())
            } else {
                Ok("*added".to_string())
            }
        }
        (true, false, false) => Ok("deleted".to_string()),
        (true, false, true) => Ok("*deleted".to_string()),
        (true, true, false) => {
            let (w_oid, _) = workdir_info.unwrap();
            if Some(&w_oid) == tree_oid.as_ref() {
                Ok("*undeleted".to_string())
            } else {
                Ok("*undeletemodified".to_string())
            }
        }
        (true, true, true) => {
            let (w_oid, _) = workdir_info.unwrap();
            if Some(&w_oid) == tree_oid.as_ref() {
                if Some(&w_oid) == index_oid.as_ref() {
                    Ok("unmodified".to_string())
                } else {
                    Ok("*unmodified".to_string())
                }
            } else if Some(&w_oid) == index_oid.as_ref() {
                Ok("modified".to_string())
            } else {
                Ok("*modified".to_string())
            }
        }
    }
}

pub type StatusRow = (String, u8, u8, u8);

pub(crate) fn staged_status_renames(
    fs: &MemoryFs,
    gitdir: &str,
    rows: &[StatusRow],
) -> Result<BTreeMap<String, String>, GitError> {
    let mut renames = BTreeMap::new();
    if !rows.iter().any(|(_, h, _, s)| *h == 1 && *s == 0)
        || !rows.iter().any(|(_, h, _, s)| *h == 0 && *s != 0)
    {
        return Ok(renames);
    }
    let head = get_head_tree_map(fs, gitdir, "HEAD")?;
    let mut deleted = BTreeMap::<_, BTreeSet<_>>::new();
    let mut added = BTreeSet::new();
    for (path, h, _, s) in rows {
        if *h == 1 && *s == 0 {
            if let Some(entry) = head.get(path).filter(|entry| entry.entry_type == "blob") {
                deleted.entry((entry.oid.clone(), entry.mode == "120000")).or_default().insert(path);
            }
        } else if *h == 0 && *s != 0 {
            added.insert(path);
        }
    }
    GitIndexManager::acquire(fs, gitdir, |index| {
        for entry in index.entries() {
            if entry.flags.stage == 0
                && matches!(entry.mode & 0o170000, 0o100000 | 0o120000)
                && added.contains(&entry.path)
                && let Some(sources) = deleted.get_mut(&(entry.oid, entry.mode == 0o120000))
                && let Some(source) = sources.pop_first()
            {
                renames.insert(entry.path, source.clone());
            }
        }
        Ok(())
    })?;
    Ok(renames)
}

pub fn status_matrix(
    fs: &MemoryFs,
    dir: &str,
    gitdir: Option<&str>,
    ref_name: Option<&str>,
    filepaths: Option<&[String]>,
) -> Result<Vec<StatusRow>, GitError> {
    let raw_gdir = gitdir
        .map(|s| s.to_string())
        .unwrap_or_else(|| join(&[dir, ".git"]));
    let gdir = discover_gitdir(fs, &raw_gdir);
    let target_ref = ref_name.unwrap_or("HEAD");

    let head_map = get_head_tree_map(fs, &gdir, target_ref)?;
    let index_map: BTreeMap<String, String> = GitIndexManager::acquire(fs, &gdir, |index| {
        Ok(index
            .entries()
            .into_iter()
            .map(|e| (e.path, e.oid))
            .collect())
    })?;

    let skipped: BTreeSet<String> = GitIndexManager::acquire(fs, &gdir, |index| {
        Ok(index.entries().into_iter().filter(|e| e.flags.skip_worktree).map(|e| e.path).collect())
    })?;
    let prefix = format!("{dir}/");
    let mut all_paths: BTreeSet<String> = BTreeSet::new();
    for k in head_map.keys() {
        all_paths.insert(k.clone());
    }
    for k in index_map.keys() {
        all_paths.insert(k.clone());
    }
    for abs in fs.readdir_deep(dir) {
        if let Some(rel) = abs.strip_prefix(&prefix) {
            if rel == ".git" || rel.starts_with(".git/") {
                continue;
            }
            if !head_map.contains_key(rel)
                && !index_map.contains_key(rel)
                && GitIgnoreManager::is_ignored(fs, dir, Some(&gdir), rel)
            {
                continue;
            }
            all_paths.insert(rel.to_string());
        }
    }

    let mut rows = Vec::new();
    for path in all_paths {
        if let Some(filters) = filepaths {
            let matched = filters.iter().any(|f| {
                let fc = f.trim_end_matches('/');
                fc.is_empty() || fc == "." || path == fc || path.starts_with(&format!("{fc}/"))
            });
            if !matched {
                continue;
            }
        }

        let h_oid = head_map.get(&path).map(|e| e.oid.clone());
        let i_oid = index_map.get(&path).cloned();
        let w_oid = compute_workdir_oid(fs, dir, &gdir, &path).map(|(oid, _)| oid)
            .or_else(|| if skipped.contains(&path) { i_oid.clone() } else { None });

        let h_val = if h_oid.is_some() { 1 } else { 0 };
        let w_val = match (&h_oid, &w_oid, &i_oid) {
            (_, None, _) => 0,
            (Some(ho), Some(wo), _) if ho == wo => 1,
            (None, Some(wo), Some(io)) if wo == io => 2,
            _ => 2,
        };
        let s_val = match (&h_oid, &w_oid, &i_oid) {
            (_, _, None) => 0,
            (Some(ho), _, Some(io)) if ho == io => 1,
            (_, Some(wo), Some(io)) if wo == io => 2,
            (_, None, Some(_)) => 2,
            _ => 3,
        };

        rows.push((path, h_val, w_val, s_val));
    }

    Ok(rows)
}

pub fn add(
    fs: &MemoryFs,
    dir: &str,
    gitdir: Option<&str>,
    filepaths: &[String],
    force: bool,
) -> Result<(), GitError> {
    let raw_gdir = gitdir
        .map(|s| s.to_string())
        .unwrap_or_else(|| join(&[dir, ".git"]));
    let gdir = discover_gitdir(fs, &raw_gdir);
    let cfg = GitConfigManager::get(fs, &gdir);
    let autocrlf = cfg.get("core.autocrlf").and_then(|v| v.as_bool()).unwrap_or(false);

    GitIndexManager::acquire(fs, &gdir, |index| {
        let mut errors = Vec::new();
        for fp in filepaths {
            if let Err(e) = add_path_to_index(fs, dir, &gdir, fp, index, force, autocrlf) {
                errors.push(e);
            }
        }
        if errors.len() > 1 {
            return Err(GitError::multiple(errors));
        }
        if let Some(err) = errors.into_iter().next() {
            return Err(err);
        }
        Ok(())
    })
}

fn add_path_to_index(
    fs: &MemoryFs,
    dir: &str,
    gitdir: &str,
    current_filepath: &str,
    index: &mut GitIndex,
    force: bool,
    autocrlf: bool,
) -> Result<(), GitError> {
    if !force && GitIgnoreManager::is_ignored(fs, dir, Some(gitdir), current_filepath) {
        return Ok(());
    }
    let full = if current_filepath == "." || current_filepath.is_empty() {
        dir.to_string()
    } else {
        join(&[dir, current_filepath])
    };
    let Ok(stats) = fs.lstat(&full) else {
        return Err(GitError::not_found(current_filepath));
    };
    if stats.is_directory() {
        let children = fs.readdir(&full).unwrap_or_default();
        for child in children {
            if child == ".git" {
                continue;
            }
            let child_rel = if current_filepath == "." || current_filepath.is_empty() {
                child
            } else {
                join(&[current_filepath, &child])
            };
            add_path_to_index(fs, dir, gitdir, &child_rel, index, force, autocrlf)?;
        }
    } else {
        let bytes = if stats.is_symbolic_link() {
            fs.readlink(&full).map_err(|_| GitError::not_found(current_filepath))?
        } else {
            fs.read_file_auto_crlf(&full, autocrlf)
                .ok_or_else(|| GitError::not_found(current_filepath))?
        };
        let oid = _write_object(fs, gitdir, "blob", &bytes, "content", None, false)?;
        index.insert(current_filepath, Some(&stats), &oid, 0);
    }
    Ok(())
}

pub fn remove(
    fs: &MemoryFs,
    gitdir: &str,
    filepath: &str,
) -> Result<(), GitError> {
    let gdir = discover_gitdir(fs, gitdir);
    GitIndexManager::acquire(fs, &gdir, |index| {
        index.delete(filepath);
        Ok(())
    })
}

pub(crate) fn check_remove_cached(
    fs: &MemoryFs,
    dir: &str,
    gitdir: &str,
    paths: &[String],
) -> Result<(), GitError> {
    let head = get_head_tree_map(fs, gitdir, "HEAD")?;
    let filemode = GitConfigManager::get(fs, gitdir)
        .get("core.filemode").and_then(|value| value.as_bool()).unwrap_or(true);
    GitIndexManager::acquire(fs, gitdir, |index| {
        let unmerged = index.unmerged_paths();
        for path in paths {
            let Some(entry) = index.entries_map().get(path) else { continue };
            if unmerged.contains(path) {
                continue;
            }
            // Git permits cached removal of files already missing from the worktree.
            let Some((oid, stat)) = compute_workdir_oid(fs, dir, gitdir, path) else { continue };
            let mode_mask = if filemode { u32::MAX } else { !0o111 };
            let matches_worktree = entry.oid == oid
                && entry.mode & mode_mask == crate::utils::normalize_mode(stat.mode) & mode_mask;
            let matches_head = head.get(path).is_some_and(|previous|
                previous.oid == entry.oid && previous.mode == format!("{:06o}", entry.mode));
            if !matches_worktree && !matches_head {
                return Err(GitError::new(
                    ErrorCode::CheckoutConflictError,
                    format!("the following file has staged content different from both the\nfile and the HEAD:\n    {path}\n(use -f to force removal)"),
                    BTreeMap::new(),
                ));
            }
        }
        Ok(())
    })
}

pub fn reset_index(
    fs: &MemoryFs,
    dir: Option<&str>,
    gitdir: &str,
    filepath: &str,
    ref_name: Option<&str>,
) -> Result<(), GitError> {
    let gdir = discover_gitdir(fs, gitdir);
    let commit_oid = match GitRefManager::resolve(fs, &gdir, ref_name.unwrap_or("HEAD"), None) {
        Ok(o) => Some(o),
        Err(e) => {
            if ref_name.is_some() {
                return Err(e);
            }
            None
        }
    };
    let entry = commit_oid.as_ref().and_then(|oid| resolve_filepath_entry(fs, &gdir, oid, filepath).ok());
    let blob_oid = entry.as_ref().map(|entry| entry.oid.clone());

    let mut stat = FileStat {
        kind: NodeKind::File,
        mode: 0o100644,
        size: 0,
        ino: 0,
        dev: 0,
        uid: 0,
        gid: 0,
        ctime_seconds: 0,
        ctime_nanoseconds: 0,
        mtime_seconds: 0,
        mtime_nanoseconds: 0,
    };

    if let (Some(d), Some(target_oid)) = (dir, blob_oid.as_ref())
        && let Some((w_oid, w_stat)) = compute_workdir_oid(fs, d, &gdir, filepath)
            && &w_oid == target_oid {
                stat = w_stat;
            }

    if let Some(entry) = entry {
        stat.mode = u32::from_str_radix(&entry.mode, 8).map_err(|_| GitError::internal("invalid tree mode"))?;
    }

    GitIndexManager::acquire(fs, &gdir, |index| {
        index.delete(filepath);
        if let Some(ref oid) = blob_oid {
            index.insert(filepath, Some(&stat), oid, 0);
        }
        Ok(())
    })
}

#[allow(clippy::too_many_arguments)]
pub fn update_index(
    fs: &MemoryFs,
    dir: &str,
    gitdir: &str,
    filepath: &str,
    oid: Option<&str>,
    mode: Option<u32>,
    add: bool,
    remove: bool,
    force: bool,
) -> Result<Option<String>, GitError> {
    let gdir = discover_gitdir(fs, gitdir);
    if remove {
        return GitIndexManager::acquire(fs, &gdir, |index| {
            if !force
                && let Ok(st) = fs.lstat(&join(&[dir, filepath])) {
                    if st.is_directory() {
                        return Err(GitError::invalid_filepath(Some("directory")));
                    }
                    return Ok(None);
                }
            index.delete(filepath);
            Ok(None)
        });
    }

    let disk_stat = if oid.is_none() {
        let st = fs.lstat(&join(&[dir, filepath])).map_err(|_| {
            GitError::not_found(&format!("file at \"{filepath}\" on disk and \"remove\" not set"))
        })?;
        if st.is_directory() {
            return Err(GitError::invalid_filepath(Some("directory")));
        }
        Some(st)
    } else {
        None
    };

    GitIndexManager::acquire(fs, &gdir, |index| {
        let exists_in_index = index.entries_map().contains_key(filepath);
        if !add && !exists_in_index {
            return Err(GitError::not_found(&format!(
                "file at \"{filepath}\" in index and \"add\" not set"
            )));
        }

        let (final_oid, final_stat) = if let Some(explicit_oid) = oid {
            (
                explicit_oid.to_string(),
                FileStat {
                    kind: NodeKind::File,
                    mode: mode.unwrap_or(0o100644),
                    size: 0,
                    ino: 0,
                    dev: 0,
                    uid: 0,
                    gid: 0,
                    ctime_seconds: 0,
                    ctime_nanoseconds: 0,
                    mtime_seconds: 0,
                    mtime_nanoseconds: 0,
                },
            )
        } else {
            let st = disk_stat.unwrap();
            let full = join(&[dir, filepath]);
            let bytes = if st.is_symbolic_link() {
                fs.readlink(&full).unwrap_or_default()
            } else {
                fs.read(&full).unwrap_or_default()
            };
            let written_oid = _write_object(fs, &gdir, "blob", &bytes, "content", None, false)?;
            (written_oid, st)
        };

        index.insert(filepath, Some(&final_stat), &final_oid, 0);
        Ok(Some(final_oid))
    })
}

pub fn construct_index_tree(fs: &MemoryFs, gitdir: &str, index: &GitIndex, dry_run: bool) -> Result<String, GitError> {
    let entries: Vec<(String, TreeEntry)> = index
        .entries()
        .into_iter()
        .map(|e| {
            let mode_str = format!("{:06o}", e.mode);
            let entry_type = if e.mode == 0o160000 {
                "commit"
            } else {
                "blob"
            };
            (
                e.path.clone(),
                TreeEntry {
                    mode: mode_str,
                    path: e.path,
                    oid: e.oid,
                    entry_type: entry_type.to_string(),
                },
            )
        })
        .collect();
    write_directory_tree_recursive(fs, gitdir, &entries, "", dry_run)
}

fn write_directory_tree_recursive(
    fs: &MemoryFs,
    gitdir: &str,
    entries: &[(String, TreeEntry)],
    prefix: &str,
    dry_run: bool,
) -> Result<String, GitError> {
    let mut tree_entries: Vec<TreeEntry> = Vec::new();
    let mut subdirs: BTreeMap<String, Vec<(String, TreeEntry)>> = BTreeMap::new();

    for (rel_path, entry) in entries {
        if let Some((first, rest)) = rel_path.split_once('/') {
            subdirs
                .entry(first.to_string())
                .or_default()
                .push((rest.to_string(), entry.clone()));
        } else {
            let mut leaf = entry.clone();
            leaf.path = rel_path.clone();
            tree_entries.push(leaf);
        }
    }

    for (subdir_name, sub_entries) in subdirs {
        let sub_prefix = if prefix.is_empty() {
            subdir_name.clone()
        } else {
            join(&[prefix, &subdir_name])
        };
        let sub_oid = write_directory_tree_recursive(fs, gitdir, &sub_entries, &sub_prefix, dry_run)?;
        tree_entries.push(TreeEntry {
            mode: "040000".to_string(),
            path: subdir_name,
            oid: sub_oid,
            entry_type: "tree".to_string(),
        });
    }

    let tree_bytes = GitTree::from_entries(tree_entries)?.to_object()?;
    _write_object(fs, gitdir, "tree", &tree_bytes, "content", None, dry_run)
}

#[allow(clippy::too_many_arguments)]
pub fn commit(
    fs: &MemoryFs,
    gitdir: &str,
    message: Option<&str>,
    author: Option<Author>,
    committer: Option<Author>,
    amend: bool,
    dry_run: bool,
    no_update_branch: bool,
    disallow_empty: bool,
    ref_name: Option<&str>,
    parent: Option<&[String]>,
    tree: Option<&str>,
) -> Result<String, GitError> {
    let gdir = discover_gitdir(fs, gitdir);
    let mut detached_head = false;
    let target_ref = if let Some(r) = ref_name {
        r.to_string()
    } else {
        let head_content = fs.read_str(&format!("{gdir}/HEAD")).unwrap_or_default();
        detached_head = !head_content.starts_with("ref:");
        GitRefManager::resolve(fs, &gdir, "HEAD", Some(2)).unwrap_or_else(|_| "HEAD".to_string())
    };

    let ref_oid = GitRefManager::resolve(fs, &gdir, &target_ref, None).ok();
    let ref_commit = ref_oid
        .as_ref()
        .and_then(|oid| read_commit(fs, &gdir, oid).ok());
    let initial_commit = ref_commit.is_none();

    if amend && initial_commit {
        return Err(GitError::no_commit(&target_ref));
    }

    let cfg = GitConfigManager::get(fs, &gdir);
    let final_author = match author {
        Some(a) => a,
        None => {
            if amend {
                if let Some(ref rc) = ref_commit {
                    rc.commit.author.clone()
                } else {
                    return Err(GitError::missing_name("author"));
                }
            } else {
                let name = cfg.get("user.name").map(|v| v.as_str().to_string()).unwrap_or_default();
                let email = cfg.get("user.email").map(|v| v.as_str().to_string()).unwrap_or_default();
                if name.is_empty() {
                    return Err(GitError::missing_name("author"));
                }
                Author {
                    name,
                    email,
                    timestamp: 1502484200,
                    timezone_offset: 0.0,
                }
            }
        }
    };
    let final_committer = committer.unwrap_or_else(|| final_author.clone());

    GitIndexManager::acquire(fs, &gdir, |index| {
        if !index.unmerged_paths().is_empty() {
            return Err(GitError::unmerged_paths(index.unmerged_paths()));
        }

        let tree_oid = if let Some(t) = tree {
            t.to_string()
        } else {
            construct_index_tree(fs, &gdir, index, dry_run)?
        };

        let parents: Vec<String> = if let Some(explicit_parents) = parent {
            let mut resolved = Vec::new();
            for p in explicit_parents {
                resolved.push(GitRefManager::resolve(fs, &gdir, p, None)?);
            }
            resolved
        } else if amend {
            ref_commit
                .as_ref()
                .map(|rc| rc.commit.parent.clone())
                .unwrap_or_default()
        } else {
            ref_oid.clone().into_iter().collect()
        };

        if disallow_empty && !amend && parents.len() < 2 {
            let is_empty = if initial_commit {
                tree_oid == crate::ObjectFormat::from_repo(fs, &gdir).empty_tree()
            } else {
                ref_commit
                    .as_ref()
                    .map(|rc| rc.commit.tree == tree_oid)
                    .unwrap_or(false)
            };
            if is_empty {
                return Err(GitError::empty_commit());
            }
        }

        let final_message = match message {
            Some(m) => m.to_string(),
            None => {
                if amend {
                    ref_commit
                        .as_ref()
                        .map(|rc| rc.commit.message.clone())
                        .unwrap_or_default()
                } else {
                    return Err(GitError::missing_parameter("message"));
                }
            }
        };

        let mut comm_obj = CommitObject {
            message: final_message,
            tree: tree_oid,
            parent: parents,
            author: final_author,
            committer: final_committer,
            gpgsig: None,
        };
        let cfg_sign = cfg
            .get("commit.gpgsign")
            .map(|v| matches!(v.as_str().trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes" | "on"))
            .unwrap_or(false);
        if cfg_sign {
            let gpg_format = cfg
                .get("gpg.format")
                .map(|v| v.as_str().trim().to_string())
                .unwrap_or_else(|| "openpgp".to_string());
            let signing_key = cfg
                .get("user.signingkey")
                .map(|v| v.as_str().trim().to_string())
                .unwrap_or_else(|| comm_obj.committer.email.clone());
            let signer_uid = format!("{} <{}>", comm_obj.committer.name, comm_obj.committer.email);
            let unsigned_payload = crate::models::GitCommit::from_object(&comm_obj).without_signature();
            let root_guess = gdir.strip_suffix("/.git").unwrap_or(&gdir);
            comm_obj.gpgsig = Some(crate::crypto::sign_git_payload(
                fs,
                root_guess,
                &gpg_format,
                &signing_key,
                &signer_uid,
                comm_obj.committer.timestamp as u32,
                &unsigned_payload,
            ).map_err(|message| GitError::new(ErrorCode::ParseError, message, BTreeMap::new()))?);
        }
        let bytes = crate::models::GitCommit::from_object(&comm_obj).to_object();
        let oid = _write_object(fs, &gdir, "commit", &bytes, "content", None, dry_run)?;
        if !no_update_branch && !dry_run {
            let update_ref = if detached_head { "HEAD" } else { &target_ref };
            let zero = "0".repeat(crate::ObjectFormat::from_repo(fs, &gdir).bytes() * 2);
            let old_oid = ref_oid.as_deref().unwrap_or(&zero);
            let subj = comm_obj.message.lines().next().unwrap_or("");
            let action_prefix = if initial_commit {
                "commit (initial)"
            } else if amend {
                "commit (amend)"
            } else {
                "commit"
            };
            let entry_line = format!(
                "{} {} {} <{}> {} +0000\t{}: {}\n",
                old_oid,
                oid,
                comm_obj.committer.name,
                comm_obj.committer.email,
                comm_obj.committer.timestamp,
                action_prefix,
                subj
            );
            let head_log = format!("{gdir}/logs/HEAD");
            let prev_head_log = fs.read_str(&head_log).unwrap_or_default();
            fs.write_str(&head_log, &format!("{prev_head_log}{entry_line}"));
            if update_ref != "HEAD" {
                let ref_log = format!("{gdir}/logs/{update_ref}");
                let prev_ref_log = fs.read_str(&ref_log).unwrap_or_default();
                fs.write_str(&ref_log, &format!("{prev_ref_log}{entry_line}"));
            }
            GitRefManager::write_ref(fs, &gdir, update_ref, &oid)?;
        }
        Ok(oid)
    })
}

pub(crate) fn reset_worktree(
    fs: &MemoryFs,
    dir: &str,
    gitdir: &str,
    target: &BTreeMap<String, TreeEntry>,
    keep: bool,
) -> Result<(), GitError> {
    let head = get_head_tree_map(fs, gitdir, "HEAD")?;
    let changed = GitIndexManager::acquire(fs, gitdir, |index| {
        let unmerged = index.unmerged_paths();
        if keep && !unmerged.is_empty() {
            return Err(GitError::checkout_conflict(unmerged));
        }
        let entries = index.entries_map();
        let paths: BTreeSet<_> = entries.keys().chain(head.keys()).chain(target.keys()).collect();
        let mut changed = Vec::new();
        for path in paths {
            let staged = entries.get(path);
            let previous = head.get(path);
            let next = target.get(path);
            let staged_value = staged.map(|entry| (entry.oid.as_str(), format!("{:06o}", entry.mode)));
            let previous_value = previous.map(|entry| (entry.oid.as_str(), entry.mode.clone()));
            let next_value = next.map(|entry| (entry.oid.as_str(), entry.mode.clone()));
            let conflicted = unmerged.contains(path);
            if !conflicted && (staged_value == next_value || (keep && previous_value == next_value)) {
                continue;
            }
            let working = compute_workdir_oid(fs, dir, gitdir, path);
            let working_value = working.as_ref().map(|(oid, stat)|
                (oid.as_str(), format!("{:06o}", crate::utils::normalize_mode(stat.mode))));
            let full = join(&[dir, path]);
            let gitlink = next.or(previous).is_some_and(|entry| entry.mode == "160000");
            if (keep && staged_value != previous_value)
                || (!conflicted && working_value.is_some() && working_value != staged_value)
                || (!gitlink && fs.lstat(&full).is_ok_and(|stat| stat.is_directory())) {
                return Err(GitError::checkout_conflict(vec![path.clone()]));
            }
            assert_no_symlink_in_leading_path(fs, dir, path)?;
            if next.is_some() {
                let mut parent = path.as_str();
                while let Some((prefix, _)) = parent.rsplit_once('/') {
                    if fs.lstat(&join(&[dir, prefix])).is_ok_and(|stat| !stat.is_directory())
                        && !(entries.contains_key(prefix) && !target.contains_key(prefix)) {
                        return Err(GitError::checkout_conflict(vec![prefix.to_string()]));
                    }
                    parent = prefix;
                }
            }
            // Load every blob before changing any working file.
            let blob = next.filter(|entry| entry.mode != "160000")
                .map(|entry| read_blob(fs, gitdir, &entry.oid, None).map(|result| result.blob))
                .transpose()?;
            changed.push((path.clone(), blob));
        }
        Ok(changed)
    })?;
    for (path, _) in &changed {
        if !fs.lstat(&join(&[dir, path])).is_ok_and(|stat| stat.is_directory()) {
            let _ = fs.unlink(&join(&[dir, path]));
        }
    }
    for (path, blob) in changed {
        let Some(entry) = target.get(&path) else { continue; };
        let full = join(&[dir, &path]);
        if entry.mode == "160000" {
            let _ = fs.mkdir(&full);
        } else if entry.mode == "120000" {
            fs.writelink(&full, blob.as_ref().unwrap())
                .map_err(|error| GitError::internal(&error.message))?;
        } else {
            let mode = u32::from_str_radix(&entry.mode, 8)
                .map_err(|_| GitError::internal("invalid tree mode"))?;
            fs.write_with_mode(&full, blob.as_ref().unwrap(), mode);
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn checkout(
    fs: &MemoryFs,
    dir: &str,
    gitdir: Option<&str>,
    ref_name: Option<&str>,
    filepaths: Option<&[String]>,
    remote: Option<&str>,
    no_checkout: bool,
    no_update_head: bool,
    dry_run: bool,
    force: bool,
    track: bool,
) -> Result<(), GitError> {
    let raw_gdir = gitdir
        .map(|s| s.to_string())
        .unwrap_or_else(|| join(&[dir, ".git"]));
    let gdir = discover_gitdir(fs, &raw_gdir);
    let r = ref_name.unwrap_or("HEAD");
    let rem = remote.unwrap_or("origin");

    let oid = match GitRefManager::resolve(fs, &gdir, r, None) {
        Ok(o) => o,
        Err(e) => {
            if r == "HEAD" {
                return Err(e);
            }
            let remote_ref = format!("{rem}/{r}");
            let remote_oid = GitRefManager::resolve(fs, &gdir, &remote_ref, None)?;
            if track {
                let mut cfg = GitConfigManager::get_stored(fs, &gdir);
                cfg.set(&format!("branch.{r}.remote"), Some(rem));
                cfg.set(&format!("branch.{r}.merge"), Some(&format!("refs/heads/{r}")));
                GitConfigManager::save(fs, &gdir, &cfg);
            }
            GitRefManager::write_ref(fs, &gdir, &format!("refs/heads/{r}"), &remote_oid)?;
            remote_oid
        }
    };

    if !no_checkout {
        let mut target_map = BTreeMap::new();
        if let Err(e) = collect_tree_map(fs, &gdir, &oid, "", &mut target_map) {
            if e.code == ErrorCode::NotFoundError {
                return Err(GitError::commit_not_fetched(r, &oid));
            }
            return Err(e);
        }
        let head_map = get_head_tree_map(fs, &gdir, "HEAD")?;
        let mut staged_deletions = BTreeSet::new();
        let mut unstaged_deletions = BTreeSet::new();

        if !force {
            let mut conflicts = Vec::new();
            if filepaths.is_none() {
                GitIndexManager::acquire(fs, &gdir, |index| {
                    for (path, previous) in &head_map {
                        if !index.entries_map().contains_key(path) {
                            staged_deletions.insert(path.clone());
                            if let Some(target) = target_map.get(path)
                                && (target.oid != previous.oid || target.mode != previous.mode)
                            {
                                conflicts.push(path.clone());
                            }
                        }
                    }
                    for (path, staged) in index.entries_map() {
                        if let Some(previous) = head_map.get(path)
                            && !target_map.contains_key(path)
                            && (staged.oid != previous.oid
                                || format!("{:06o}", staged.mode) != previous.mode)
                        {
                            conflicts.push(path.clone());
                        }
                        if let Some(previous) = head_map.get(path)
                            && let Some(target) = target_map.get(path)
                            && previous.oid == target.oid
                            && previous.mode == target.mode
                            && staged.oid == target.oid
                            && format!("{:06o}", staged.mode) == target.mode
                            && fs.lstat(&join(&[dir, path])).is_err_and(|err| err.code == "ENOENT")
                        {
                            unstaged_deletions.insert(path.clone());
                        }
                        // A staged addition can be the only remaining copy of user data.
                        if !head_map.contains_key(path)
                            && let Some(target) = target_map.get(path)
                            && (staged.oid != target.oid
                                || format!("{:06o}", staged.mode) != target.mode)
                        {
                            conflicts.push(path.clone());
                        }
                    }
                    Ok(())
                })?;
            }
            for (path, target_entry) in &target_map {
                if staged_deletions.contains(path) {
                    continue;
                }
                if let Some(filters) = filepaths
                    && !filters.iter().any(|f| path == f || path.starts_with(&format!("{f}/"))) {
                        continue;
                    }
                if let Some((w_oid, _)) = compute_workdir_oid(fs, dir, &gdir, path) {
                    let h_oid = head_map.get(path).map(|e| e.oid.as_str());
                    if Some(w_oid.as_str()) != h_oid && w_oid != target_entry.oid {
                        conflicts.push(path.clone());
                    }
                }
            }
            for (path, h_entry) in &head_map {
                if !target_map.contains_key(path)
                    && !staged_deletions.contains(path)
                    && let Some((w_oid, _)) = compute_workdir_oid(fs, dir, &gdir, path)
                        && w_oid != h_entry.oid {
                            conflicts.push(path.clone());
                        }
            }
            if !conflicts.is_empty() {
                conflicts.sort();
                conflicts.dedup();
                return Err(GitError::checkout_conflict(conflicts));
            }
        }

        if !dry_run {
            for target_entry in target_map.values() {
                if !staged_deletions.contains(&target_entry.path)
                    && !unstaged_deletions.contains(&target_entry.path)
                {
                    assert_no_symlink_in_leading_path(fs, dir, &target_entry.path)?;
                }
            }

            if filepaths.is_none() {
                for (path, h_entry) in &head_map {
                    if !target_map.contains_key(path)
                        && !staged_deletions.contains(path)
                        && h_entry.entry_type != "commit"
                        && h_entry.mode != "160000"
                    {
                        let _ = fs.unlink(&join(&[dir, path]));
                    }
                }
            }

            GitIndexManager::acquire(fs, &gdir, |index| {
                if filepaths.is_none() {
                    if force {
                        index.clear();
                    } else {
                        // Staged additions outside both trees belong to the user,
                        // not the branch being replaced.
                        for entry in index.entries() {
                            if !unstaged_deletions.contains(&entry.path)
                                && (head_map.contains_key(&entry.path)
                                    || target_map.contains_key(&entry.path))
                            {
                                index.delete(&entry.path);
                            }
                        }
                    }
                }
                for (path, entry) in &target_map {
                    // Preserve local deletions when this branch does not change the path.
                    if staged_deletions.contains(path) || unstaged_deletions.contains(path) {
                        continue;
                    }
                    if let Some(filters) = filepaths
                        && !filters.iter().any(|f| path == f || path.starts_with(&format!("{f}/"))) {
                            continue;
                        }
                    let full_path = join(&[dir, path]);
                    if entry.entry_type == "commit" || entry.mode == "160000" {
                        let _ = fs.mkdir(&full_path);
                        if let Ok(mut st) = fs.lstat(&full_path) {
                            st.mode = 0o160000;
                            st.size = 0;
                            index.insert(path, Some(&st), &entry.oid, 0);
                        }
                        continue;
                    }
                    let blob = read_blob(fs, &gdir, &entry.oid, None)?.blob;
                    if entry.mode == "120000" {
                        let _ = fs.writelink(&full_path, &blob);
                    } else {
                        let mode_num = u32::from_str_radix(&entry.mode, 8).unwrap_or(0o100644);
                        fs.write_with_mode(&full_path, &blob, mode_num);
                    }
                    if let Ok(st) = fs.lstat(&full_path) {
                        index.insert(path, Some(&st), &entry.oid, 0);
                    }
                }
                Ok(())
            })?;
        }
    }

    if !no_update_head && !dry_run && filepaths.is_none() {
        let full_ref = GitRefManager::expand(fs, &gdir, r).unwrap_or_else(|_| r.to_string());
        if full_ref.starts_with("refs/heads") {
            GitRefManager::write_symbolic_ref(fs, &gdir, "HEAD", &full_ref)?;
        } else {
            GitRefManager::write_ref(fs, &gdir, "HEAD", &oid)?;
        }
    }

    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MergeReport {
    pub oid: Option<String>,
    pub already_merged: bool,
    pub fast_forward: bool,
    pub merge_commit: bool,
    pub tree: Option<String>,
}

#[allow(clippy::too_many_arguments)]
pub fn merge(
    fs: &MemoryFs,
    dir: Option<&str>,
    gitdir: &str,
    ours: Option<&str>,
    theirs: &str,
    fast_forward: bool,
    fast_forward_only: bool,
    dry_run: bool,
    no_update_branch: bool,
    abort_on_conflict: bool,
    message: Option<&str>,
    author: Option<Author>,
    committer: Option<Author>,
    allow_unrelated_histories: bool,
) -> Result<MergeReport, GitError> {
    let gdir = discover_gitdir(fs, gitdir);
    GitIndexManager::acquire(fs, &gdir, |index| {
        if !index.unmerged_paths().is_empty() {
            return Err(GitError::unmerged_paths(index.unmerged_paths()));
        }
        Ok(())
    })?;
    let our_ref = match ours {
        Some(o) => o.to_string(),
        None => crate::current_branch(fs, &gdir, false, false)?
            .ok_or_else(|| GitError::missing_parameter("ours"))?,
    };
    let our_full = GitRefManager::expand(fs, &gdir, &our_ref)?;
    let their_full = GitRefManager::expand(fs, &gdir, theirs)?;
    let our_oid = GitRefManager::resolve(fs, &gdir, &our_full, None)?;
    let their_oid = GitRefManager::resolve(fs, &gdir, &their_full, None)?;

    if our_oid == their_oid {
        return Ok(MergeReport {
            oid: Some(our_oid),
            already_merged: true,
            fast_forward: false,
            merge_commit: false,
            tree: None,
        });
    }

    let base_oid = recursive_merge_base(fs, &gdir, &our_oid, &their_oid)?;
    if base_oid.is_none() && !allow_unrelated_histories {
        return Err(GitError::new(
            ErrorCode::UnrelatedHistoriesError,
            "refusing to merge unrelated histories",
            BTreeMap::new(),
        ));
    }

    if base_oid.as_deref() == Some(their_oid.as_str()) {
        return Ok(MergeReport {
            oid: Some(our_oid),
            already_merged: true,
            fast_forward: false,
            merge_commit: false,
            tree: None,
        });
    }

    if fast_forward && base_oid.as_deref() == Some(our_oid.as_str()) {
        if dir.is_some() && !dry_run {
            merge_trees_3way(
                fs, dir, &gdir, &our_oid, Some(&our_oid), &their_oid,
                &our_ref, "base", theirs, abort_on_conflict, false,
            )?;
        }
        if !dry_run && !no_update_branch {
            GitRefManager::write_ref(fs, &gdir, &our_full, &their_oid)?;
        }
        return Ok(MergeReport {
            oid: Some(their_oid),
            already_merged: false,
            fast_forward: true,
            merge_commit: false,
            tree: None,
        });
    }

    if fast_forward_only {
        return Err(GitError::fast_forward());
    }

    let our_name = our_full.trim_start_matches("refs/heads/");
    let their_name = their_full.trim_start_matches("refs/heads/").trim_start_matches("refs/remotes/");

    let (merged_tree_oid, conflict_paths) = merge_trees_3way(
        fs,
        dir,
        &gdir,
        &our_oid,
        base_oid.as_deref(),
        &their_oid,
        our_name,
        "base",
        their_name,
        abort_on_conflict,
        dry_run,
    )?;

    if !conflict_paths.is_empty() {
        if !abort_on_conflict && !dry_run {
            fs.write_str(&join(&[&gdir, "MERGE_HEAD"]), &format!("{their_oid}\n"));
            fs.write_str(&join(&[&gdir, "MERGE_MODE"]), "");
            let msg = message
                .map(|s| s.to_string())
                .unwrap_or_else(|| format!("Merge branch '{their_name}' into {our_name}\n"));
            fs.write_str(&join(&[&gdir, "MERGE_MSG"]), &msg);
        }
        return Err(GitError::merge_conflict(
            conflict_paths,
            Vec::new(),
            Vec::new(),
            Vec::new(),
        ));
    }

    let final_msg = message
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("Merge branch '{their_name}' into {our_name}\n"));

    if no_update_branch {
        return Ok(MergeReport { oid: None, already_merged: false, fast_forward: false, merge_commit: false, tree: Some(merged_tree_oid) });
    }

    let merge_commit_oid = commit(
        fs,
        &gdir,
        Some(&final_msg),
        author,
        committer,
        false,
        dry_run,
        no_update_branch,
        false,
        Some(&our_full),
        Some(&[our_oid, their_oid]),
        Some(&merged_tree_oid),
    )?;

    Ok(MergeReport {
        oid: Some(merge_commit_oid),
        already_merged: false,
        fast_forward: false,
        merge_commit: true,
        tree: Some(merged_tree_oid),
    })
}

/// Merge all requested heads, publishing the combined tree only after every merge succeeds.
#[allow(clippy::too_many_arguments)]
pub fn merge_many(
    fs: &MemoryFs,
    dir: Option<&str>,
    gitdir: &str,
    theirs: &[String],
    fast_forward: bool,
    fast_forward_only: bool,
    no_update_branch: bool,
    message: Option<&str>,
    author: Option<Author>,
    committer: Option<Author>,
    allow_unrelated_histories: bool,
) -> Result<MergeReport, GitError> {
    if theirs.is_empty() {
        return Err(GitError::missing_parameter("theirs"));
    }
    let gdir = discover_gitdir(fs, gitdir);
    let our_oid = GitRefManager::resolve(fs, &gdir, "HEAD", None)?;
    let mut heads = Vec::new();
    for target in theirs {
        let oid = GitRefManager::resolve(fs, &gdir, target, None)?;
        if !heads.contains(&oid) {
            heads.push(oid);
        }
    }
    // Redundant heads must not prevent a fast-forward or create duplicate parents.
    let mut independent = Vec::new();
    for head in &heads {
        let mut redundant = head == &our_oid || is_descendent(fs, &gdir, &our_oid, head, None)?;
        for other in &heads {
            if !redundant && other != head {
                redundant = is_descendent(fs, &gdir, other, head, None)?;
            }
        }
        if !redundant {
            independent.push(head.clone());
        }
    }
    if independent.len() < 2 {
        return merge(
            fs, dir, &gdir, if no_update_branch { Some("HEAD") } else { None }, independent.first().unwrap_or(&our_oid),
            fast_forward, fast_forward_only, false, no_update_branch, false,
            message, author, committer, allow_unrelated_histories,
        );
    }
    if fast_forward_only {
        return Err(GitError::fast_forward());
    }

    let mut parents = vec![our_oid.clone()];
    if fast_forward {
        for head in &independent {
            if is_descendent(fs, &gdir, head, &our_oid, None)? {
                parents.clear();
                break;
            }
        }
    }
    parents.extend(independent.iter().cloned());

    // Build intermediate commits only in the object database. In particular, a
    // conflict in a later head must not leave earlier heads merged into HEAD.
    let mut combined = our_oid.clone();
    for head in &independent {
        let report = merge(
            fs, None, &gdir, Some(&combined), head, true, false, false, true, true,
            message, author.clone(), committer.clone(), allow_unrelated_histories,
        )?;
        if let Some(oid) = report.oid {
            combined = oid;
        } else {
            let mut virtual_commit = read_commit(fs, &gdir, &combined)?.commit;
            virtual_commit.tree = report.tree.expect("a merged tree without a commit");
            virtual_commit.parent = vec![combined, head.clone()];
            virtual_commit.gpgsig = None;
            combined = write_commit(fs, &gdir, &virtual_commit)?;
        }
    }
    let (tree, _) = merge_trees_3way(
        fs, dir, &gdir, &our_oid, Some(&our_oid), &combined,
        "HEAD", "base", "merged heads", true, false,
    )?;
    if no_update_branch {
        return Ok(MergeReport {
            oid: None, already_merged: false, fast_forward: false,
            merge_commit: false, tree: Some(tree),
        });
    }
    let default_message = format!("Merge branches {}\n", theirs.join(", "));
    let oid = commit(
        fs, &gdir, Some(message.unwrap_or(&default_message)), author, committer,
        false, false, false, false, None, Some(&parents), Some(&tree),
    )?;
    Ok(MergeReport {
        oid: Some(oid), already_merged: false, fast_forward: false,
        merge_commit: true, tree: Some(tree),
    })
}

pub(crate) fn recursive_merge_base(
    fs: &MemoryFs,
    gitdir: &str,
    ours: &str,
    theirs: &str,
) -> Result<Option<String>, GitError> {
    let mut bases = find_merge_base(fs, gitdir, &[ours.to_string(), theirs.to_string()])?;
    // A stable order makes the virtual ancestor independent of parent traversal order.
    bases.sort();
    let Some(mut base) = bases.first().cloned() else {
        return Ok(None);
    };
    for next in bases.into_iter().skip(1) {
        let ancestor = recursive_merge_base(fs, gitdir, &base, &next)?;
        // Keep conflicts in the virtual tree; only conflicts between the final tips
        // belong in the user's index and worktree.
        let (tree, _) = merge_trees_3way(
            fs,
            None,
            gitdir,
            &base,
            ancestor.as_deref(),
            &next,
            "Temporary merge branch 1",
            "merged common ancestors",
            "Temporary merge branch 2",
            false,
            false,
        )?;
        let mut virtual_commit = read_commit(fs, gitdir, &base)?.commit;
        virtual_commit.tree = tree;
        virtual_commit.parent = vec![base, next];
        virtual_commit.message = "merged common ancestors\n".to_string();
        virtual_commit.gpgsig = None;
        base = write_commit(fs, gitdir, &virtual_commit)?;
    }
    Ok(Some(base))
}

// Only pair unique deleted blobs with unique additions; copies and ambiguous matches
// must retain the ordinary per-path merge behavior.
fn exact_renames(
    base: &BTreeMap<String, TreeEntry>,
    side: &BTreeMap<String, TreeEntry>,
) -> BTreeMap<String, String> {
    let mut deleted: BTreeMap<&str, Vec<&String>> = BTreeMap::new();
    let mut added: BTreeMap<&str, Vec<&String>> = BTreeMap::new();
    for (path, entry) in base {
        if entry.entry_type == "blob" && !side.contains_key(path) {
            deleted.entry(&entry.oid).or_default().push(path);
        }
    }
    for (path, entry) in side {
        if entry.entry_type == "blob" && !base.contains_key(path) {
            added.entry(&entry.oid).or_default().push(path);
        }
    }
    deleted
        .into_iter()
        .filter_map(|(oid, sources)| {
            let destinations = added.get(oid)?;
            if sources.len() == 1 && destinations.len() == 1 {
                Some((sources[0].clone(), destinations[0].clone()))
            } else {
                None
            }
        })
        .collect()
}

#[allow(clippy::too_many_arguments)]
// Without a worktree directory, merge only into objects and leave repository state untouched.
pub(crate) fn merge_trees_3way(
    fs: &MemoryFs,
    dir: Option<&str>,
    gitdir: &str,
    our_commit_oid: &str,
    base_commit_oid: Option<&str>,
    their_commit_oid: &str,
    our_label: &str,
    base_label: &str,
    their_label: &str,
    abort_on_conflict: bool,
    dry_run: bool,
) -> Result<(String, Vec<String>), GitError> {
    let mut our_map = BTreeMap::new();
    collect_tree_map(fs, gitdir, our_commit_oid, "", &mut our_map)?;
    let mut their_map = BTreeMap::new();
    collect_tree_map(fs, gitdir, their_commit_oid, "", &mut their_map)?;
    let mut base_map = BTreeMap::new();
    if let Some(b_oid) = base_commit_oid {
        collect_tree_map(fs, gitdir, b_oid, "", &mut base_map)?;
    }

    let mut conflicts: Vec<String> = Vec::new();
    // Object-only merges can align renamed paths without changing worktree/index
    // bookkeeping, which still needs the original paths for its safety checks.
    if dir.is_none() {
        let our_renames = exact_renames(&base_map, &our_map);
        let their_renames = exact_renames(&base_map, &their_map);
        let sources: BTreeSet<_> = our_renames.keys().chain(their_renames.keys()).collect();
        for source in sources {
            match (our_renames.get(source), their_renames.get(source)) {
                (Some(ours), Some(theirs)) if ours != theirs => {
                    base_map.remove(source);
                    conflicts.extend([source.clone(), ours.clone(), theirs.clone()]);
                }
                (ours, theirs) => {
                    let destination = ours.or(theirs).unwrap();
                    let other = if ours.is_some() {
                        &mut their_map
                    } else {
                        &mut our_map
                    };
                    // An independently added destination needs a separate add/add merge.
                    if (ours.is_none() || theirs.is_none()) && other.contains_key(destination) {
                        continue;
                    }
                    let mut base = base_map.remove(source).unwrap();
                    if let Some(mut entry) = other.remove(source) {
                        entry.path = destination.clone();
                        other.insert(destination.clone(), entry);
                    } else if ours.is_none() || theirs.is_none() {
                        conflicts.push(destination.clone());
                        continue;
                    }
                    base.path = destination.clone();
                    base_map.insert(destination.clone(), base);
                }
            }
        }
    }

    let mut all_paths = BTreeSet::new();
    for k in our_map.keys().chain(their_map.keys()).chain(base_map.keys()) {
        all_paths.insert(k.clone());
    }

    // Check every path before publishing even the first conflict marker or index entry.
    // Paths unchanged by the incoming side must retain their local worktree and index state.
    if let Some(d) = dir {
        GitIndexManager::acquire(fs, gitdir, |index| {
            let entries: BTreeMap<_, _> = index.entries().into_iter()
                .map(|entry| (entry.path.clone(), entry)).collect();
            let mut overwritten = Vec::new();
            for path in &all_paths {
                let ours = our_map.get(path);
                let theirs = their_map.get(path);
                if ours == theirs || base_map.get(path) == theirs {
                    continue;
                }
                let expected = ours.map(|entry| (entry.oid.as_str(), entry.mode.clone()));
                let staged = entries.get(path).map(|entry| (entry.oid.as_str(), format!("{:06o}", entry.mode)));
                let working = compute_workdir_oid(fs, d, gitdir, path);
                let actual = if ours.is_some_and(|entry| entry.entry_type == "commit") {
                    staged.clone()
                } else {
                    working.as_ref().map(|(oid, stat)|
                        (oid.as_str(), format!("{:06o}", crate::utils::normalize_mode(stat.mode))))
                };
                if staged != expected || actual != expected
                    || (fs.lstat(&join(&[d, path])).is_ok_and(|stat| stat.is_directory())
                        && !theirs.or(ours).is_some_and(|entry| entry.entry_type == "commit")) {
                    overwritten.push(path.clone());
                }
                if theirs.is_some() {
                    assert_no_symlink_in_leading_path(fs, d, path)?;
                    let mut parent = path.as_str();
                    while let Some((prefix, _)) = parent.rsplit_once('/') {
                        if fs.lstat(&join(&[d, prefix])).is_ok_and(|stat| !stat.is_directory())
                            && !(our_map.contains_key(prefix) && !their_map.contains_key(prefix)) {
                            overwritten.push(prefix.to_string());
                        }
                        parent = prefix;
                    }
                }
            }
            if !overwritten.is_empty() {
                overwritten.sort();
                overwritten.dedup();
                return Err(GitError::checkout_conflict(overwritten));
            }
            Ok(())
        })?;
    }

    let mut final_entries: Vec<(String, TreeEntry)> = Vec::new();

    for path in all_paths {
        let o = our_map.get(&path);
        let b = base_map.get(&path);
        let t = their_map.get(&path);

        if o == t {
            if let Some(entry) = o {
                final_entries.push((path, entry.clone()));
            }
        } else if o == b {
            if let Some(entry) = t {
                final_entries.push((path, entry.clone()));
            }
        } else if t == b {
            if let Some(entry) = o {
                final_entries.push((path, entry.clone()));
            }
        } else {
            // Both modified or modify/delete conflict
            let mut conflict_content = None;
            match (o, t) {
                (Some(o_ent), Some(t_ent)) => {
                    // Content and executable mode can change independently on either side.
                    let mode = if b.is_some_and(|entry| entry.mode == o_ent.mode) {
                        &t_ent.mode
                    } else {
                        &o_ent.mode
                    };
                    let b_oid = b.map(|entry| entry.oid.as_str());
                    let content = if o_ent.oid == t_ent.oid || Some(t_ent.oid.as_str()) == b_oid {
                        Some(o_ent)
                    } else if Some(o_ent.oid.as_str()) == b_oid {
                        Some(t_ent)
                    } else {
                        None
                    };
                    if let Some(entry) = content {
                        let mut entry = entry.clone();
                        entry.mode = mode.clone();
                        final_entries.push((path, entry));
                        continue;
                    }
                    let o_bytes = read_blob(fs, gitdir, &o_ent.oid, None)?.blob;
                    let t_bytes = read_blob(fs, gitdir, &t_ent.oid, None)?.blob;
                    let b_bytes = if let Some(b_ent) = b {
                        read_blob(fs, gitdir, &b_ent.oid, None)?.blob
                    } else {
                        Vec::new()
                    };
                    if is_binary(&o_bytes) || is_binary(&t_bytes) || is_binary(&b_bytes) {
                        conflict_content = Some(o_bytes);
                    } else {
                        let merged = merge_file_bytes(
                            [base_label, our_label, their_label],
                            [&b_bytes, &o_bytes, &t_bytes],
                        );
                        if merged.clean_merge {
                            let merged_oid = _write_object(
                                fs,
                                gitdir,
                                "blob",
                                &merged.merged_bytes,
                                "content",
                                None,
                                dry_run,
                            )?;
                            final_entries.push((
                                path.clone(),
                                TreeEntry {
                                    mode: mode.clone(),
                                    path: path.clone(),
                                    oid: merged_oid,
                                    entry_type: "blob".to_string(),
                                },
                            ));
                        } else {
                            conflict_content = Some(merged.merged_bytes);
                        }
                    }
                }
                _ => {
                    if let Some(entry) = o.or(t) {
                        conflict_content = Some(read_blob(fs, gitdir, &entry.oid, None)?.blob);
                    }
                }
            }
            if let Some(content) = conflict_content {
                conflicts.push(path.clone());
                if dir.is_none() {
                    if let Some(entry) = o.or(t) {
                        let mut entry = entry.clone();
                        entry.oid = _write_object(fs, gitdir, "blob", &content, "content", None, dry_run)?;
                        final_entries.push((path.clone(), entry));
                    }
                } else if !abort_on_conflict && !dry_run && let Some(d) = dir {
                    let mode = o.or(t).map(|entry| entry.mode.as_str()).unwrap_or("100644");
                    fs.write_with_mode(
                        &join(&[d, &path]),
                        &content,
                        u32::from_str_radix(mode, 8).unwrap_or(0o100644),
                    );
                    GitIndexManager::acquire(fs, gitdir, |index| {
                        index.delete(&path);
                        for (stage, entry) in [(1, b), (2, o), (3, t)] {
                            if let Some(entry) = entry {
                                let stat = FileStat {
                                    kind: NodeKind::File,
                                    mode: u32::from_str_radix(&entry.mode, 8).unwrap_or(0o100644),
                                    size: 0,
                                    ino: 0,
                                    dev: 0,
                                    uid: 0,
                                    gid: 0,
                                    ctime_seconds: 0,
                                    ctime_nanoseconds: 0,
                                    mtime_seconds: 0,
                                    mtime_nanoseconds: 0,
                                };
                                index.insert(&path, Some(&stat), &entry.oid, stage);
                            }
                        }
                        Ok(())
                    })?;
                }
            }
        }
    }

    let merged_tree_oid = if conflicts.is_empty() || dir.is_none() {
        write_directory_tree_recursive(fs, gitdir, &final_entries, "", dry_run)?
    } else {
        crate::ObjectFormat::from_repo(fs, gitdir).empty_tree().to_string()
    };
    if !dry_run && (conflicts.is_empty() || !abort_on_conflict)
        && let Some(d) = dir {
            GitIndexManager::acquire(fs, gitdir, |index| {
                let kept: BTreeSet<_> = final_entries.iter().map(|(path, _)| path).collect();
                for (path, entry) in &our_map {
                    if !kept.contains(path) && !conflicts.contains(path) {
                        if entry.entry_type != "commit" {
                            let _ = fs.unlink(&join(&[d, path]));
                        }
                        index.delete(path);
                    }
                }
                for (path, entry) in &final_entries {
                    if our_map.get(path) == Some(entry) {
                        continue;
                    }
                    let full = join(&[d, path]);
                    if entry.entry_type == "commit" {
                        let _ = fs.mkdir(&full);
                        if let Ok(mut st) = fs.lstat(&full) {
                            st.mode = 0o160000;
                            st.size = 0;
                            index.insert(path, Some(&st), &entry.oid, 0);
                        }
                        continue;
                    }
                    let blob = read_blob(fs, gitdir, &entry.oid, None)?.blob;
                    if entry.mode == "120000" {
                        let _ = fs.writelink(&full, &blob);
                    } else {
                        let mode_num = u32::from_str_radix(&entry.mode, 8).unwrap_or(0o100644);
                        fs.write_with_mode(&full, &blob, mode_num);
                    }
                    if let Ok(st) = fs.lstat(&full) {
                        index.insert(path, Some(&st), &entry.oid, 0);
                    }
                }
                Ok(())
            })?;
        }

    if !conflicts.is_empty() && !abort_on_conflict && !dry_run
        && let Some(root) = dir && crate::cli_rerere::enabled(fs, gitdir) {
        crate::cli_rerere::run(fs, root, gitdir, &[])?;
    }
    Ok((merged_tree_oid, conflicts))
}

pub fn fast_forward(
    fs: &MemoryFs,
    dir: &str,
    gitdir: Option<&str>,
    ref_name: Option<&str>,
    their_ref: &str,
    force: bool,
) -> Result<String, GitError> {
    let raw_gdir = gitdir
        .map(|s| s.to_string())
        .unwrap_or_else(|| join(&[dir, ".git"]));
    let gdir = discover_gitdir(fs, &raw_gdir);
    let our_branch = match ref_name {
        Some(r) => r.to_string(),
        None => crate::current_branch(fs, &gdir, false, false)?
            .ok_or_else(|| GitError::missing_parameter("ref"))?,
    };
    let our_full = GitRefManager::expand(fs, &gdir, &our_branch)?;
    let our_oid = GitRefManager::resolve(fs, &gdir, &our_full, None)?;
    let their_oid = GitRefManager::resolve(fs, &gdir, their_ref, None)?;
    if our_oid != their_oid && !is_descendent(fs, &gdir, &their_oid, &our_oid, None)? {
        return Err(GitError::fast_forward());
    }
    if !force {
        merge_trees_3way(
            fs, Some(dir), &gdir, &our_oid, Some(&our_oid), &their_oid,
            &our_branch, "base", their_ref, false, false,
        )?;
        GitRefManager::write_ref(fs, &gdir, &our_full, &their_oid)?;
        GitRefManager::write_symbolic_ref(fs, &gdir, "HEAD", &our_full)?;
        return Ok(their_oid);
    }
    GitRefManager::write_ref(fs, &gdir, &our_full, &their_oid)?;
    checkout(
        fs,
        dir,
        Some(&gdir),
        Some(&our_branch),
        None,
        None,
        false,
        false,
        false,
        force,
        false,
    )?;
    Ok(their_oid)
}

pub fn abort_merge(
    fs: &MemoryFs,
    dir: &str,
    gitdir: Option<&str>,
    commit_ref: Option<&str>,
) -> Result<(), GitError> {
    let raw_gdir = gitdir
        .map(|s| s.to_string())
        .unwrap_or_else(|| join(&[dir, ".git"]));
    let gdir = discover_gitdir(fs, &raw_gdir);
    let target = commit_ref.unwrap_or("HEAD");

    let mut head_map = BTreeMap::new();
    if let Ok(head_oid) = GitRefManager::resolve(fs, &gdir, target, None) {
        let _ = collect_tree_map(fs, &gdir, &head_oid, "", &mut head_map);
    }

    let mut workdir_files = BTreeSet::new();
    let prefix = format!("{dir}/");
    for abs in fs.readdir_deep(dir) {
        if let Some(rel) = abs.strip_prefix(&prefix) {
            if rel == ".git" || rel.starts_with(".git/") {
                continue;
            }
            workdir_files.insert(rel.to_string());
        }
    }

    let (index_map, unmerged_paths) = GitIndexManager::acquire(fs, &gdir, |index| {
        let mut m = BTreeMap::new();
        for e in index.entries() {
            m.insert(e.path.clone(), e.oid.clone());
        }
        let u: BTreeSet<String> = index.unmerged_paths().into_iter().collect();
        Ok((m, u))
    })?;

    let mut all_paths = BTreeSet::new();
    for k in head_map
        .keys()
        .chain(workdir_files.iter())
        .chain(index_map.keys())
        .chain(unmerged_paths.iter())
    {
        all_paths.insert(k.clone());
    }

    let mut resets: Vec<(String, Option<TreeEntry>)> = Vec::new();
    for path in all_paths {
        let h_oid = head_map.get(&path).map(|e| e.oid.clone());
        let s_oid = index_map.get(&path).cloned();
        let w_oid = if workdir_files.contains(&path) {
            compute_workdir_oid(fs, dir, &gdir, &path).map(|(oid, _)| oid)
        } else {
            None
        };

        let staged = w_oid == s_oid;
        let unmerged = unmerged_paths.contains(&path);
        let unmodified = s_oid == h_oid;

        if staged || unmerged {
            resets.push((path.clone(), head_map.get(&path).cloned()));
        } else if unmodified {
            continue;
        } else {
            return Err(GitError::index_reset(&path));
        }
    }

    for f in ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"] {
        let _ = fs.rm(&join(&[&gdir, f]));
    }

    GitIndexManager::acquire(fs, &gdir, |index| {
        for (path, head_entry) in resets {
            let full = join(&[dir, &path]);
            match head_entry {
                None => {
                    let _ = fs.rm(&full);
                    index.delete(&path);
                }
                Some(entry) => {
                    if entry.entry_type == "blob" {
                        let blob = read_blob(fs, &gdir, &entry.oid, None)?.blob;
                        let mode_num = u32::from_str_radix(&entry.mode, 8).unwrap_or(0o100644);
                        fs.write_with_mode(&full, &blob, mode_num);
                        let st = fs.lstat(&full).ok();
                        index.delete(&path);
                        index.insert(&path, st.as_ref(), &entry.oid, 0);
                    }
                }
            }
        }
        Ok(())
    })
}

#[allow(clippy::too_many_arguments)]
pub fn cherry_pick(
    fs: &MemoryFs,
    dir: Option<&str>,
    gitdir: &str,
    oid: &str,
    no_update_branch: bool,
    dry_run: bool,
    abort_on_conflict: bool,
    message: Option<&str>,
    author: Option<Author>,
    committer: Option<Author>,
) -> Result<String, GitError> {
    let gdir = discover_gitdir(fs, gitdir);
    let cp_commit = read_commit(fs, &gdir, oid)?;
    if cp_commit.commit.parent.len() > 1 {
        return Err(GitError::cherry_pick_merge_commit(
            oid,
            cp_commit.commit.parent.len(),
        ));
    }
    let parent_oid = cp_commit.commit.parent.first().map(String::as_str);
    let head_oid = GitRefManager::resolve(fs, &gdir, "HEAD", None)?;

    // No-commit picks apply to the current index, including earlier picks and staged changes.
    let our_tree = if no_update_branch {
        GitIndexManager::acquire(fs, &gdir, |index| {
            if !index.unmerged_paths().is_empty() {
                return Err(GitError::unmerged_paths(index.unmerged_paths()));
            }
            construct_index_tree(fs, &gdir, index, dry_run)
        })?
    } else {
        head_oid.clone()
    };

    let (merged_tree_oid, conflicts) = merge_trees_3way(
        fs,
        dir,
        &gdir,
        &our_tree,
        parent_oid,
        oid,
        "HEAD",
        "parent",
        oid,
        abort_on_conflict,
        dry_run,
    )?;

    if !conflicts.is_empty() {
        return Err(GitError::merge_conflict(
            conflicts,
            Vec::new(),
            Vec::new(),
            Vec::new(),
        ));
    }

    if no_update_branch {
        return Ok(head_oid);
    }

    let final_msg = message.unwrap_or(&cp_commit.commit.message);
    let final_author = author.or(Some(cp_commit.commit.author));
    commit(
        fs,
        &gdir,
        Some(final_msg),
        final_author,
        committer,
        false,
        dry_run,
        no_update_branch,
        false,
        None,
        Some(&[head_oid]),
        Some(&merged_tree_oid),
    )
}

pub fn stash(
    fs: &MemoryFs,
    dir: &str,
    gitdir: Option<&str>,
    op: Option<&str>,
    message: Option<&str>,
    ref_idx: usize,
    filepaths: Option<&[String]>,
) -> Result<Option<String>, GitError> {
    let raw_gdir = gitdir
        .map(|s| s.to_string())
        .unwrap_or_else(|| join(&[dir, ".git"]));
    let gdir = discover_gitdir(fs, &raw_gdir);
    let stash_mgr = GitStashManager::new(dir, Some(&gdir));
    let operation = op.unwrap_or("push");

    match operation {
        "push" | "push-staged" | "push-untracked" | "create" => {
            let staged_only = operation == "push-staged";
            let author = crate::environment::configured_identity(fs, &gdir, "AUTHOR")?;
            let committer = crate::environment::configured_identity(fs, &gdir, "COMMITTER")?;
            let branch = crate::current_branch(fs, &gdir, false, false)?
                .unwrap_or_else(|| "HEAD".to_string());
            let head_oid = GitRefManager::resolve(fs, &gdir, "HEAD", None)?;
            let head_commit = read_commit(fs, &gdir, &head_oid)?;

            let mut matrix = status_matrix(fs, dir, Some(&gdir), None, filepaths)?;
            if operation != "push-untracked" {
                matrix.retain(|(_, h, _, s)| *h != 0 || *s != 0);
            }
            let has_changes = matrix.iter().any(|(_, h, w, s)| {
                if staged_only { h != s } else { !(*h == 1 && *w == 1 && *s == 1) }
            });
            if !has_changes {
                return Ok(None);
            }

            let head_map = get_head_tree_map(fs, &gdir, "HEAD")?;
            let selected: BTreeSet<_> = matrix.iter().map(|(path, _, _, _)| path.clone()).collect();
            let mut workdir_entries: Vec<_> = head_map.iter()
                .filter(|(path, _)| !selected.contains(*path))
                .map(|(path, entry)| (path.clone(), entry.clone()))
                .collect();
            for (path, _, w, _) in &matrix {
                if *w != 0
                    && let Some((_, st)) = compute_workdir_oid(fs, dir, &gdir, path) {
                        let bytes = fs.read(&join(&[dir, path])).unwrap_or_default();
                        let b_oid = write_blob(fs, &gdir, &bytes)?;
                        workdir_entries.push((
                            path.clone(),
                            TreeEntry {
                                mode: format!("{:06o}", st.mode),
                                path: path.clone(),
                                oid: b_oid,
                                entry_type: "blob".to_string(),
                            },
                        ));
                    }
            }
            let workdir_tree = write_directory_tree_recursive(fs, &gdir, &workdir_entries, "", false)?;
            let index_tree = GitIndexManager::acquire(fs, &gdir, |index| {
                construct_index_tree(fs, &gdir, index, false)
            })?;
            let index_commit_oid = write_commit(fs, &gdir, &CommitObject {
                message: format!("index on {branch}: {}\n", &head_oid[0..7]),
                tree: index_tree.clone(),
                parent: vec![head_oid.clone()],
                author: author.clone(),
                committer: committer.clone(),
                gpgsig: None,
            })?;
            let stash_tree = if staged_only {
                index_tree
            } else {
                workdir_tree.clone()
            };
            let message = message.unwrap_or("").trim();
            let stash_msg = if message.is_empty() {
                format!(
                    "WIP on {branch}: {} {}",
                    &head_oid[0..7],
                    head_commit.commit.message.lines().next().unwrap_or("")
                )
            } else {
                format!("On {branch}: {message}")
            };
            let stash_commit_obj = CommitObject {
                message: format!("{stash_msg}\n"),
                tree: stash_tree.clone(),
                parent: vec![head_oid.clone(), index_commit_oid],
                author,
                committer: committer.clone(),
                gpgsig: None,
            };
            let stash_commit_oid = write_commit(fs, &gdir, &stash_commit_obj)?;
            if operation != "create" {
                stash_mgr.write_stash_reflog_entry(fs, &stash_commit_oid, &stash_msg, &committer)?;
                stash_mgr.write_stash_ref(fs, &stash_commit_oid)?;
                if staged_only {
                    // Remove the index delta from the working tree, retaining later edits.
                    // Compute the whole result before touching files so conflicts cannot lose work.
                    let (remaining_tree, conflicts) = merge_trees_3way(
                        fs, None, &gdir, &workdir_tree, Some(&stash_tree), &head_oid,
                        "Working tree", "Index", "HEAD", true, false,
                    )?;
                    if !conflicts.is_empty() {
                        return Err(GitError::checkout_conflict(conflicts));
                    }
                    let mut remaining = BTreeMap::new();
                    collect_tree_map(fs, &gdir, &remaining_tree, "", &mut remaining)?;
                    for (path, h, _, s) in &matrix {
                        if h == s { continue; }
                        assert_no_symlink_in_leading_path(fs, dir, path)?;
                    }
                    for (path, h, _, s) in &matrix {
                        if h == s { continue; }
                        let full = join(&[dir, path]);
                        if let Some(entry) = remaining.get(path) {
                            if entry.entry_type != "commit" {
                                let blob = read_blob(fs, &gdir, &entry.oid, None)?.blob;
                                if entry.mode == "120000" {
                                    fs.writelink(&full, &blob).map_err(|e| GitError::internal(&e.message))?;
                                } else {
                                    fs.write_with_mode(&full, &blob, u32::from_str_radix(&entry.mode, 8).unwrap_or(0o100644));
                                }
                            }
                        } else {
                            let _ = fs.unlink(&full);
                        }
                        reset_index(fs, Some(dir), &gdir, path, Some("HEAD"))?;
                    }
                } else {
                    checkout(
                        fs,
                        dir,
                        Some(&gdir),
                        Some(&branch),
                        filepaths.map(|_| selected.iter().cloned().collect::<Vec<_>>()).as_deref(),
                        None,
                        false,
                        false,
                        false,
                        true,
                        false,
                    )?;
                    GitIndexManager::acquire(fs, &gdir, |index| {
                        for path in &selected {
                            if !head_map.contains_key(path) {
                                index.delete(path);
                                let _ = fs.unlink(&join(&[dir, path]));
                            }
                        }
                        Ok(())
                    })?;
                }
            }
            Ok(Some(stash_commit_oid))
        }
        "list" => {
            let entries = stash_mgr.read_stash_reflogs(fs, true);
            Ok(Some(entries.join("\n")))
        }
        "apply" | "apply-index" => {
            let entries = stash_mgr.read_stash_reflogs(fs, false);
            if ref_idx >= entries.len() {
                return Err(GitError::invalid_ref_name(&format!("stash@{{{ref_idx}}}"), "stash@{0}"));
            }
            let line = &entries[ref_idx];
            if let Some(sha) = line.split_whitespace().nth(1) {
                let saved = read_commit(fs, &gdir, sha)?;
                let (our_tree, original_entries) = GitIndexManager::acquire(fs, &gdir, |index| {
                    if !index.unmerged_paths().is_empty() {
                        return Err(GitError::unmerged_paths(index.unmerged_paths()));
                    }
                    Ok((construct_index_tree(fs, &gdir, index, false)?, index.entries()))
                })?;
                // Merge the saved index into objects first. An index conflict must
                // leave both the current index and working tree untouched.
                let restored_index = if operation == "apply-index" {
                    let index_parent = saved.commit.parent.get(1)
                        .ok_or_else(|| GitError::internal("stash has no saved index"))?;
                    let (tree, conflicts) = merge_trees_3way(
                        fs, None, &gdir, &our_tree,
                        saved.commit.parent.first().map(String::as_str), index_parent,
                        "Index", "Stash base", "Stashed index", true, false,
                    )?;
                    if !conflicts.is_empty() {
                        return Err(GitError::merge_conflict(
                            conflicts, Vec::new(), Vec::new(), Vec::new(),
                        ));
                    }
                    Some(tree)
                } else {
                    None
                };
                // The stash worktree includes untracked files. Its base and saved
                // index distinguish those from tracked deletions and staged additions.
                let mut tracked_paths: BTreeSet<_> = original_entries.iter()
                    .map(|entry| entry.path.clone()).collect();
                for parent in saved.commit.parent.iter().take(2) {
                    tracked_paths.extend(get_head_tree_map(fs, &gdir, parent)?.into_keys());
                }
                let (_, conflicts) = merge_trees_3way(
                    fs,
                    Some(dir),
                    &gdir,
                    &our_tree,
                    saved.commit.parent.first().map(String::as_str),
                    sha,
                    "Updated upstream",
                    "Stash base",
                    "Stashed changes",
                    false,
                    false,
                )?;
                // Restored untracked files stay out of the index even when a
                // tracked path conflicts; pop must still retain that stash.
                GitIndexManager::acquire(fs, &gdir, |index| {
                    for entry in index.entries() {
                        if !tracked_paths.contains(&entry.path) {
                            index.delete(&entry.path);
                        }
                    }
                    Ok(())
                })?;
                if !conflicts.is_empty() {
                    return Err(GitError::merge_conflict(
                        conflicts, Vec::new(), Vec::new(), Vec::new(),
                    ));
                }
                if let Some(tree) = restored_index {
                    let mut restored = BTreeMap::new();
                    collect_tree_map(fs, &gdir, &tree, "", &mut restored)?;
                    let changed_paths = GitIndexManager::acquire(fs, &gdir, |index| {
                        let current = index.entries_map();
                        let paths: BTreeSet<_> = current.keys().chain(restored.keys()).collect();
                        Ok(paths.into_iter().filter(|path| {
                            let old = current.get(*path).map(|e| (&e.oid, format!("{:06o}", e.mode)));
                            let new = restored.get(*path).map(|e| (&e.oid, e.mode.clone()));
                            old != new
                        }).cloned().collect::<Vec<_>>())
                    })?;
                    for path in changed_paths {
                        reset_index(fs, Some(dir), &gdir, &path, Some(&tree))?;
                    }
                    return Ok(None);
                }
                // A successful apply leaves tracked edits unstaged, retaining the
                // original index and staging only saved tracked additions.
                let changed_paths = GitIndexManager::acquire(fs, &gdir, |index| {
                    Ok(original_entries.iter().filter(|entry| {
                        index.entries_map().get(&entry.path).is_none_or(|merged|
                            merged.oid != entry.oid || merged.mode != entry.mode)
                    }).map(|entry| entry.path.clone()).collect::<Vec<_>>())
                })?;
                for path in changed_paths {
                    reset_index(fs, Some(dir), &gdir, &path, Some(&our_tree))?;
                }
            }
            Ok(None)
        }
        "drop" => {
            let mut entries = stash_mgr.read_stash_reflogs(fs, false);
            if ref_idx >= entries.len() {
                return Err(GitError::invalid_ref_name(&format!("stash@{{{ref_idx}}}"), "stash@{0}"));
            }
            entries.remove(ref_idx);
            let reflog_path = stash_mgr.ref_logs_stash_path();
            if entries.is_empty() {
                let _ = fs.rm(&reflog_path);
                let _ = fs.rm(&join(&[&gdir, "refs/stash"]));
            } else {
                let next_sha = entries[0].split_whitespace().nth(1).unwrap_or("").to_string();
                entries.reverse();
                // Like native stash drop's reflog --rewrite, reconnect the chain
                // after removing a record, including the oldest entry's zero OID.
                let mut previous = "0".repeat(next_sha.len());
                for entry in &mut entries {
                    if let Some((_, rest)) = entry.split_once(' ') {
                        let oid = rest.split_whitespace().next().unwrap_or("").to_string();
                        *entry = format!("{previous} {rest}");
                        previous = oid;
                    }
                }
                fs.write_str(&reflog_path, &format!("{}\n", entries.join("\n")));
                if !next_sha.is_empty() {
                    stash_mgr.write_stash_ref(fs, &next_sha)?;
                }
            }
            Ok(None)
        }
        "pop" | "pop-index" => {
            let apply = if operation == "pop-index" { "apply-index" } else { "apply" };
            stash(fs, dir, Some(&gdir), Some(apply), None, ref_idx, None)?;
            stash(fs, dir, Some(&gdir), Some("drop"), None, ref_idx, None)?;
            Ok(None)
        }
        "clear" => {
            let _ = fs.rm(&stash_mgr.ref_logs_stash_path());
            let _ = fs.rm(&join(&[&gdir, "refs/stash"]));
            Ok(None)
        }
        other => Err(GitError::internal(&format!("Unknown stash op: {other}"))),
    }
}
