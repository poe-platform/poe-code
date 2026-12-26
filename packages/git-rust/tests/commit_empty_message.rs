use git_rust::{MemoryFs, execute_git_cli, resolve_ref};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn staged_repo(existing: bool) -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    git(&fs, &["config", "user.name", "Audit"]);
    git(&fs, &["config", "user.email", "audit@example.invalid"]);
    fs.write_str("/repo/a", "base-a\n");
    fs.write_str("/repo/b", "base-b\n");
    git(&fs, &["add", "a", "b"]);
    if existing {
        git(&fs, &["commit", "-qm", "initial"]);
        fs.write_str("/repo/a", "changed-a\n");
        git(&fs, &["add", "a"]);
    }
    fs
}

fn assert_rejected(fs: &MemoryFs, args: &[&str]) {
    let head = resolve_ref(fs, "/repo/.git", "HEAD", None).ok();
    let index = fs.read("/repo/.git/index");
    let staged = git(fs, &["ls-files", "--stage"]);
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 1, "{args:?}");
    assert_eq!(result.stdout, "", "{args:?}");
    assert_eq!(
        result.stderr,
        "Aborting commit due to empty commit message.\n"
    );
    assert_eq!(resolve_ref(fs, "/repo/.git", "HEAD", None).ok(), head);
    assert_eq!(fs.read("/repo/.git/index"), index);
    assert_eq!(git(fs, &["ls-files", "--stage"]), staged);
    assert_eq!(fs.read_str("/repo/b").as_deref(), Some("base-b\n"));
    if head.is_some() {
        assert_eq!(git(fs, &["show", "HEAD:a"]), "base-a\n");
        assert_eq!(git(fs, &["show", ":a"]), "changed-a\n");
    } else {
        assert_eq!(git(fs, &["show", ":a"]), "base-a\n");
    }
}

// Recorded native Git 2.56.1 results; no native subprocess is needed by tests.
#[test]
fn rejects_blank_messages_without_changing_head_or_index() {
    for (existing, args) in [
        (false, vec!["commit", "-q", "-m", ""]),
        (false, vec!["commit", "-q", "--message="]),
        (true, vec!["commit", "-qm", ""]),
        (true, vec!["commit", "--amend", "-qm", ""]),
        (false, vec!["commit", "-qm", "   "]),
        (false, vec!["commit", "-qm", "\n\n"]),
    ] {
        assert_rejected(&staged_repo(existing), &args);
    }
}

#[test]
fn explicitly_allowed_blank_messages_store_zero_message_bytes() {
    for (existing, args) in [
        (false, vec!["commit", "-qm", "", "--allow-empty-message"]),
        (true, vec!["commit", "-qm", "", "--allow-empty-message"]),
        (
            true,
            vec!["commit", "--amend", "-qm", "", "--allow-empty-message"],
        ),
        (false, vec!["commit", "-qm", "   ", "--allow-empty-message"]),
    ] {
        let fs = staged_repo(existing);
        assert_eq!(git(&fs, &args), "");
        let raw = git(&fs, &["cat-file", "-p", "HEAD"]);
        assert_eq!(raw.split_once("\n\n").unwrap().1, "", "{args:?}");
        assert_eq!(
            git(&fs, &["show", "HEAD:a"]),
            if existing { "changed-a\n" } else { "base-a\n" }
        );
        assert_eq!(git(&fs, &["show", "HEAD:b"]), "base-b\n");
        assert_eq!(git(&fs, &["diff", "--cached"]), "");
    }
}

#[test]
fn preserves_nonempty_message_bytes() {
    for (args, expected) in [
        (vec!["commit", "-qm", "ordinary"], "ordinary\n"),
        (
            vec!["commit", "-qm", "first", "-m", "second"],
            "first\n\nsecond\n",
        ),
    ] {
        let fs = staged_repo(false);
        assert_eq!(git(&fs, &args), "");
        let raw = git(&fs, &["cat-file", "-p", "HEAD"]);
        assert_eq!(raw.split_once("\n\n").unwrap().1, expected);
    }
}

#[test]
fn validates_the_message_after_hooks() {
    for hook in ["prepare-commit-msg", "commit-msg"] {
        let fs = staged_repo(false);
        let path = format!("/repo/.git/hooks/{hook}");
        fs.write_with_mode(&path, b"echo '   ' > \"$1\"\n", 0o755);
        assert_rejected(&fs, &["commit", "-qm", "ordinary"]);
        fs.write_with_mode(&path, b"echo 'from hook' > \"$1\"\n", 0o755);
        git(&fs, &["commit", "-qm", ""]);
        let raw = git(&fs, &["cat-file", "-p", "HEAD"]);
        assert_eq!(raw.split_once("\n\n").unwrap().1, "from hook\n");
    }
}

#[test]
fn other_commit_flags_do_not_allow_blank_messages() {
    for flag in ["--allow-empty", "--no-verify"] {
        assert_rejected(&staged_repo(false), &["commit", "-qm", "", flag]);
    }
}
