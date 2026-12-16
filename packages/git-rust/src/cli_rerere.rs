use crate::{
    GitError, GitIndexManager, MemoryFs,
    commands::plumbing::get_config,
    utils::{join, shasum},
};
use std::collections::BTreeMap;

pub(crate) fn enabled(fs: &MemoryFs, gitdir: &str) -> bool {
    get_config(fs, gitdir, "rerere.enabled")
        .map(|v| v.as_str() == "true")
        .unwrap_or_else(|| fs.exists(&join(&[gitdir, "rr-cache"])))
}

// Canonicalize conflict sides, ignoring labels and diff3 ancestors. Hash only the
// conflict hunks so a recorded resolution can also be merged into changed context.
fn canonical(text: &str) -> Option<(String, String)> {
    let mut lines = text.split_inclusive('\n').peekable();
    let mut normalized = String::new();
    let mut hunks = Vec::new();
    let mut found = false;
    while let Some(line) = lines.next() {
        if !line.starts_with("<<<<<<< ") && line != "<<<<<<<\n" {
            normalized.push_str(line);
            continue;
        }
        found = true;
        let mut ours = String::new();
        let mut theirs = String::new();
        let mut phase = 0;
        let mut closed = false;
        for line in lines.by_ref() {
            if line.starts_with("<<<<<<<") {
                return None;
            }
            if line.starts_with("|||||||") && phase == 0 {
                phase = 1;
            } else if line.trim_end() == "=======" && phase <= 1 {
                phase = 2;
            } else if line.starts_with(">>>>>>>") && phase == 2 {
                closed = true;
                break;
            } else if phase == 0 {
                ours.push_str(line);
            } else if phase == 2 {
                theirs.push_str(line);
            }
        }
        if !closed {
            return None;
        }
        if ours > theirs {
            std::mem::swap(&mut ours, &mut theirs);
        }
        hunks.extend_from_slice(ours.as_bytes());
        hunks.push(0);
        hunks.extend_from_slice(theirs.as_bytes());
        hunks.push(0);
        normalized.push_str(&format!("<<<<<<<\n{ours}=======\n{theirs}>>>>>>>\n"));
    }
    found.then(|| (shasum(&hunks), normalized))
}

