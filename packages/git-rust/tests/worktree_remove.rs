use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, cwd: &str, args: &[&str]) -> String {
    let result = execute_git_cli(fs, cwd, args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn fixture() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, "/repo", &["init", "-b", "main"]);
    git(&fs, "/repo", &["config", "user.name", "Test"]);
    git(
        &fs,
        "/repo",
        &["config", "user.email", "test@example.invalid"],
    );
    fs.write_str("/repo/sub/file", "base\n");
    fs.symlink("/outside", "/repo/link").unwrap();
    fs.write_str("/outside/keep", "unrelated\n");
    git(&fs, "/repo", &["add", "."]);
    git(&fs, "/repo", &["commit", "-m", "base"]);
    git(&fs, "/repo", &["worktree", "add", "/wt"]);
    fs
}

fn snapshot(fs: &MemoryFs) -> Vec<(String, Vec<u8>)> {
    fs.list_paths_under("/")
        .into_iter()
        .map(|path| {
            let contents = fs
                .readlink(&path)
                .or_else(|_| fs.read_file(&path))
                .unwrap_or_default();
            (path, contents)
        })
        .collect()
}

#[test]
fn removes_clean_worktree_and_registration_without_following_symlinks() {
    for (cwd, path) in [("/repo", "../wt/"), ("/wt", ".")] {
        let fs = fixture();
        git(&fs, "/repo", &["worktree", "add", "/other"]);
        git(&fs, cwd, &["worktree", "remove", path]);
        assert!(fs.lstat("/wt").is_err());
        assert!(fs.lstat("/repo/.git/worktrees/wt").is_err());
        let listed = git(&fs, "/repo", &["worktree", "list"]);
        assert!(!listed.contains("/wt"), "{listed}");
        assert!(listed.contains("/other"));
        assert_eq!(fs.read_str("/repo/sub/file").as_deref(), Some("base\n"));
        assert_eq!(fs.read_str("/other/sub/file").as_deref(), Some("base\n"));
        assert_eq!(fs.read_str("/outside/keep").as_deref(), Some("unrelated\n"));
    }
}

#[test]
fn refuses_dirty_untracked_and_locked_worktrees_without_mutation() {
    for change in [
        "modified",
        "deleted",
        "staged",
        "untracked",
        "mode",
        "locked",
        "index",
        "head",
        "nested",
    ] {
        let fs = fixture();
        match change {
            "modified" => fs.write_str("/wt/sub/file", "dirty\n"),
            "deleted" => fs.unlink("/wt/sub/file").unwrap(),
            "staged" => {
                fs.write_str("/wt/sub/file", "staged\n");
                git(&fs, "/wt", &["add", "sub/file"]);
                fs.write_str("/wt/sub/file", "base\n");
            }
            "untracked" => fs.write_str("/wt/new/file", "untracked\n"),
            "mode" => fs.write_with_mode("/wt/sub/file", b"base\n", 0o100755),
            "locked" => fs.write_str("/repo/.git/worktrees/wt/locked", "reason"),
            "index" => fs.write_str("/repo/.git/worktrees/wt/index", "invalid"),
            "head" => fs.write_str("/repo/.git/worktrees/wt/HEAD", "invalid"),
            "nested" => {
                git(&fs, "/wt/nested", &["init"]);
            }
            _ => unreachable!(),
        }
        let before = snapshot(&fs);
        let result = execute_git_cli(&fs, "/repo", &["worktree", "remove", "/wt"]);
        assert_ne!(result.exit_code, 0, "{change}: {}", result.stderr);
        assert_eq!(snapshot(&fs), before, "{change}");
    }
}

#[test]
fn rejects_missing_unregistered_main_and_foreign_targets() {
    for target in [
        "/missing",
        "/outside",
        "/repo",
        "/repo/.git",
        "/elsewhere/wt",
    ] {
        let fs = fixture();
        fs.write_str("/elsewhere/wt/keep", "unregistered\n");
        let before = snapshot(&fs);
        let result = execute_git_cli(&fs, "/repo", &["worktree", "remove", target]);
        assert_ne!(result.exit_code, 0, "{target}");
        assert_eq!(snapshot(&fs), before, "{target}");
    }
}

#[test]
fn rejects_invalid_arguments_including_unsupported_force() {
    for args in [
        vec!["worktree", "remove"],
        vec!["worktree", "remove", "/wt", "/outside"],
        vec!["worktree", "remove", "--force", "/wt"],
        vec!["worktree", "remove", "-f", "/wt"],
    ] {
        let fs = fixture();
        let before = snapshot(&fs);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_ne!(result.exit_code, 0, "{args:?}");
        assert_eq!(snapshot(&fs), before);
    }
}

#[test]
fn rejects_broken_ownership_before_cleanup() {
    for change in [
        "backlink",
        "commondir",
        "metadata-symlink",
        "pointer-symlink",
        "parent-symlink",
        "overlap",
    ] {
        let fs = fixture();
        match change {
            "backlink" => fs.write_str("/repo/.git/worktrees/wt/gitdir", "/outside/.git\n"),
            "commondir" => fs.write_str("/repo/.git/worktrees/wt/commondir", "/outside\n"),
            "metadata-symlink" => {
                fs.rm_recursive("/repo/.git/worktrees/wt").unwrap();
                fs.symlink("/outside", "/repo/.git/worktrees/wt").unwrap();
            }
            "pointer-symlink" => {
                fs.unlink("/wt/.git").unwrap();
                fs.write_str("/outside/pointer", "gitdir: /repo/.git/worktrees/wt\n");
                fs.symlink("/outside/pointer", "/wt/.git").unwrap();
            }
            "parent-symlink" => {
                fs.symlink("/repo/.git", "/alias").unwrap();
                fs.write_str("/wt/.git", "gitdir: /alias/worktrees/wt\n");
            }
            "overlap" => {
                fs.write_str("/repo/.git/worktrees/wt/gitdir", "/repo/.git\n");
            }
            _ => unreachable!(),
        }
        let before = snapshot(&fs);
        let result = execute_git_cli(&fs, "/repo", &["worktree", "remove", "/wt"]);
        assert_ne!(result.exit_code, 0, "{change}");
        assert_eq!(snapshot(&fs), before, "{change}");
    }
}

#[test]
fn registration_identity_and_relative_commondir_do_not_depend_on_basename() {
    let fs = fixture();
    fs.cp_recursive(
        "/repo/.git/worktrees/wt",
        "/repo/.git/worktrees/registered-id",
    )
    .unwrap();
    fs.rm_recursive("/repo/.git/worktrees/wt").unwrap();
    fs.write_str("/wt/.git", "gitdir: ../repo/.git/worktrees/registered-id\n");
    fs.write_str("/repo/.git/worktrees/registered-id/commondir", "../..\n");
    git(&fs, "/repo", &["worktree", "remove", "--", "/wt"]);
    assert!(!fs.exists("/wt"));
    assert!(!fs.exists("/repo/.git/worktrees/registered-id"));
}
