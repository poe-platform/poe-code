use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    git(&fs, &["config", "user.name", "Audit"]);
    git(&fs, &["config", "user.email", "audit@example.invalid"]);
    fs.write_str("/repo/alpha.txt", "base\n");
    fs.write_str("/repo/other.txt", "other base\n");
    git(&fs, &["add", "."]);
    git(&fs, &["commit", "-m", "initial"]);
    fs
}

// Recorded native Git behavior: --index restores the staged/unstaged split;
// choosing index restoration does not change the restored working-tree bytes.
#[test]
fn apply_and_pop_restore_saved_index_only_when_requested() {
    for op in ["apply", "pop"] {
        for restore_index in [false, true] {
            let fs = repo();
            fs.write_str("/repo/alpha.txt", "staged\n");
            git(&fs, &["add", "alpha.txt"]);
            fs.write_str("/repo/alpha.txt", "working\n");
            git(&fs, &["stash", "push", "-u", "-m", "save"]);
            assert_eq!(git(&fs, &["status", "--porcelain"]), "");
            let stash = git(&fs, &["stash", "list"]);

            let mut args = vec!["stash", op];
            if restore_index {
                args.push("--index");
            }
            git(&fs, &args);

            assert_eq!(git(&fs, &["show", "HEAD:alpha.txt"]), "base\n");
            assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "working\n");
            assert_eq!(
                git(&fs, &["show", ":alpha.txt"]),
                if restore_index { "staged\n" } else { "base\n" }
            );
            assert_eq!(
                git(&fs, &["status", "--porcelain"]),
                if restore_index {
                    "MM alpha.txt\n"
                } else {
                    " M alpha.txt\n"
                }
            );
            assert_eq!(
                git(&fs, &["stash", "list"]),
                if op == "pop" { "\n" } else { &stash }
            );
        }
    }
}

#[test]
fn index_restoration_handles_additions_and_deletions_independently_of_worktree() {
    let fs = repo();
    git(&fs, &["rm", "alpha.txt"]);
    fs.write_str("/repo/added.txt", "staged new\n");
    git(&fs, &["add", "added.txt"]);
    fs.write_str("/repo/added.txt", "working new\n");
    git(&fs, &["stash", "push", "-u"]);
    git(&fs, &["stash", "pop", "--index"]);

    assert_eq!(git(&fs, &["show", ":added.txt"]), "staged new\n");
    assert_eq!(git(&fs, &["ls-files", "--", "alpha.txt"]), "");
    assert_eq!(fs.read_str("/repo/added.txt").unwrap(), "working new\n");
    assert!(!fs.exists("/repo/alpha.txt"));
    assert_eq!(
        git(&fs, &["status", "--porcelain"]),
        "AM added.txt\nD  alpha.txt\n"
    );
}

#[test]
fn path_limited_stash_restores_index_and_preserves_unrelated_local_edits() {
    let fs = repo();
    fs.write_str("/repo/alpha.txt", "staged\n");
    git(&fs, &["add", "alpha.txt"]);
    fs.write_str("/repo/alpha.txt", "working\n");
    git(&fs, &["stash", "push", "--", "alpha.txt"]);
    fs.write_str("/repo/other.txt", "other working\n");
    git(&fs, &["stash", "pop", "--index"]);

    assert_eq!(git(&fs, &["show", ":alpha.txt"]), "staged\n");
    assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "working\n");
    assert_eq!(git(&fs, &["show", ":other.txt"]), "other base\n");
    assert_eq!(fs.read_str("/repo/other.txt").unwrap(), "other working\n");
    assert_eq!(
        git(&fs, &["status", "--porcelain"]),
        "MM alpha.txt\n M other.txt\n"
    );
}

#[test]
fn index_restoration_preserves_edits_reverted_in_the_worktree() {
    let fs = repo();
    fs.write_str("/repo/alpha.txt", "staged\n");
    git(&fs, &["add", "alpha.txt"]);
    fs.write_str("/repo/alpha.txt", "base\n");
    git(&fs, &["stash", "push"]);
    git(&fs, &["stash", "pop", "--index"]);

    assert_eq!(git(&fs, &["show", ":alpha.txt"]), "staged\n");
    assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "base\n");
    assert_eq!(git(&fs, &["status", "--porcelain"]), "MM alpha.txt\n");
}

#[test]
fn worktree_conflict_with_index_flag_keeps_conflict_stages_and_stash() {
    let fs = repo();
    fs.write_str("/repo/alpha.txt", "saved\n");
    git(&fs, &["stash", "push"]);
    fs.write_str("/repo/alpha.txt", "other\n");
    git(&fs, &["commit", "-am", "other"]);
    let stash = git(&fs, &["stash", "list"]);

    let result = execute_git_cli(&fs, "/repo", &["stash", "pop", "--index"]);

    assert_ne!(result.exit_code, 0);
    assert_eq!(git(&fs, &["status", "--porcelain"]), "UU alpha.txt\n");
    assert_eq!(git(&fs, &["ls-files", "-u"]).lines().count(), 3);
    assert_eq!(
        fs.read_str("/repo/alpha.txt").unwrap(),
        "<<<<<<< Updated upstream\nother\n=======\nsaved\n>>>>>>> Stashed changes\n"
    );
    assert_eq!(git(&fs, &["stash", "list"]), stash);
}

