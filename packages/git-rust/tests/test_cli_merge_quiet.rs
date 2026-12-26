use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Test"]);
    ok(&fs, &["config", "user.email", "test@example.com"]);
    fs.write_str("/repo/file", "base\n");
    ok(&fs, &["add", "file"]);
    ok(&fs, &["commit", "-m", "base"]);
    ok(&fs, &["checkout", "-q", "-b", "feature"]);
    fs.write_str("/repo/file", "feature\n");
    ok(&fs, &["commit", "-am", "feature"]);
    ok(&fs, &["checkout", "-q", "main"]);
    fs
}

#[test]
fn quiet_fast_forward_preserves_head_index_and_worktree() {
    for flag in ["-q", "--quiet"] {
        let fs = repo();
        let target = ok(&fs, &["rev-parse", "feature"]);
        // Recorded native Git 2.56.1: exit 0, empty stdout and stderr.
        assert_eq!(ok(&fs, &["merge", "--ff-only", flag, "feature"]), "");
        assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), target);
        assert_eq!(ok(&fs, &["branch", "--show-current"]), "main\n");
        assert_eq!(fs.read_str("/repo/file").unwrap(), "feature\n");
        assert_eq!(ok(&fs, &["show", ":file"]), "feature\n");
        assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
    }
}

#[test]
fn nonquiet_fast_forward_retains_success_output() {
    let fs = repo();
    let target = ok(&fs, &["rev-parse", "feature"]);
    assert_eq!(
        ok(&fs, &["merge", "--ff-only", "feature"]),
        format!("Merged {target}")
    );
    assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), target);
}

#[test]
fn quiet_merge_preserves_errors_and_repository_state() {
    for flag in ["-q", "--quiet"] {
        let fs = repo();
        fs.write_str("/repo/file", "local\n");
        let head = ok(&fs, &["rev-parse", "HEAD"]);
        for target in ["missing", "feature"] {
            let normal = execute_git_cli(&fs, "/repo", &["merge", "--ff-only", target]);
            let quiet = execute_git_cli(&fs, "/repo", &["merge", "--ff-only", flag, target]);
            assert_ne!(normal.exit_code, 0);
            assert!(!normal.stderr.is_empty());
            assert_eq!(quiet.exit_code, normal.exit_code);
            assert_eq!(quiet.stdout, normal.stdout);
            assert_eq!(quiet.stderr, normal.stderr);
            assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
            assert_eq!(fs.read_str("/repo/file").unwrap(), "local\n");
            assert_eq!(ok(&fs, &["show", ":file"]), "base\n");
        }
    }
}
