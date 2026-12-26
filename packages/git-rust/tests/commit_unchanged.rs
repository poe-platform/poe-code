use git_rust::{MemoryFs, execute_git_cli, read_commit, resolve_ref};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/a", "initial\n");
    git(&fs, &["add", "a"]);
    git(&fs, &["commit", "-qm", "initial"]);
    fs
}

// Recorded with Git 2.56.1, including quiet commits: exit 1, status on
// stdout, no stderr, and no changes to HEAD, the raw index or worktree.
fn assert_unchanged_refusal(args: &[&str]) {
    let fs = repository();
    let head = resolve_ref(&fs, "/repo/.git", "HEAD", None).unwrap();
    let index = fs.read("/repo/.git/index");
    let reflog = fs.read("/repo/.git/logs/HEAD");
    let result = execute_git_cli(&fs, "/repo", args);
    assert_eq!(result.exit_code, 1, "{args:?}: {result:?}");
    assert_eq!(
        result.stdout,
        "On branch main\nnothing to commit, working tree clean\n"
    );
    assert_eq!(result.stderr, "");
    assert_eq!(resolve_ref(&fs, "/repo/.git", "HEAD", None).unwrap(), head);
    assert_eq!(fs.read("/repo/.git/index"), index);
    assert_eq!(fs.read("/repo/.git/logs/HEAD"), reflog);
    assert_eq!(fs.read_str("/repo/a").unwrap(), "initial\n");
    assert_eq!(
        read_commit(&fs, "/repo/.git", &head)
            .unwrap()
            .commit
            .message,
        "initial\n"
    );
}

#[test]
fn ordinary_unchanged_commit_is_refused() {
    assert_unchanged_refusal(&["commit", "-m", "second"]);
}

#[test]
fn quiet_unchanged_commit_is_refused() {
    assert_unchanged_refusal(&["commit", "-qm", "second"]);
}

#[test]
fn stage_all_unchanged_commit_is_refused() {
    assert_unchanged_refusal(&["commit", "-qam", "second"]);
}

#[test]
fn path_only_unchanged_commit_is_refused() {
    assert_unchanged_refusal(&["commit", "-q", "--only", "-m", "second", "--", "a"]);
}

#[test]
fn allow_empty_amend_and_changed_file_controls() {
    for (flags, changed, amended) in [
        (vec!["--allow-empty"], false, false),
        (vec!["--amend"], false, true),
        (vec!["-a"], true, false),
    ] {
        let fs = repository();
        let head = resolve_ref(&fs, "/repo/.git", "HEAD", None).unwrap();
        let previous = read_commit(&fs, "/repo/.git", &head).unwrap().commit;
        if changed {
            fs.write_str("/repo/a", "updated\n");
        }
        let mut args = vec!["commit", "-qm", "second"];
        args.extend(flags);
        assert_eq!(git(&fs, &args), "");
        let oid = resolve_ref(&fs, "/repo/.git", "HEAD", None).unwrap();
        assert_ne!(oid, head);
        let commit = read_commit(&fs, "/repo/.git", &oid).unwrap().commit;
        assert_eq!(commit.message, "second\n");
        assert_eq!(commit.tree != previous.tree, changed);
        assert_eq!(
            commit.parent,
            if amended { previous.parent } else { vec![head] }
        );
        let contents = if changed { "updated\n" } else { "initial\n" };
        assert_eq!(git(&fs, &["show", "HEAD:a"]), contents);
        assert_eq!(fs.read_str("/repo/a").unwrap(), contents);
    }
}

#[test]
fn pending_merge_can_commit_an_unchanged_tree() {
    let fs = repository();
    let head = resolve_ref(&fs, "/repo/.git", "HEAD", None).unwrap();
    git(&fs, &["checkout", "-q", "-b", "topic"]);
    git(&fs, &["commit", "--allow-empty", "-qm", "topic"]);
    let topic = resolve_ref(&fs, "/repo/.git", "HEAD", None).unwrap();
    git(&fs, &["checkout", "-q", "main"]);
    git(&fs, &["merge", "--no-ff", "--no-commit", "topic"]);
    assert!(fs.exists("/repo/.git/MERGE_HEAD"));
    assert_eq!(git(&fs, &["commit", "-qm", "merge"]), "");
    let oid = resolve_ref(&fs, "/repo/.git", "HEAD", None).unwrap();
    let commit = read_commit(&fs, "/repo/.git", &oid).unwrap().commit;
    assert_eq!(commit.parent, vec![head.clone(), topic]);
    assert_eq!(
        commit.tree,
        read_commit(&fs, "/repo/.git", &head).unwrap().commit.tree
    );
    assert_eq!(commit.message, "merge\n");
    assert_eq!(git(&fs, &["show", "HEAD:a"]), "initial\n");
    assert!(!fs.exists("/repo/.git/MERGE_HEAD"));
}
