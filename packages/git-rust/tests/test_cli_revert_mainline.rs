use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn merged_repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Audit"]);
    ok(&fs, &["config", "user.email", "audit@example.invalid"]);
    for (path, text) in [("base", "Base"), ("invoice", "Topic"), ("shipping", "Main")] {
        if path == "invoice" {
            ok(&fs, &["switch", "-c", "topic"]);
        } else if path == "shipping" {
            ok(&fs, &["switch", "main"]);
        }
        fs.write_str(&format!("/repo/{path}"), text);
        ok(&fs, &["add", path]);
        ok(&fs, &["commit", "-m", path]);
    }
    ok(&fs, &["merge", "--no-ff", "-m", "reconciled", "topic"]);
    fs
}

#[test]
fn revert_merge_selects_mainline_in_worktree_index_and_commit() {
    for (flags, retained, removed) in [
        (vec!["-m", "1"], "shipping", "invoice"),
        (vec!["-m", "2"], "invoice", "shipping"),
        (vec!["--mainline", "2"], "invoice", "shipping"),
        (vec!["--mainline=2"], "invoice", "shipping"),
        (vec!["-m2"], "invoice", "shipping"),
    ] {
        for mode in ["--no-edit", "--no-commit", "-n"] {
            let fs = merged_repo();
            let head = ok(&fs, &["rev-parse", "HEAD"]);
            let mut args = vec!["revert", mode];
            args.extend(&flags);
            args.push("HEAD");
            ok(&fs, &args);
            assert!(fs.exists(&format!("/repo/{retained}")), "{args:?}");
            assert!(!fs.exists(&format!("/repo/{removed}")), "{args:?}");
            let expected = format!("base\n{retained}\n");
            let tree = ok(&fs, &["write-tree"]);
            assert_eq!(ok(&fs, &["ls-tree", "--name-only", tree.trim()]), expected);
            if mode == "--no-edit" {
                assert_ne!(ok(&fs, &["rev-parse", "HEAD"]), head);
                assert_eq!(ok(&fs, &["ls-tree", "--name-only", "HEAD"]), expected);
            } else {
                assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
            }
        }
    }
}

#[test]
fn revert_invalid_mainline_preserves_repository() {
    for flags in [
        vec![],
        vec!["-m", "3"],
        vec!["--mainline=3"],
        vec!["-m", "0"],
        vec!["-m", "-1"],
        vec!["--mainline=abc"],
        vec!["--mainline="],
        vec!["-m"],
        vec!["--mainline"],
    ] {
        for mode in ["--no-edit", "--no-commit"] {
            let fs = merged_repo();
            let head = ok(&fs, &["rev-parse", "HEAD"]);
            let index = fs.read("/repo/.git/index");
            let mut args = vec!["revert", mode, "HEAD"];
            args.extend(&flags);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_ne!(result.exit_code, 0, "{args:?}");
            assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head, "{args:?}");
            assert_eq!(fs.read("/repo/.git/index"), index, "{args:?}");
            assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("Topic"));
            assert_eq!(fs.read_str("/repo/shipping").as_deref(), Some("Main"));
        }
    }
}
