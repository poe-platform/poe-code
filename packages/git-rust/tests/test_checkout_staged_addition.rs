use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn setup() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Tester"]);
    ok(&fs, &["config", "user.email", "tester@example.invalid"]);
    fs.write_str("/repo/a", "base\n");
    fs.write_str("/repo/b", "second\n");
    fs.write_str("/repo/removed", "old\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    ok(&fs, &["checkout", "-b", "topic"]);
    fs.write_str("/repo/a", "topic\n");
    fs.write_str("/repo/added", "new\n");
    ok(&fs, &["rm", "removed"]);
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "topic"]);
    ok(&fs, &["checkout", "main"]);
    fs.write_with_mode("/repo/z", b"local", 0o100755);
    ok(&fs, &["add", "z"]);
    fs
}

#[test]
fn checkout_preserves_unrelated_staged_additions() {
    for args in [
        vec!["switch", "-c", "work", "topic"],
        vec!["checkout", "-b", "work", "topic"],
        vec!["switch", "-C", "work", "topic"],
        vec!["checkout", "-B", "work", "topic"],
        vec!["switch", "topic"],
    ] {
        for working in [Some("local"), Some("unstaged"), None] {
            let fs = setup();
            let staged = ok(&fs, &["ls-files", "--stage", "z"]);
            if let Some(working) = working {
                fs.write_with_mode("/repo/z", working.as_bytes(), 0o100755);
            } else {
                fs.unlink("/repo/z").unwrap();
            }
            let target = ok(&fs, &["rev-parse", "topic"]);
            ok(&fs, &args);
            assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), target);
            assert_eq!(
                ok(&fs, &["branch", "--show-current"]),
                if args.len() == 2 { "topic\n" } else { "work\n" }
            );
            assert_eq!(ok(&fs, &["ls-files", "--stage", "z"]), staged);
            assert_eq!(ok(&fs, &["show", ":z"]), "local");
            assert_eq!(fs.read_str("/repo/z").as_deref(), working);
            assert_eq!(fs.read_str("/repo/a").as_deref(), Some("topic\n"));
            assert_eq!(fs.read_str("/repo/b").as_deref(), Some("second\n"));
            assert_eq!(fs.read_str("/repo/added").as_deref(), Some("new\n"));
            assert!(!fs.exists("/repo/removed"));
            assert_eq!(ok(&fs, &["ls-files"]), "a\nadded\nb\nz\n");
            ok(&fs, &["commit", "-m", "keep staged addition"]);
            assert_eq!(ok(&fs, &["show", "HEAD:z"]), "local");
        }
    }
}

#[test]
fn refused_branch_checkout_preserves_staged_additions() {
    for args in [
        ["switch", "-c", "work", "topic"],
        ["checkout", "-b", "work", "topic"],
    ] {
        let fs = setup();
        fs.write_str("/repo/a", "conflicting local edit");
        let index = fs.read("/repo/.git/index");
        let head = ok(&fs, &["rev-parse", "HEAD"]);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read("/repo/.git/index"), index);
        assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
        assert_eq!(ok(&fs, &["branch", "--show-current"]), "main\n");
        assert!(!fs.exists("/repo/.git/refs/heads/work"));
        assert_eq!(fs.read_str("/repo/z").as_deref(), Some("local"));
        assert_eq!(
            fs.read_str("/repo/a").as_deref(),
            Some("conflicting local edit")
        );
    }
}

#[test]
fn checkout_rejects_conflicting_staged_addition_even_without_working_copy() {
    for args in [
        vec!["switch", "topic"],
        vec!["checkout", "topic"],
        vec!["switch", "-c", "work", "topic"],
        vec!["checkout", "-b", "work", "topic"],
    ] {
        for working in [None, Some("new\n")] {
            let fs = setup();
            fs.write_str("/repo/added", "unique staged text\n");
            ok(&fs, &["add", "added"]);
            if let Some(content) = working {
                fs.write_str("/repo/added", content);
            } else {
                fs.unlink("/repo/added").unwrap();
            }
            let index = fs.read("/repo/.git/index");
            let head = ok(&fs, &["rev-parse", "HEAD"]);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_ne!(result.exit_code, 0, "{args:?}: {}", result.stdout);
            assert!(result.stderr.contains("added"));
            assert_eq!(fs.read("/repo/.git/index"), index);
            assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
            assert_eq!(ok(&fs, &["branch", "--show-current"]), "main\n");
            assert_eq!(ok(&fs, &["show", ":added"]), "unique staged text\n");
            assert_eq!(fs.read_str("/repo/added").as_deref(), working);
            assert_eq!(fs.read_str("/repo/a").as_deref(), Some("base\n"));
            assert!(!fs.exists("/repo/.git/refs/heads/work"));
        }
    }
}

