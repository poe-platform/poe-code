use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn snapshot(fs: &MemoryFs) -> Vec<(String, Option<Vec<u8>>)> {
    fs.list_paths_under("/repo")
        .into_iter()
        .map(|path| {
            let bytes = fs.read(&path);
            (path, bytes)
        })
        .collect()
}

fn setup() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Tester"]);
    ok(&fs, &["config", "user.email", "tester@example.invalid"]);
    fs.write_str("/repo/a", "base\n");
    fs.write_str("/repo/b", "second\n");
    fs.write_str("/repo/deleted", "base\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    ok(&fs, &["switch", "-c", "topic"]);
    fs.write_str("/repo/a", "topic\n");
    fs.write_str("/repo/new", "topic\n");
    ok(&fs, &["rm", "deleted"]);
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "topic"]);
    ok(&fs, &["switch", "main"]);
    fs
}

#[test]
fn guarded_reset_rejects_collisions_without_mutating_any_repository_state() {
    for mode in ["--keep", "--merge"] {
        for path in ["a", "deleted", "new"] {
            let fs = setup();
            fs.write_str(&format!("/repo/{path}"), "local");
            let before = snapshot(&fs);
            let result = execute_git_cli(&fs, "/repo", &["reset", mode, "topic"]);
            assert_eq!(result.exit_code, 128, "{mode} {path}: {result:?}");
            assert!(result.stderr.contains(path), "{}", result.stderr);
            assert_eq!(snapshot(&fs), before, "{mode} {path}");
            assert_eq!(ok(&fs, &["show", "HEAD:a"]), "base\n");
            assert_eq!(ok(&fs, &["show", ":a"]), "base\n");
            assert_eq!(
                fs.read_str(&format!("/repo/{path}")).as_deref(),
                Some("local")
            );
        }
    }
}

#[test]
fn guarded_reset_updates_clean_paths_and_preserves_unrelated_work() {
    for mode in ["--keep", "--merge"] {
        let fs = setup();
        fs.write_str("/repo/b", "local\n");
        fs.write_str("/repo/untracked", "untracked\n");
        let target = ok(&fs, &["rev-parse", "topic"]);
        ok(&fs, &["reset", mode, "topic"]);
        assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), target);
        assert_eq!(ok(&fs, &["symbolic-ref", "HEAD"]), "refs/heads/main\n");
        assert_eq!(ok(&fs, &["show", ":a"]), "topic\n");
        assert_eq!(fs.read_str("/repo/a").as_deref(), Some("topic\n"));
        assert_eq!(fs.read_str("/repo/new").as_deref(), Some("topic\n"));
        assert!(!fs.exists("/repo/deleted"));
        assert_eq!(fs.read_str("/repo/b").as_deref(), Some("local\n"));
        assert_eq!(
            fs.read_str("/repo/untracked").as_deref(),
            Some("untracked\n")
        );
    }
}

#[test]
fn guarded_reset_obeys_head_index_and_worktree_rules() {
    // Expected results checked against native Git. None means a missing working file.
    for (target, staged, working, keep_result, merge_result) in [
        ("topic", "base\n", Some("local"), None, None),
        (
            "topic",
            "topic\n",
            Some("local"),
            Some("local"),
            Some("local"),
        ),
        ("topic", "staged", Some("staged"), None, Some("topic\n")),
        ("topic", "staged", Some("local"), None, None),
        ("topic", "base\n", Some("topic\n"), None, None),
        ("topic", "base\n", None, Some("topic\n"), Some("topic\n")),
        ("HEAD", "staged", Some("local"), Some("local"), None),
        (
            "HEAD",
            "staged",
            Some("staged"),
            Some("staged"),
            Some("base\n"),
        ),
    ] {
        for (mode, expected) in [("--keep", keep_result), ("--merge", merge_result)] {
            let fs = setup();
            fs.write_str("/repo/a", staged);
            ok(&fs, &["add", "a"]);
            if let Some(working) = working {
                fs.write_str("/repo/a", working);
            } else {
                fs.unlink("/repo/a").unwrap();
            }
            let before = snapshot(&fs);
            let result = execute_git_cli(&fs, "/repo", &["reset", mode, target]);
            if let Some(expected) = expected {
                assert_eq!(
                    result.exit_code, 0,
                    "{mode} {target} {staged:?} {working:?}: {result:?}"
                );
                assert_eq!(fs.read_str("/repo/a").as_deref(), Some(expected));
                assert_eq!(
                    ok(&fs, &["show", ":a"]),
                    if target == "HEAD" {
                        "base\n"
                    } else {
                        "topic\n"
                    }
                );
            } else {
                assert_eq!(
                    result.exit_code, 128,
                    "{mode} {target} {staged:?} {working:?}: {result:?}"
                );
                assert_eq!(snapshot(&fs), before);
            }
        }
    }
}

#[test]
fn guarded_reset_rejects_invalid_revisions_and_pathspecs() {
    for mode in ["--keep", "--merge"] {
        for args in [
            vec!["reset", mode, "missing"],
            vec!["reset", mode, "topic", "--", "a"],
        ] {
            let fs = setup();
            let before = snapshot(&fs);
            assert_ne!(
                execute_git_cli(&fs, "/repo", &args).exit_code,
                0,
                "{args:?}"
            );
            assert_eq!(snapshot(&fs), before);
        }
    }
}

#[test]
fn guarded_reset_checks_file_modes_and_symlink_edits() {
    for mode in ["--keep", "--merge"] {
        for symlink in [false, true] {
            let fs = setup();
            if symlink {
                fs.writelink("/repo/a", b"b").unwrap();
            } else {
                fs.write_with_mode("/repo/a", b"base\n", 0o100755);
            }
            let before = snapshot(&fs);
            let stat = fs.lstat("/repo/a").unwrap();
            assert_eq!(
                execute_git_cli(&fs, "/repo", &["reset", mode, "topic"]).exit_code,
                128
            );
            assert_eq!(snapshot(&fs), before);
            assert_eq!(fs.lstat("/repo/a").unwrap().mode, stat.mode);
            assert_eq!(fs.read_str("/repo/b").as_deref(), Some("second\n"));
        }
    }
}

#[test]
fn guarded_reset_does_not_follow_replaced_symlinks() {
    for mode in ["--keep", "--merge"] {
        let fs = setup();
        fs.writelink("/repo/a", b"b").unwrap();
        ok(&fs, &["add", "a"]);
        ok(&fs, &["commit", "-m", "symlink"]);
        ok(&fs, &["reset", mode, "topic"]);
        assert!(!fs.lstat("/repo/a").unwrap().is_symbolic_link());
        assert_eq!(fs.read_str("/repo/a").as_deref(), Some("topic\n"));
        assert_eq!(fs.read_str("/repo/b").as_deref(), Some("second\n"));
    }
}
