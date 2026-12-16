use crate::{GitError, MemoryFs, commands::plumbing::log, utils::join};
use std::collections::{HashMap, HashSet};

pub(crate) fn generate(
    fs: &MemoryFs,
    gitdir: &str,
    original: &str,
    upstream: Option<&str>,
    onto: &str,
    merges: bool,
    cousins: bool,
    autosquash: bool,
    execs: &[&str],
) -> Result<String, GitError> {
    let excluded: HashSet<_> = if let Some(upstream) = upstream {
        log(fs, gitdir, Some(upstream), None, None, None, false, false)?
            .into_iter()
            .map(|c| c.oid)
            .collect()
    } else {
        HashSet::new()
    };
    let history = log(fs, gitdir, Some(original), None, None, None, false, false)?;
    let selected: HashSet<_> = history
        .iter()
        .filter(|c| !excluded.contains(&c.oid))
        .map(|c| c.oid.clone())
        .collect();
    // Walk parents first: timestamps need not be monotonic, including in merge histories.
    let by_oid: HashMap<_, _> = history.into_iter().map(|c| (c.oid.clone(), c)).collect();
    let mut pending = vec![(original.to_string(), false)];
    let mut seen = HashSet::new();
    let mut ordered = Vec::new();
    while let Some((oid, visited)) = pending.pop() {
        if !selected.contains(&oid) {
            continue;
        }
        if visited {
            ordered.push(oid);
            continue;
        }
        if !seen.insert(oid.clone()) {
            continue;
        }
        pending.push((oid.clone(), true));
        for parent in by_oid[&oid].commit.parent.iter().rev() {
            pending.push((parent.clone(), false));
        }
    }
    let bases = if let Some(upstream) = upstream {
        crate::commands::plumbing::find_merge_base(fs, gitdir, &[original.into(), upstream.into()])?
    } else {
        Vec::new()
    };
    let mut groups: Vec<Vec<(String, &str)>> = Vec::new();
    for oid in ordered {
        let commit = &by_oid[&oid].commit;
        if !merges && commit.parent.len() > 1 {
            continue;
        }
        let subject = commit.message.lines().next().unwrap_or("");
        let fix = autosquash
            .then(|| {
                subject
                    .strip_prefix("fixup! ")
                    .map(|s| ("fixup", s))
                    .or_else(|| subject.strip_prefix("squash! ").map(|s| ("squash", s)))
            })
            .flatten();
        let target = fix.and_then(|(_, target)| {
            groups
                .iter()
                .position(|group| {
                    let id = &group[0].0;
                    id.starts_with(target)
                        || by_oid[id].commit.message.lines().next() == Some(target)
                })
                .or_else(|| {
                    groups
                        .iter()
                        .position(|group| by_oid[&group[0].0].commit.message.starts_with(target))
                })
        });
        if let (Some((action, _)), Some(target)) = (fix, target) {
            groups[target].push((oid, action));
        } else {
            groups.push(vec![(oid, "pick")]);
        }
    }
    let mut lines = Vec::new();
    for group in groups {
        for (oid, action) in &group {
            let commit = &by_oid[oid].commit;
            if !merges && commit.parent.len() > 1 {
                continue;
            }
            if merges && *action == "pick" {
                let parent = commit.parent.first();
                let base = if let Some(parent) = parent.filter(|p| selected.contains(*p)) {
                    format!("rewritten-{parent}")
                } else if !cousins && parent.is_some_and(|p| !bases.contains(p)) {
                    // A branch rooted before upstream keeps that root unless rebase-cousins is requested.
                    parent.unwrap().clone()
                } else {
                    onto.to_string()
                };
                lines.push(format!("reset {base}"));
            }
            let subject = commit.message.lines().next().unwrap_or("");
            if merges && commit.parent.len() > 1 {
                let parents: Vec<_> = commit
                    .parent
                    .iter()
                    .skip(1)
                    .map(|p| {
                        if selected.contains(p) {
                            format!("rewritten-{p}")
                        } else {
                            p.clone()
                        }
                    })
                    .collect();
                lines.push(format!("merge -C {oid} {}", parents.join(" ")));
            } else {
                lines.push(format!("{action} {oid} {subject}"));
            }
        }
        if merges {
            lines.extend(
                group
                    .iter()
                    .map(|(oid, _)| format!("label rewritten-{oid}")),
            );
        }
        lines.extend(execs.iter().map(|command| format!("exec {command}")));
    }
    Ok(lines.join("\n") + "\n")
}

pub(crate) fn edit(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    file: &str,
    sequence: bool,
) -> Result<(), GitError> {
    let editor = if sequence {
        crate::environment::get("GIT_SEQUENCE_EDITOR").or_else(|| {
            crate::commands::plumbing::get_config(fs, gitdir, "sequence.editor").map(|v| v.as_str())
        })
    } else {
        None
    }
    .or_else(|| crate::environment::get("GIT_EDITOR"))
    .or_else(|| {
        crate::commands::plumbing::get_config(fs, gitdir, "core.editor").map(|v| v.as_str())
    })
    .ok_or_else(|| {
        GitError::internal(
            "configure a virtual sequence.editor or GIT_SEQUENCE_EDITOR (use : to accept the todo)",
        )
    })?;
    let output = crate::hooks::run_command(fs, root, gitdir, &editor, &[file]);
    if output.exit_code != 0 {
        return Err(GitError::internal(&format!(
            "editor failed: {}{}",
            output.stdout, output.stderr
        )));
    }
    Ok(())
}

pub(crate) fn parse(line: &str) -> Result<(&str, &str), GitError> {
    let line = line.trim();
    let (action, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
    let action = match action {
        "p" | "pick" => "pick",
        "r" | "reword" => "reword",
        "e" | "edit" => "edit",
        "s" | "squash" => "squash",
        "f" | "fixup" => "fixup",
        "d" | "drop" => "drop",
        "x" | "exec" => "exec",
        "b" | "break" => "break",
        "l" | "label" => "label",
        "t" | "reset" => "reset",
        "m" | "merge" => "merge",
        "" => "",
        value if value.starts_with('#') => "",
        _ => return Err(GitError::internal(&format!("invalid rebase todo: {line}"))),
    };
    if !matches!(action, "" | "break") && rest.trim().is_empty() {
        return Err(GitError::internal("missing rebase todo argument"));
    }
    Ok((action, rest.trim()))
}

pub(crate) fn validate(fs: &MemoryFs, gitdir: &str, todo: &str) -> Result<(), GitError> {
    let mut can_squash = false;
    for line in todo.lines() {
        let (action, rest) = parse(line)?;
        if matches!(
            action,
            "pick" | "reword" | "edit" | "squash" | "fixup" | "drop"
        ) {
            let oid = rest.split_whitespace().next().unwrap_or("");
            crate::cli_history::resolve_commit(fs, gitdir, oid)?;
            if matches!(action, "squash" | "fixup") && !can_squash {
                return Err(GitError::internal(
                    "cannot squash without a previous commit",
                ));
            }
            if action != "drop" {
                can_squash = true;
            }
        }
    }
    Ok(())
}

pub(crate) fn resolve_label(
    fs: &MemoryFs,
    gitdir: &str,
    state: &str,
    name: &str,
) -> Result<String, GitError> {
    let labels = fs.read_str(&join(&[state, "labels"])).unwrap_or_default();
    if let Some((_, oid)) = labels
        .lines()
        .filter_map(|s| s.split_once(' '))
        .find(|(label, _)| *label == name)
    {
        return Ok(oid.into());
    }
    crate::cli_history::resolve_commit(fs, gitdir, name)
}
