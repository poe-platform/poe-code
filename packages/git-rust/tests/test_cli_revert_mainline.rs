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

mod additional_mainline_cases {
    use git_rust::{MemoryFs, execute_git_cli};

    fn ok(fs: &MemoryFs, args: &[&str]) -> String {
        let result = execute_git_cli(fs, "/repo", args);
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        result.stdout.trim().to_string()
    }

    fn merged_repo() -> MemoryFs {
        let fs = MemoryFs::new();
        ok(&fs, &["init", "-b", "main"]);
        ok(&fs, &["config", "user.name", "Tester"]);
        ok(&fs, &["config", "user.email", "tester@example.invalid"]);
        fs.write_str("/repo/base", "Base\n");
        ok(&fs, &["add", "base"]);
        ok(&fs, &["commit", "-m", "base"]);
        ok(&fs, &["switch", "-c", "topic"]);
        fs.write_str("/repo/invoice", "Topic\n");
        ok(&fs, &["add", "invoice"]);
        ok(&fs, &["commit", "-m", "invoice"]);
        ok(&fs, &["switch", "main"]);
        fs.write_str("/repo/shipping", "Main\n");
        ok(&fs, &["add", "shipping"]);
        ok(&fs, &["commit", "-m", "shipping"]);
        ok(&fs, &["merge", "--no-ff", "-m", "reconciled", "topic"]);
        fs
    }

    #[test]
    fn revert_uses_the_selected_merge_parent() {
        for (options, kept, removed, no_commit) in [
            (vec!["-m", "1", "HEAD"], "shipping", "invoice", false),
            (vec!["-m", "2", "HEAD"], "invoice", "shipping", false),
            (vec!["--mainline=2", "HEAD"], "invoice", "shipping", false),
            (
                vec!["HEAD", "--mainline", "2"],
                "invoice",
                "shipping",
                false,
            ),
            (vec!["HEAD", "-m2"], "invoice", "shipping", false),
            (
                vec!["--no-commit", "-m", "2", "HEAD"],
                "invoice",
                "shipping",
                true,
            ),
            (
                vec!["-n", "--mainline=2", "HEAD"],
                "invoice",
                "shipping",
                true,
            ),
        ] {
            let fs = merged_repo();
            let head = ok(&fs, &["rev-parse", "HEAD"]);
            let parent = ok(
                &fs,
                &[
                    "rev-parse",
                    if kept == "invoice" {
                        "HEAD^2"
                    } else {
                        "HEAD^1"
                    },
                ],
            );
            let expected_tree = git_rust::read_commit(&fs, "/repo/.git", &parent)
                .unwrap()
                .commit
                .tree;
            let mut args = vec!["revert", "--no-edit"];
            args.extend(options);
            ok(&fs, &args);
            assert!(fs.exists(&format!("/repo/{kept}")), "{args:?}");
            assert!(!fs.exists(&format!("/repo/{removed}")), "{args:?}");
            assert_eq!(ok(&fs, &["write-tree"]), expected_tree, "{args:?}");
            if no_commit {
                assert_eq!(ok(&fs, &["rev-parse", "HEAD"]), head);
                assert_eq!(ok(&fs, &["status", "--porcelain"]), format!("D  {removed}"));
            } else {
                assert_eq!(ok(&fs, &["rev-parse", "HEAD^"]), head);
                assert_eq!(
                    ok(&fs, &["ls-tree", "--name-only", "HEAD"]),
                    format!("base\n{kept}")
                );
                assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
            }
        }
    }

    #[test]
    fn invalid_mainline_leaves_the_entire_repository_unchanged() {
        for options in [
            vec!["HEAD"],
            vec!["--no-commit", "HEAD"],
            vec!["-m", "3", "HEAD"],
            vec!["--no-commit", "--mainline=3", "HEAD"],
            vec!["-m", "0", "HEAD"],
            vec!["-m", "-1", "HEAD"],
            vec!["--mainline=abc", "HEAD"],
            vec!["--mainline=", "HEAD"],
            vec!["HEAD", "-m"],
            vec!["HEAD", "--mainline"],
            vec!["--mainline=9999999999999999999999999", "HEAD"],
            vec!["-m", "2", "topic"],
            vec!["-m", "1", "topic^"],
        ] {
            let fs = merged_repo();
            let before: Vec<_> = fs
                .list_paths_under("/repo")
                .into_iter()
                .map(|path| (fs.read(&path), path))
                .collect();
            let mut args = vec!["revert"];
            args.extend(options);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_ne!(result.exit_code, 0, "{args:?}: {result:?}");
            assert!(!result.stderr.is_empty(), "{args:?}");
            let after: Vec<_> = fs
                .list_paths_under("/repo")
                .into_iter()
                .map(|path| (fs.read(&path), path))
                .collect();
            assert_eq!(after, before, "{args:?} changed repository state");
        }
    }

    #[test]
    fn mainline_one_is_valid_for_an_ordinary_commit() {
        let fs = merged_repo();
        ok(&fs, &["switch", "topic"]);
        ok(&fs, &["revert", "-m", "1", "HEAD"]);
        assert_eq!(ok(&fs, &["ls-tree", "--name-only", "HEAD"]), "base");
    }
}
