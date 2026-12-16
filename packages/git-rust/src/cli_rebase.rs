use crate::{
    GitError, MemoryFs, cli_rebase_todo as todo,
    commands::worktree::{cherry_pick, commit, status_matrix},
    utils::join,
};

pub(crate) fn run(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    args: &[&str],
) -> Result<String, GitError> {
    let state = join(&[gitdir, "rebase-merge"]);
    let key = |name: &str| join(&[&state, name]);
    let active = fs.exists(&key("orig-head"));
    let abort = args.contains(&"--abort");
    let resume = args.contains(&"--continue");
    let skip = args.contains(&"--skip");
    if args.contains(&"--quit") {
        if !active {
            return Err(GitError::internal("no rebase in progress"));
        }
        clear(fs, gitdir, &state)?;
        return Ok(String::new());
    }
    if args.contains(&"--edit-todo") {
        if !active {
            return Err(GitError::internal("no rebase in progress"));
        }
        todo::edit(fs, root, gitdir, &key("git-rebase-todo"), true)?;
        todo::validate(
            fs,
            gitdir,
            &fs.read_str(&key("git-rebase-todo")).unwrap_or_default(),
        )?;
        return Ok(String::new());
    }
    if args.contains(&"--show-current-patch") {
        let current = fs
            .read_str(&key("current"))
            .ok_or_else(|| GitError::internal("no pending rebase commit"))?;
        let (action, rest) = todo::parse(&current)?;
        let oid = rest
            .split_whitespace()
            .nth(usize::from(action == "merge"))
            .unwrap_or("");
        let output = crate::execute_git_cli(fs, root, &["show", oid]);
        return if output.exit_code == 0 {
            Ok(output.stdout)
        } else {
            Err(GitError::internal(&output.stderr))
        };
    }
    if abort || resume || skip {
        if !active {
            return Err(GitError::internal("no rebase in progress"));
        }
        if abort {
            let original = fs.read_str(&key("orig-head")).unwrap_or_default();
            crate::cli::reset_repository(
                fs,
                root,
                gitdir,
                original.trim(),
                crate::cli::ResetMode::Hard,
            )?;
            finish(fs, gitdir, &state)?;
            return Ok(String::new());
        }
        if skip {
            crate::cli::reset_repository(fs, root, gitdir, "HEAD", crate::cli::ResetMode::Hard)?;
        } else if let Some(current) = fs.read_str(&key("current")) {
            complete(fs, root, gitdir, &state, &current)?;
        } else if status_matrix(fs, root, Some(gitdir), None, None)?
            .iter()
            .any(|(_, h, w, s)| *h != 0 && !(*h == 1 && *w == 1 && *s == 1) || *s != 0 && *h == 0)
        {
            return Err(GitError::internal(
                "cannot continue with uncommitted changes",
            ));
        }
        let _ = fs.unlink(&key("current"));
    } else {
        if active {
            return Err(GitError::internal("a rebase is already in progress"));
        }
        let mut onto = None;
        let mut positional = Vec::new();
        let mut interactive = false;
        let mut merges = false;
        let mut cousins = false;
        let mut autosquash = false;
        let mut quiet = false;
        let mut verify = true;
        let mut root_rebase = false;
        let mut empty = "drop";
        let mut keep_empty = true;
        let mut execs = Vec::new();
        let mut i = 0;
        while i < args.len() {
            match args[i] {
                "--onto" | "-x" | "--exec" | "--empty" => {
                    let option = args[i];
                    i += 1;
                    let value = *args
                        .get(i)
                        .ok_or_else(|| GitError::internal(&format!("{option} requires a value")))?;
                    match option {
                        "--onto" => onto = Some(value),
                        "--empty" => empty = value,
                        _ => execs.push(value),
                    }
                }
                "-i" | "--interactive" => interactive = true,
                "--autosquash" => autosquash = true,
                "--no-autosquash" => autosquash = false,
                "-r" | "--rebase-merges" | "--rebase-merges=no-rebase-cousins" => merges = true,
                "--rebase-merges=rebase-cousins" => {
                    merges = true;
                    cousins = true;
                }
                "--no-rebase-merges" => merges = false,
                "--root" => root_rebase = true,
                "-q" | "--quiet" => quiet = true,
                "--no-verify" => verify = false,
                "--verify" => verify = true,
                "--keep-empty" => keep_empty = true,
                "--no-keep-empty" => keep_empty = false,
                "-f" | "--force-rebase" | "--no-ff" | "-m" | "--merge" | "--no-stat" => {}
                value if value.starts_with("--onto=") => onto = value.strip_prefix("--onto="),
                value if value.starts_with("--empty=") => {
                    empty = value.strip_prefix("--empty=").unwrap()
                }
                value if value.starts_with("--exec=") => {
                    execs.push(value.strip_prefix("--exec=").unwrap())
                }
                "--" => {
                    positional.extend_from_slice(&args[i + 1..]);
                    break;
                }
                value if value.starts_with('-') => {
                    return Err(GitError::internal(&format!(
                        "unsupported rebase option: {value}"
                    )));
                }
                value => positional.push(value),
            }
            i += 1;
        }
        if !matches!(empty, "drop" | "keep" | "stop" | "ask") {
            return Err(GitError::internal("--empty must be drop, keep or stop"));
        }
        if interactive && !args.iter().any(|a| a.starts_with("--empty")) {
            empty = "stop";
        }
        if interactive
            && !args
                .iter()
                .any(|a| matches!(*a, "--autosquash" | "--no-autosquash"))
        {
            autosquash = crate::commands::plumbing::get_config(fs, gitdir, "rebase.autoSquash")
                .map(|v| v.as_str())
                .as_deref()
                == Some("true");
        }
        if positional.len() > 2 {
            return Err(GitError::internal("too many rebase arguments"));
        }
        if status_matrix(fs, root, Some(gitdir), None, None)?
            .iter()
            .any(|(_, h, w, s)| *h != 0 && !(*h == 1 && *w == 1 && *s == 1) || *s != 0 && *h == 0)
        {
            return Err(GitError::internal("cannot rebase with uncommitted changes"));
        }
        let upstream = positional.first().copied().unwrap_or("@{upstream}");
        let upstream_oid = if root_rebase {
            None
        } else {
            Some(crate::cli_history::resolve_commit(fs, gitdir, upstream)?)
        };
        let onto_oid = if root_rebase && onto.is_none() {
            // An empty tree lets the first replay create a root without a synthetic parent.
            crate::_write_object(fs, gitdir, "tree", &[], "content", None, false)?
        } else {
            crate::cli_history::resolve_commit(fs, gitdir, onto.unwrap_or(upstream))?
        };
        let hook = if verify {
            crate::hooks::run_hook(fs, root, gitdir, "pre-rebase", &positional, None)
        } else {
            crate::hooks::HookOutput::skipped()
        };
        if hook.ran && hook.exit_code != 0 {
            return Err(GitError::internal(&format!(
                "{}{}",
                hook.stdout, hook.stderr
            )));
        }
        if let Some(branch) = positional.get(if root_rebase { 0 } else { 1 }) {
            crate::commands::worktree::checkout(
                fs,
                root,
                Some(gitdir),
                Some(branch),
                None,
                None,
                false,
                false,
                false,
                true,
                false,
            )?;
        }
        let original = crate::resolve_ref(fs, gitdir, "HEAD", None)?;
        let incoming: std::collections::BTreeSet<_> =
            crate::commands::worktree::list_files(fs, gitdir, Some(&onto_oid))?
                .into_iter()
                .collect();
        for (path, head, worktree, staged) in status_matrix(fs, root, Some(gitdir), None, None)? {
            if head != 0 || staged != 0 || worktree == 0 {
                continue;
            }
            let prefix = format!("{path}/");
            let incoming_child = incoming
                .range(prefix.clone()..)
                .next()
                .is_some_and(|candidate| candidate.starts_with(&prefix));
            let incoming_parent = std::iter::successors(Some(path.as_str()), |candidate| {
                candidate.rsplit_once('/').map(|(parent, _)| parent)
            })
            .any(|candidate| incoming.contains(candidate));
            if incoming_child || incoming_parent {
                return Err(GitError::checkout_conflict(vec![path]));
            }
        }
        let branch = crate::current_branch(fs, gitdir, true, false)?.unwrap_or_default();
        let plan = todo::generate(
            fs,
            gitdir,
            &original,
            upstream_oid.as_deref(),
            &onto_oid,
            merges,
            cousins,
            autosquash && interactive,
            &execs,
        )?;
        fs.mkdir(&state)
            .map_err(|e| GitError::internal(&e.message))?;
        fs.write_str(&key("orig-head"), &original);
        fs.write_str(&key("head-name"), &branch);
        fs.write_str(&key("git-rebase-todo"), &plan);
        fs.write_str(&key("onto"), &onto_oid);
        fs.write_str(&key("empty"), empty);
        if !keep_empty {
            fs.write_str(&key("no-keep-empty"), "");
        }
        if quiet {
            fs.write_str(&key("quiet"), "");
        }
        if interactive
            && let Err(error) = todo::edit(fs, root, gitdir, &key("git-rebase-todo"), true)
                .and_then(|()| {
                    todo::validate(
                        fs,
                        gitdir,
                        &fs.read_str(&key("git-rebase-todo")).unwrap_or_default(),
                    )
                })
        {
            clear(fs, gitdir, &state)?;
            return Err(error);
        }
        fs.write_str(&join(&[gitdir, "ORIG_HEAD"]), &format!("{original}\n"));
        // Keep the branch untouched until every commit has been replayed.
        fs.write_str(&join(&[gitdir, "HEAD"]), &format!("{original}\n"));
        if root_rebase && onto.is_none() {
            fs.write_str(&key("squash-onto"), &onto_oid);
            reset_root(fs, root, gitdir)?;
        } else {
            crate::cli::reset_repository(fs, root, gitdir, &onto_oid, crate::cli::ResetMode::Hard)?;
        }
    }
    let mut output = String::new();
    let plan = fs.read_str(&key("git-rebase-todo")).unwrap_or_default();
    let lines: Vec<_> = plan.lines().collect();
    for (i, line) in lines.iter().enumerate() {
        let (action, rest) = todo::parse(line)?;
        // Leave invalid commands in the todo so --edit-todo can repair them.
        fs.write_str(&key("git-rebase-todo"), &lines[i + 1..].join("\n"));
        match action {
            "" | "drop" => continue,
            "break" => return Ok(output + "Stopped at break.\n"),
            "exec" => {
                let result = crate::hooks::run_command(fs, root, gitdir, rest, &[]);
                if result.exit_code != 0 {
                    return Err(GitError::internal(&format!(
                        "exec failed: {}{}",
                        result.stdout, result.stderr
                    )));
                }
                output.push_str(&result.stdout);
                continue;
            }
            "label" => {
                let oid = crate::resolve_ref(fs, gitdir, "HEAD", None)?;
                let old = fs.read_str(&key("labels")).unwrap_or_default();
                fs.write_str(&key("labels"), &format!("{rest} {oid}\n{old}"));
                continue;
            }
            "reset" => {
                if fs.read_str(&key("squash-onto")).as_deref() == Some(rest) {
                    reset_root(fs, root, gitdir)?;
                } else {
                    let oid = todo::resolve_label(fs, gitdir, &state, rest)?;
                    crate::cli::reset_repository(
                        fs,
                        root,
                        gitdir,
                        &oid,
                        crate::cli::ResetMode::Hard,
                    )?;
                }
                continue;
            }
            _ => {}
        }
        fs.write_str(&key("current"), line);
        if action == "merge" {
            let mut parts = rest.split_whitespace();
            let mode = parts.next().unwrap_or("");
            if !matches!(mode, "-C" | "-c") {
                return Err(GitError::internal(
                    "merge todo requires -C or -c and an original commit",
                ));
            }
            let oid = parts
                .next()
                .ok_or_else(|| GitError::internal("missing merge commit"))?;
            let original = crate::read_commit(fs, gitdir, oid)?.commit;
            let head = crate::resolve_ref(fs, gitdir, "HEAD", None)?;
            let mut parents = vec![head];
            for label in parts.take_while(|label| *label != "#") {
                parents.push(todo::resolve_label(fs, gitdir, &state, label)?);
            }
            if parents.len() < 2 {
                return Err(GitError::internal("merge todo requires a parent"));
            }
            fs.write_str(&key("parents"), &parents.join("\n"));
            crate::commands::worktree::merge_many(
                fs,
                Some(root),
                gitdir,
                &parents[1..],
                false,
                false,
                true,
                Some(&original.message),
                Some(original.author),
                Some(crate::environment::configured_identity(
                    fs,
                    gitdir,
                    "COMMITTER",
                )?),
                false,
            )?;
        } else {
            let oid = rest.split_whitespace().next().unwrap_or("");
            let oid = crate::cli_history::resolve_commit(fs, gitdir, oid)?;
            let head = crate::resolve_ref(fs, gitdir, "HEAD", None).ok();
            if let Some(head) = &head {
                fs.write_str(&key("parents"), head);
                cherry_pick(
                    fs,
                    Some(root),
                    gitdir,
                    &oid,
                    true,
                    false,
                    false,
                    None,
                    None,
                    None,
                )?;
            } else {
                fs.write_str(&key("parents"), "");
                let empty_tree = fs.read_str(&key("onto")).unwrap_or_default();
                let (_, conflicts) = crate::commands::worktree::merge_trees_3way(
                    fs,
                    Some(root),
                    gitdir,
                    &empty_tree,
                    None,
                    &oid,
                    "HEAD",
                    "parent",
                    &oid,
                    false,
                    false,
                )?;
                if !conflicts.is_empty() {
                    return Err(GitError::unmerged_paths(conflicts));
                }
            }
            let original = crate::read_commit(fs, gitdir, &oid)?.commit;
            let initially_empty = if let Some(parent) = original.parent.first() {
                crate::read_commit(fs, gitdir, parent)?.commit.tree == original.tree
            } else {
                original.tree
                    == crate::_write_object(fs, gitdir, "tree", &[], "content", None, false)?
            };
            let tree = crate::GitIndexManager::acquire(fs, gitdir, |index| {
                crate::commands::worktree::construct_index_tree(fs, gitdir, index, false)
            })?;
            let now_empty = head
                .as_deref()
                .and_then(|id| crate::read_commit(fs, gitdir, id).ok())
                .is_some_and(|c| c.commit.tree == tree);
            if !matches!(action, "squash" | "fixup")
                && (initially_empty && fs.exists(&key("no-keep-empty"))
                    || !initially_empty && now_empty)
            {
                let policy = fs.read_str(&key("empty")).unwrap_or_default();
                if initially_empty || policy == "drop" {
                    let _ = fs.unlink(&key("current"));
                    continue;
                }
                if policy != "keep" {
                    return Err(GitError::internal(
                        "replayed commit is empty; use --skip or --continue to keep it",
                    ));
                }
            }
        }
        complete(fs, root, gitdir, &state, line)?;
        let _ = fs.unlink(&key("current"));
        if action == "edit" {
            return Ok(output + "Stopped for editing; amend the commit, then rebase --continue.\n");
        }
    }
    let rewritten = fs.read_str(&key("rewritten")).unwrap_or_default();
    if !rewritten.is_empty() {
        crate::hooks::run_hook(
            fs,
            root,
            gitdir,
            "post-rewrite",
            &["rebase"],
            Some(&rewritten),
        );
    }
    let quiet = fs.exists(&key("quiet"));
    finish(fs, gitdir, &state)?;
    if !quiet {
        output.push_str("Successfully rebased.\n");
    }
    Ok(output)
}
fn reset_root(fs: &MemoryFs, root: &str, gitdir: &str) -> Result<(), GitError> {
    for path in crate::commands::worktree::list_files(fs, gitdir, None)? {
        let _ = fs.unlink(&join(&[root, &path]));
    }
    crate::GitIndexManager::acquire(fs, gitdir, |index| {
        index.clear();
        Ok(())
    })?;
    let _ = fs.unlink(&join(&[gitdir, "refs/rewritten/root"]));
    fs.write_str(&join(&[gitdir, "HEAD"]), "ref: refs/rewritten/root\n");
    Ok(())
}

