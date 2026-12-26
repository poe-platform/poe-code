use git_rust::{MemoryFs, execute_git_cli, read_commit, resolve_ref};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn staged_repo() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    git(&fs, &["config", "user.name", "Audit"]);
    git(&fs, &["config", "user.email", "audit@example.invalid"]);
    fs.write_str("/repo/a", "base\n");
    git(&fs, &["add", "a"]);
    fs
}

fn message(fs: &MemoryFs) -> String {
    let oid = resolve_ref(fs, "/repo/.git", "HEAD", None).unwrap();
    read_commit(fs, "/repo/.git", &oid).unwrap().commit.message
}

// Recorded with native Git 2.56.1: status 0, empty stdout/stderr, and the
// indicated stored message. Each invocation starts with a fresh staged file.
#[test]
fn separate_message_control() {
    let fs = staged_repo();
    assert_eq!(git(&fs, &["commit", "-q", "-m", "initial"]), "");
    assert_eq!(message(&fs), "initial\n");
}

#[test]
fn clustered_quiet_message() {
    let fs = staged_repo();
    assert_eq!(git(&fs, &["commit", "-qm", "initial"]), "");
    assert_eq!(message(&fs), "initial\n");
}

#[test]
fn clustered_attached_message() {
    let fs = staged_repo();
    assert_eq!(git(&fs, &["commit", "-qminitial"]), "");
    assert_eq!(message(&fs), "initial\n");
}

#[test]
fn attached_message() {
    let fs = staged_repo();
    assert_eq!(git(&fs, &["commit", "-q", "-minitial"]), "");
    assert_eq!(message(&fs), "initial\n");
}

#[test]
fn clustered_stage_all_commits_unstaged_tracked_content() {
    for args in [
        vec!["commit", "-qam", "updated"],
        vec!["commit", "-qamupdated"],
    ] {
        let fs = staged_repo();
        git(&fs, &["commit", "-q", "-m", "base"]);
        fs.write_str("/repo/a", "updated\n");
        fs.write_str("/repo/untracked", "untouched\n");
        assert_eq!(git(&fs, &args), "");
        assert_eq!(message(&fs), "updated\n");
        assert_eq!(git(&fs, &["show", "HEAD:a"]), "updated\n");
        assert_eq!(git(&fs, &["ls-tree", "--name-only", "HEAD"]), "a\n");
        assert_eq!(git(&fs, &["diff", "HEAD"]), "");
    }
}

#[test]
fn message_consumes_the_remaining_token_and_multiple_messages_accumulate() {
    for (args, expected) in [
        (vec!["commit", "-qma"], "a\n"),
        (
            vec!["commit", "-q", "-mfirst", "-msecond"],
            "first\n\nsecond\n",
        ),
    ] {
        let fs = staged_repo();
        fs.write_str("/repo/a", "unstaged\n");
        assert_eq!(git(&fs, &args), "");
        assert_eq!(message(&fs), expected);
        assert_eq!(git(&fs, &["show", "HEAD:a"]), "base\n");
    }
}