#[test]
fn checkout_rejects_staged_addition_with_conflicting_mode() {
    let fs = setup();
    fs.write_with_mode("/repo/added", b"new\n", 0o100755);
    ok(&fs, &["add", "added"]);
    fs.unlink("/repo/added").unwrap();
    let index = fs.read("/repo/.git/index");
    let result = execute_git_cli(&fs, "/repo", &["switch", "topic"]);
    assert_ne!(result.exit_code, 0);
    assert_eq!(fs.read("/repo/.git/index"), index);
    assert_eq!(ok(&fs, &["branch", "--show-current"]), "main\n");
    assert!(!fs.exists("/repo/added"));
}

#[test]
fn checkout_allows_matching_or_forced_staged_addition() {
    for command in ["switch", "checkout"] {
        for force in [false, true] {
            let fs = setup();
            fs.write_str(
                "/repo/added",
                if force {
                    "unique staged text\n"
                } else {
                    "new\n"
                },
            );
            ok(&fs, &["add", "added"]);
            fs.unlink("/repo/added").unwrap();
            let mut args = vec![command, "topic"];
            if force {
                args.push("--force");
            }
            ok(&fs, &args);
            assert_eq!(ok(&fs, &["branch", "--show-current"]), "topic\n");
            assert_eq!(ok(&fs, &["show", ":added"]), "new\n");
        }
    }
}

#[test]
fn forced_checkout_still_replaces_the_index() {
    let fs = setup();
    ok(&fs, &["checkout", "-f", "topic"]);
    assert_eq!(ok(&fs, &["ls-files"]), "a\nadded\nb\n");
    assert_eq!(ok(&fs, &["show", ":a"]), "topic\n");
}

#[test]
fn checkout_rejects_target_deletion_of_staged_changes() {
    for args in [
        vec!["switch", "topic"],
        vec!["checkout", "topic"],
        vec!["switch", "-c", "work", "topic"],
        vec!["checkout", "-b", "work", "topic"],
    ] {
        for (content, mode) in [("staged-only-revision", 0o100644), ("old\n", 0o100755)] {
            for working in [None, Some("old\n"), Some(content)] {
                let fs = setup();
                fs.write_with_mode("/repo/removed", content.as_bytes(), mode);
                ok(&fs, &["add", "removed"]);
                if let Some(working) = working {
                    fs.write_str("/repo/removed", working);
                } else {
                    fs.unlink("/repo/removed").unwrap();
                }
                let index = fs.read("/repo/.git/index");
                let head = ok(&fs, &["rev-parse", "HEAD"]);
                let result = execute_git_cli(&fs, "/repo", &args);
                assert_ne!(result.exit_code, 0, "{args:?}, {content:?}, {working:?}");
                assert!(result.stderr.contains("removed"));
                assert_eq!(fs.read("/repo/.git/index"), index);
                assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
                assert_eq!(ok(&fs, &["branch", "--show-current"]), "main\n");
                assert_eq!(ok(&fs, &["show", ":removed"]), content);
                assert_eq!(fs.read_str("/repo/removed").as_deref(), working);
                assert_eq!(fs.read_str("/repo/a").as_deref(), Some("base\n"));
                assert!(!fs.exists("/repo/added"));
                assert!(!fs.exists("/repo/.git/refs/heads/work"));
            }
        }
    }
}

#[test]
fn checkout_allows_target_deletion_when_index_is_unchanged_or_forced() {
    for command in ["switch", "checkout"] {
        for force in [false, true] {
            let fs = setup();
            if force {
                fs.write_str("/repo/removed", "staged-only-revision");
                ok(&fs, &["add", "removed"]);
            }
            fs.unlink("/repo/removed").unwrap();
            let mut args = vec![command, "topic"];
            if force {
                args.push("--force");
            }
            ok(&fs, &args);
            assert_eq!(ok(&fs, &["branch", "--show-current"]), "topic\n");
            assert_eq!(ok(&fs, &["ls-files", "removed"]), "");
            assert!(!fs.exists("/repo/removed"));
        }
    }
}