fn complete(
    fs: &MemoryFs,
    root: &str,
    gitdir: &str,
    state: &str,
    line: &str,
) -> Result<(), GitError> {
    let (action, rest) = todo::parse(line)?;
    let mut parts = rest.split_whitespace();
    let first = parts.next().unwrap_or("");
    let oid = if action == "merge" {
        parts.next().unwrap_or("")
    } else {
        first
    };
    let oid = crate::cli_history::resolve_commit(fs, gitdir, oid)?;
    let original = crate::read_commit(fs, gitdir, &oid)?.commit;
    let squash = matches!(action, "squash" | "fixup");
    let previous = if squash {
        Some(crate::read_commit(fs, gitdir, &crate::resolve_ref(fs, gitdir, "HEAD", None)?)?.commit)
    } else {
        None
    };
    let mut message = if let Some(previous) = &previous {
        if action == "fixup" {
            previous.message.clone()
        } else {
            format!("{}\n\n{}", previous.message.trim_end(), original.message)
        }
    } else {
        original.message.clone()
    };
    if action == "reword" || action == "squash" || action == "merge" && first == "-c" {
        let path = join(&[state, "message"]);
        fs.write_str(&path, &message);
        todo::edit(fs, root, gitdir, &path, false)?;
        message = fs.read_str(&path).unwrap_or_default();
    }
    let parents: Vec<String> = fs
        .read_str(&join(&[state, "parents"]))
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect();
    if crate::cli_rerere::enabled(fs, gitdir) {
        crate::cli_rerere::run(fs, root, gitdir, &[])?;
    }
    let previous_head = crate::resolve_ref(fs, gitdir, "HEAD", None).ok();
    let new = commit(
        fs,
        gitdir,
        Some(&message),
        Some(
            previous
                .as_ref()
                .map(|p| p.author.clone())
                .unwrap_or(original.author),
        ),
        Some(crate::environment::configured_identity(
            fs,
            gitdir,
            "COMMITTER",
        )?),
        squash,
        false,
        false,
        false,
        None,
        if squash { None } else { Some(&parents) },
        None,
    )?;
    if squash && let Some(previous_head) = previous_head {
        let path = join(&[state, "rewritten"]);
        let entries = fs.read_str(&path).unwrap_or_default();
        let entries: String = entries
            .lines()
            .filter_map(|entry| entry.split_once(' '))
            .map(|(old, rewritten)| {
                format!(
                    "{old} {}\n",
                    if rewritten == previous_head {
                        &new
                    } else {
                        rewritten
                    }
                )
            })
            .collect();
        fs.write_str(&path, &entries);
    }
    record(fs, state, &oid, &new);
    for name in ["MERGE_HEAD", "MERGE_MSG", "MERGE_MODE"] {
        let _ = fs.unlink(&join(&[gitdir, name]));
    }
    Ok(())
}