#[test]
fn conflicting_index_restoration_keeps_stash_index_and_worktree() {
    for op in ["apply", "pop"] {
        let fs = repo();
        fs.write_str("/repo/alpha.txt", "staged\n");
        git(&fs, &["add", "alpha.txt"]);
        fs.write_str("/repo/alpha.txt", "working\n");
        git(&fs, &["stash", "push"]);
        fs.write_str("/repo/alpha.txt", "other\n");
        git(&fs, &["add", "alpha.txt"]);
        let index = fs.read("/repo/.git/index");
        let stash = git(&fs, &["stash", "list"]);

        let result = execute_git_cli(&fs, "/repo", &["stash", op, "--index"]);

        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read("/repo/.git/index"), index);
        assert_eq!(fs.read_str("/repo/alpha.txt").unwrap(), "other\n");
        assert_eq!(git(&fs, &["stash", "list"]), stash);
    }
}

// Recorded with native Git 2.56.1: all four restore modes keep added.txt
// staged and note.txt untracked, including when both were saved together.
#[test]
fn untracked_stash_files_remain_untracked_while_added_files_remain_staged() {
    for op in ["apply", "pop"] {
        for restore_index in [false, true] {
            let fs = repo();
            fs.write_str("/repo/added.txt", "added\n");
            git(&fs, &["add", "added.txt"]);
            fs.write_str("/repo/note.txt", "untracked\n");
            git(&fs, &["stash", "push", "-u"]);
            assert!(!fs.exists("/repo/note.txt"));
            assert!(!fs.exists("/repo/added.txt"));
            let saved = git(&fs, &["stash", "list"]);

            let mut args = vec!["stash", op];
            if restore_index {
                args.push("--index");
            }
            git(&fs, &args);

            assert_eq!(fs.read_str("/repo/note.txt").unwrap(), "untracked\n");
            assert_eq!(fs.read_str("/repo/added.txt").unwrap(), "added\n");
            assert_eq!(
                git(&fs, &["status", "--porcelain"]),
                "A  added.txt\n?? note.txt\n"
            );
            assert_eq!(git(&fs, &["ls-files"]), "added.txt\nalpha.txt\nother.txt\n");
            assert_eq!(
                git(&fs, &["stash", "list"]),
                if op == "pop" { "\n" } else { &saved }
            );
            git(&fs, &["commit", "-m", "added only"]);
            assert_eq!(git(&fs, &["status", "--porcelain"]), "?? note.txt\n");
        }
    }
}

#[test]
fn path_limited_untracked_stash_preserves_unselected_files() {
    let fs = repo();
    fs.write_str("/repo/note.txt", "untracked\n");
    fs.write_str("/repo/outside.txt", "keep\n");
    git(&fs, &["stash", "push", "-u", "--", "note.txt"]);
    assert!(!fs.exists("/repo/note.txt"));
    assert_eq!(fs.read_str("/repo/outside.txt").unwrap(), "keep\n");
    git(&fs, &["stash", "pop"]);
    assert_eq!(fs.read_str("/repo/note.txt").unwrap(), "untracked\n");
    assert_eq!(
        git(&fs, &["status", "--porcelain"]),
        "?? note.txt\n?? outside.txt\n"
    );
    assert_eq!(git(&fs, &["ls-files"]), "alpha.txt\nother.txt\n");
}

#[test]
fn tracked_stash_conflict_does_not_stage_restored_untracked_files() {
    for restore_index in [false, true] {
        let fs = repo();
        fs.write_str("/repo/alpha.txt", "saved\n");
        fs.write_str("/repo/note.txt", "untracked\n");
        git(&fs, &["stash", "push", "-u"]);
        fs.write_str("/repo/alpha.txt", "other\n");
        git(&fs, &["commit", "-am", "other"]);
        let saved = git(&fs, &["stash", "list"]);
        let mut args = vec!["stash", "pop"];
        if restore_index {
            args.push("--index");
        }
        assert_ne!(execute_git_cli(&fs, "/repo", &args).exit_code, 0);
        assert_eq!(fs.read_str("/repo/note.txt").unwrap(), "untracked\n");
        assert_eq!(
            git(&fs, &["status", "--porcelain"]),
            "UU alpha.txt\n?? note.txt\n"
        );
        assert_eq!(git(&fs, &["ls-files", "-u"]).lines().count(), 3);
        assert_eq!(git(&fs, &["stash", "list"]), saved);
    }
}
