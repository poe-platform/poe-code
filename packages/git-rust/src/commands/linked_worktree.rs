use std::collections::BTreeMap;

use crate::commands::worktree::collect_tree_map;
use crate::errors::GitError;
use crate::fs::{MemoryFs, NodeKind, assert_no_symlink_in_leading_path, discover_gitdir};
use crate::managers::{GitConfigManager, GitIgnoreManager, GitRefManager};
use crate::models::GitIndex;
use crate::utils::{dirname, join, normalize_mode, normalize_path};

/// Remove a clean, unlocked linked worktree owned by this repository.
/// Forced removal is deliberately unsupported.
pub fn remove_worktree(fs: &MemoryFs, gitdir: &str, path: &str) -> Result<(), GitError> {
    let path = normalize_path(path).trim_end_matches('/').to_string();
    let common_file = join(&[gitdir, "commondir"]);
    let common = match fs.lstat(&common_file) {
        Ok(_) => {
            let value = fs
                .read_str(&common_file)
                .ok_or_else(|| GitError::internal("cannot read commondir"))?;
            if value.trim().starts_with('/') {
                normalize_path(value.trim())
            } else {
                join(&[gitdir, value.trim()])
            }
        }
        Err(e) if e.code == "ENOENT" => normalize_path(gitdir),
        Err(e) => return Err(GitError::internal(&e.message)),
    };
    let dotgit = join(&[&path, ".git"]);
    let metadata = normalize_path(&discover_gitdir(fs, &dotgit));
    if !path.starts_with('/')
        || common == path
        || common.starts_with(&format!("{path}/"))
        || path.starts_with(&format!("{common}/"))
        || dirname(&metadata) != join(&[&common, "worktrees"])
    {
        return Err(GitError::internal(
            "not a linked worktree of this repository",
        ));
    }
    // Refuse aliases in owning paths; cleanup must not reach another root.
    for (name, kind) in [
        (&path, NodeKind::Directory),
        (&dotgit, NodeKind::File),
        (&metadata, NodeKind::Directory),
    ] {
        assert_no_symlink_in_leading_path(fs, "", name)?;
        if fs
            .lstat(name)
            .map_err(|e| GitError::internal(&e.message))?
            .kind
            != kind
        {
            return Err(GitError::internal("invalid linked worktree ownership"));
        }
    }
    let backlink = fs
        .read_str(&join(&[&metadata, "gitdir"]))
        .ok_or_else(|| GitError::internal("cannot read worktree gitdir"))?;
    let owner = fs
        .read_str(&join(&[&metadata, "commondir"]))
        .ok_or_else(|| GitError::internal("cannot read worktree commondir"))?;
    let owner = if owner.trim().starts_with('/') {
        normalize_path(owner.trim())
    } else {
        join(&[&metadata, owner.trim()])
    };
    if normalize_path(backlink.trim()) != dotgit || owner != common {
        return Err(GitError::internal("inconsistent linked worktree ownership"));
    }
    match fs.lstat(&join(&[&metadata, "locked"])) {
        Ok(_) => return Err(GitError::internal("cannot remove a locked worktree")),
        Err(e) if e.code == "ENOENT" => {}
        Err(e) => return Err(GitError::internal(&e.message)),
    }

    let dirty = || GitError::internal("worktree contains modified or untracked files");
    let oid = GitRefManager::resolve(fs, &metadata, "HEAD", None)?;
    let mut head = BTreeMap::new();
    collect_tree_map(fs, &metadata, &oid, "", &mut head)?;
    let index = GitIndex::from_buffer_with_format(
        &fs.read_file(&join(&[&metadata, "index"]))
            .map_err(|e| GitError::internal(&e.message))?,
        crate::ObjectFormat::from_repo(fs, &metadata),
    )?;
    let entries = index.entries();
    if entries.len() != head.len() {
        return Err(dirty());
    }
    for entry in entries {
        let Some(committed) = head.get(&entry.path) else {
            return Err(dirty());
        };
        if entry.flags.stage != 0
            || entry.oid != committed.oid
            || format!("{:06o}", entry.mode) != committed.mode
            || committed.entry_type != "blob"
        {
            return Err(dirty());
        }
    }

    // Inventory both trees before mutation. lstat keeps symlink targets outside
    // the inventory, including the registration's shared objects and refs.
    let worktree_paths = directory_paths(fs, &path)?;
    let metadata_paths = directory_paths(fs, &metadata)?;
    let prefix = format!("{path}/");
    let autocrlf = GitConfigManager::get(fs, &metadata)
        .get("core.autocrlf")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    for (full, kind) in &worktree_paths {
        if full == &path || full == &dotgit {
            continue;
        }
        let relative = full.strip_prefix(&prefix).ok_or_else(dirty)?;
        if *kind == NodeKind::Directory {
            continue;
        }
        let Some(committed) = head.remove(relative) else {
            if relative.split('/').any(|part| part == ".git")
                || !GitIgnoreManager::is_ignored(fs, &path, Some(&metadata), relative)
            {
                return Err(dirty());
            }
            continue;
        };
        let stat = fs.lstat(full).map_err(|e| GitError::internal(&e.message))?;
        let bytes = if *kind == NodeKind::Symlink {
            fs.readlink(full)
                .map_err(|e| GitError::internal(&e.message))?
        } else {
            fs.read_file_auto_crlf(full, autocrlf).ok_or_else(dirty)?
        };
        if crate::ObjectFormat::from_repo(fs, &metadata).hash_object("blob", &bytes) != committed.oid
            || format!("{:06o}", normalize_mode(stat.mode)) != committed.mode
        {
            return Err(dirty());
        }
    }
    if !head.is_empty() {
        return Err(dirty());
    }
    // Keep the registration if worktree cleanup fails, and report every error.
    remove_paths(fs, worktree_paths)?;
    remove_paths(fs, metadata_paths)
}