fn record(fs: &MemoryFs, state: &str, old: &str, new: &str) {
    let path = join(&[state, "rewritten"]);
    let previous = fs.read_str(&path).unwrap_or_default();
    fs.write_str(&path, &format!("{previous}{old} {new}\n"));
}
fn finish(fs: &MemoryFs, gitdir: &str, state: &str) -> Result<(), GitError> {
    let branch = fs
        .read_str(&join(&[state, "head-name"]))
        .unwrap_or_default();
    if !branch.trim().is_empty() {
        let oid = crate::resolve_ref(fs, gitdir, "HEAD", None)?;
        crate::write_ref(fs, gitdir, branch.trim(), &oid, true, false)?;
        fs.write_str(
            &join(&[gitdir, "HEAD"]),
            &format!("ref: {}\n", branch.trim()),
        );
    }
    clear(fs, gitdir, state)
}
fn clear(fs: &MemoryFs, gitdir: &str, state: &str) -> Result<(), GitError> {
    for name in [
        "MERGE_HEAD",
        "MERGE_MSG",
        "MERGE_MODE",
        "refs/rewritten/root",
    ] {
        let _ = fs.unlink(&join(&[gitdir, name]));
    }
    for name in fs
        .readdir(state)
        .map_err(|e| GitError::internal(&e.message))?
    {
        fs.unlink(&join(&[state, &name]))
            .map_err(|e| GitError::internal(&e.message))?;
    }
    fs.rmdir(state)
        .map_err(|e| GitError::internal(&e.message))?;
    Ok(())
}
