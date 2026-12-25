use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn repo(committed: bool) -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/a", "base\n");
    fs.write_str("/repo/b", "second\n");
    git(&fs, &["add", "a", "b"]);
    if committed {
        git(&fs, &["commit", "-m", "base"]);
    }
    fs
}

#[test]
fn cached_removal_refuses_to_discard_unique_staged_content() {
    for committed in [false, true] {
        let fs = repo(committed);
        fs.write_str("/repo/a", "staged");
        git(&fs, &["add", "a"]);
        fs.write_str("/repo/a", "newer");
        let index = fs.read("/repo/.git/index").unwrap();
        let head = fs.read("/repo/.git/HEAD").unwrap();
        let result = execute_git_cli(&fs, "/repo", &["rm", "--cached", "b", "a"]);
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "error: the following file has staged content different from both the\nfile and the HEAD:\n    a\n(use -f to force removal)\n");
        assert!(result.stderr.contains("a"));
        assert_eq!(fs.read("/repo/.git/index").unwrap(), index);
        assert_eq!(fs.read("/repo/.git/HEAD").unwrap(), head);
        assert_eq!(git(&fs, &["show", ":a"]), "staged");
        assert_eq!(git(&fs, &["show", ":b"]), "second\n");
        assert_eq!(fs.read_str("/repo/a").unwrap(), "newer");
        assert_eq!(fs.read_str("/repo/b").unwrap(), "second\n");
        if committed {
            assert_eq!(git(&fs, &["show", "HEAD:a"]), "base\n");
        }
    }
}

#[test]
fn cached_removal_allows_matching_head_worktree_or_missing_file() {
    for (committed, staged, working) in [
        (true, "base\n", Some("newer")),
        (true, "staged", Some("staged")),
        (true, "staged", None),
        (false, "staged", Some("staged")),
        (false, "staged", None),
    ] {
        let fs = repo(committed);
        fs.write_str("/repo/a", staged);
        git(&fs, &["add", "a"]);
        if let Some(content) = working {
            fs.write_str("/repo/a", content);
        } else {
            fs.unlink("/repo/a").unwrap();
        }
        git(&fs, &["rm", "--cached", "a"]);
        assert_eq!(git(&fs, &["ls-files"]), "b\n");
        assert_eq!(fs.read_str("/repo/a").as_deref(), working);
        assert_eq!(git(&fs, &["show", ":b"]), "second\n");
    }
}

#[test]
fn forced_cached_removal_preserves_working_file() {
    for force in ["-f", "--force"] {
        let fs = repo(true);
        fs.write_str("/repo/a", "staged");
        git(&fs, &["add", "a"]);
        fs.write_str("/repo/a", "newer");
        git(&fs, &["rm", "--cached", force, "a"]);
        assert_eq!(git(&fs, &["ls-files"]), "b\n");
        assert_eq!(fs.read_str("/repo/a").unwrap(), "newer");
        assert_eq!(git(&fs, &["show", "HEAD:a"]), "base\n");
    }
}

#[test]
fn recursive_cached_removal_checks_every_selected_entry_before_removing_any() {
    let fs = repo(true);
    fs.write_str("/repo/sub/a", "same");
    fs.write_str("/repo/sub/b", "staged");
    git(&fs, &["add", "sub"]);
    fs.write_str("/repo/sub/b", "newer");
    let index = fs.read("/repo/.git/index").unwrap();
    let result = execute_git_cli(&fs, "/repo", &["rm", "--cached", "-r", "sub"]);
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(fs.read("/repo/.git/index").unwrap(), index);
    assert_eq!(fs.read_str("/repo/sub/a").unwrap(), "same");
    assert_eq!(fs.read_str("/repo/sub/b").unwrap(), "newer");
}

#[test]
fn cached_removal_preserves_unique_staged_file_mode() {
    let fs = repo(true);
    git(&fs, &["config", "core.filemode", "true"]);
    fs.write_with_mode("/repo/a", b"base\n", 0o100755);
    git(&fs, &["add", "a"]);
    fs.write_with_mode("/repo/a", b"base\n", 0o100644);
    let index = fs.read("/repo/.git/index").unwrap();
    let result = execute_git_cli(&fs, "/repo", &["rm", "--cached", "a"]);
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(fs.read("/repo/.git/index").unwrap(), index);
    assert_eq!(fs.lstat("/repo/a").unwrap().mode, 0o100644);
    assert_eq!(fs.read_str("/repo/a").unwrap(), "base\n");
}

#[test]
fn cached_removal_honors_disabled_worktree_filemode_checks() {
    let fs = repo(true);
    fs.write_with_mode("/repo/a", b"staged", 0o100755);
    git(&fs, &["add", "a"]);
    fs.write_with_mode("/repo/a", b"staged", 0o100644);
    git(&fs, &["config", "core.filemode", "false"]);
    git(&fs, &["rm", "--cached", "a"]);
    assert_eq!(git(&fs, &["ls-files"]), "b\n");
    assert_eq!(fs.read_str("/repo/a").unwrap(), "staged");
    assert_eq!(fs.lstat("/repo/a").unwrap().mode, 0o100644);
}