pub(crate) fn run(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    args: &[&str],
) -> Result<String, GitError> {
    let mut autoupdate =
        get_config(fs, gitdir, "rerere.autoupdate").is_some_and(|v| v.as_str() == "true");
    let mut positional = Vec::new();
    for arg in args {
        match *arg {
            "--rerere-autoupdate" => autoupdate = true,
            "--no-rerere-autoupdate" => autoupdate = false,
            value if value.starts_with('-') => {
                return Err(GitError::internal("unknown rerere option"));
            }
            value => positional.push(value),
        }
    }
    let action = positional.first().copied().unwrap_or("");
    if !matches!(
        action,
        "" | "status" | "remaining" | "diff" | "clear" | "forget" | "gc"
    ) {
        return Err(GitError::internal("unknown rerere action"));
    }
    if !enabled(fs, gitdir) {
        return Ok(String::new());
    }
    let cache = join(&[gitdir, "rr-cache"]);
    let tracking = join(&[gitdir, "MERGE_RR"]);
    let mut tracked: BTreeMap<String, String> = fs
        .read_str(&tracking)
        .unwrap_or_default()
        .split('\0')
        .filter_map(|entry| {
            entry
                .split_once('\t')
                .map(|(id, path)| (path.into(), id.into()))
        })
        .collect();
    if tracked.iter().any(|(path, id)| {
        !crate::utils::is_valid_oid_hex(id)
            || path.starts_with('/')
            || path
                .split('/')
                .any(|part| matches!(part, ".." | "." | ".git"))
    }) {
        return Err(GitError::internal("invalid rerere tracking file"));
    }
    let unmerged = GitIndexManager::acquire(fs, gitdir, |index| Ok(index.unmerged_paths()))?;
    match action {
        "status" => return Ok(tracked.keys().map(|p| format!("{p}\n")).collect()),
        "remaining" => {
            return Ok(unmerged
                .iter()
                .filter(|p| {
                    fs.read_str(&join(&[root, p]))
                        .is_none_or(|s| canonical(&s).is_some())
                })
                .map(|p| format!("{p}\n"))
                .collect());
        }
        "diff" => {
            let mut out = String::new();
            for (path, id) in &tracked {
                let pre = fs
                    .read_str(&join(&[&cache, id, "preimage"]))
                    .unwrap_or_default();
                let current = fs.read_str(&join(&[root, path])).unwrap_or_default();
                if pre != current {
                    out.push_str(&format!("--- a/{path}\n+++ b/{path}\n"));
                    out.push_str(&crate::cli_files::patch(&pre, &current, 3));
                }
            }
            return Ok(out);
        }
        "clear" => {
            for id in tracked.values() {
                let directory = join(&[&cache, id]);
                if !fs.exists(&join(&[&directory, "postimage"])) {
                    let _ = fs.rm_recursive(&directory);
                }
            }
            let _ = fs.unlink(&tracking);
            return Ok(String::new());
        }
        "forget" => {
            for path in &unmerged {
                if positional.len() > 1 && !positional[1..].contains(&path.as_str()) {
                    continue;
                }
                let stages = GitIndexManager::acquire(fs, gitdir, |index| {
                    Ok(index
                        .entries_flat()
                        .into_iter()
                        .filter(|entry| &entry.path == path)
                        .collect::<Vec<_>>())
                })?;
                let mut blobs = [Vec::new(), Vec::new(), Vec::new()];
                for entry in stages {
                    if (1..=3).contains(&entry.flags.stage) {
                        blobs[entry.flags.stage as usize - 1] =
                            crate::read_blob(fs, gitdir, &entry.oid, None)?.blob;
                    }
                }
                let conflict = crate::utils::merge_file_bytes(
                    ["base", "ours", "theirs"],
                    [&blobs[0], &blobs[1], &blobs[2]],
                );
                if let Some((id, pre)) = String::from_utf8(conflict.merged_bytes)
                    .ok()
                    .and_then(|text| canonical(&text))
                {
                    let _ = fs.unlink(&join(&[&cache, &id, "postimage"]));
                    fs.write_str(&join(&[&cache, &id, "preimage"]), &pre);
                    tracked.insert(path.clone(), id);
                }
            }
        }
        "gc" => {
            // File timestamps are virtual; use the same clock as Git identities.
            let now = crate::environment::timestamp();
            for id in fs.readdir(&cache).unwrap_or_default() {
                let dir = join(&[&cache, &id]);
                let resolved = fs.exists(&join(&[&dir, "postimage"]));
                let key = if resolved {
                    "gc.rerereResolved"
                } else {
                    "gc.rerereUnresolved"
                };
                let days = get_config(fs, gitdir, key)
                    .and_then(|v| v.as_str().parse::<i64>().ok())
                    .unwrap_or(if resolved { 60 } else { 15 });
                if let Some(time) = fs
                    .read_str(&join(&[&dir, "timestamp"]))
                    .and_then(|s| s.parse::<i64>().ok())
                    && now.saturating_sub(time) > days.saturating_mul(86400)
                    && !tracked.values().any(|current| current == &id)
                {
                    let _ = fs.rm_recursive(&dir);
                }
            }
            return Ok(String::new());
        }
        _ => {
            // Record resolutions even after git add has removed the conflict stages.
            for (path, id) in tracked.clone() {
                if let Some(text) = fs.read_str(&join(&[root, &path]))
                    && !text.contains("<<<<<<<")
                    && !text.contains(">>>>>>>")
                {
                    fs.write_str(&join(&[&cache, &id, "postimage"]), &text);
                    fs.write_str(
                        &join(&[&cache, &id, "timestamp"]),
                        &crate::environment::timestamp().to_string(),
                    );
                    tracked.remove(&path);
                }
            }
            for path in unmerged {
                let Some(text) = fs.read_str(&join(&[root, &path])) else {
                    continue;
                };
                let Some((id, preimage)) = canonical(&text) else {
                    continue;
                };
                let dir = join(&[&cache, &id]);
                let pre = join(&[&dir, "preimage"]);
                if let (Some(previous), Some(resolved)) =
                    (fs.read_str(&pre), fs.read_str(&join(&[&dir, "postimage"])))
                {
                    let merged = crate::utils::merge_file_bytes(
                        ["preimage", "current", "resolution"],
                        [
                            previous.as_bytes(),
                            preimage.as_bytes(),
                            resolved.as_bytes(),
                        ],
                    );
                    if merged.clean_merge {
                        fs.write_file(&join(&[root, &path]), &merged.merged_bytes)
                            .map_err(|e| GitError::internal(&e.message))?;
                        if autoupdate {
                            crate::commands::worktree::add(
                                fs,
                                root,
                                Some(gitdir),
                                std::slice::from_ref(&path),
                                false,
                            )?;
                        }
                        tracked.remove(&path);
                        continue;
                    }
                }
                if !fs.exists(&pre) {
                    fs.write_str(&pre, &preimage);
                }
                fs.write_str(
                    &join(&[&dir, "timestamp"]),
                    &crate::environment::timestamp().to_string(),
                );
                tracked.insert(path, id);
            }
        }
    }
    fs.write_str(
        &tracking,
        &tracked
            .iter()
            .map(|(path, id)| format!("{id}\t{path}\0"))
            .collect::<String>(),
    );
    Ok(String::new())
}