fn remove_paths(fs: &MemoryFs, paths: Vec<(String, NodeKind)>) -> Result<(), GitError> {
    for (name, kind) in paths.into_iter().rev() {
        match kind {
            NodeKind::Directory => fs.rmdir(&name),
            _ => fs.unlink(&name),
        }
        .map_err(|e| GitError::internal(&e.message))?;
    }
    Ok(())
}

fn directory_paths(fs: &MemoryFs, root: &str) -> Result<Vec<(String, NodeKind)>, GitError> {
    let mut paths = vec![(root.to_string(), NodeKind::Directory)];
    let mut cursor = 0;
    while cursor < paths.len() {
        if paths[cursor].1 == NodeKind::Directory {
            for name in fs
                .readdir(&paths[cursor].0)
                .map_err(|e| GitError::internal(&e.message))?
            {
                let full = join(&[&paths[cursor].0, &name]);
                let kind = fs
                    .lstat(&full)
                    .map_err(|e| GitError::internal(&e.message))?
                    .kind;
                paths.push((full, kind));
            }
        }
        cursor += 1;
    }
    Ok(paths)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cleanup_reports_nonempty_directories_and_missing_files() {
        for missing in [false, true] {
            let fs = MemoryFs::new();
            fs.write_str("/wt/tracked", "base");
            let paths = directory_paths(&fs, "/wt").unwrap();
            if missing {
                fs.unlink("/wt/tracked").unwrap();
            } else {
                fs.write_str("/wt/new", "keep");
            }
            let error = remove_paths(&fs, paths).unwrap_err();
            assert!(error.message.contains(if missing {
                "ENOENT"
            } else {
                "Directory not empty"
            }));
            assert!(fs.exists("/wt"));
            if !missing {
                assert_eq!(fs.read_str("/wt/new").as_deref(), Some("keep"));
            }
        }
    }
}
