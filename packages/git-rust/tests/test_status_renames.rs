use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Test"]);
    ok(&fs, &["config", "user.email", "test@example.com"]);
    fs.write_str("/repo/alpha.txt", "base\n");
    fs.write_str("/repo/control.txt", "control\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "initial"]);
    fs
}

// Compact porcelain-v1 expectations recorded from native Git 2.56.1.
#[test]
fn staged_exact_rename_uses_porcelain_arrow_syntax() {
    let fs = repository();
    ok(&fs, &["mv", "alpha.txt", "renamed.txt"]);
    for option in ["--porcelain", "--porcelain=v1", "--short"] {
        assert_eq!(
            ok(&fs, &["status", option]),
            "R  alpha.txt -> renamed.txt\n"
        );
    }
}

#[test]
fn rename_compares_the_index_and_preserves_worktree_changes() {
    let fs = repository();
    ok(&fs, &["mv", "alpha.txt", "renamed.txt"]);
    fs.write_str("/repo/renamed.txt", "edited after staging\n");
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "RM alpha.txt -> renamed.txt\n"
    );
    fs.unlink("/repo/renamed.txt").unwrap();
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "RD alpha.txt -> renamed.txt\n"
    );
}

#[test]
fn unrelated_staged_bytes_remain_a_deletion_and_addition() {
    let fs = repository();
    ok(&fs, &["mv", "alpha.txt", "renamed.txt"]);
    fs.write_str("/repo/renamed.txt", "unrelated\n");
    ok(&fs, &["add", "renamed.txt"]);
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "D  alpha.txt\nA  renamed.txt\n"
    );
}

#[test]
fn untracked_copy_is_not_a_staged_rename() {
    let fs = repository();
    ok(&fs, &["rm", "alpha.txt"]);
    fs.write_str("/repo/renamed.txt", "base\n");
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "D  alpha.txt\n?? renamed.txt\n"
    );
}

#[test]
fn rename_keeps_ordinary_staged_unstaged_and_untracked_status() {
    let fs = repository();
    ok(&fs, &["mv", "alpha.txt", "renamed.txt"]);
    fs.write_str("/repo/control.txt", "staged\n");
    ok(&fs, &["add", "control.txt"]);
    fs.write_str("/repo/control.txt", "unstaged\n");
    fs.write_str("/repo/untracked.txt", "new\n");
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "MM control.txt\nR  alpha.txt -> renamed.txt\n?? untracked.txt\n"
    );
    assert_eq!(
        ok(&fs, &["status", "--porcelain", "-uno"]),
        "MM control.txt\nR  alpha.txt -> renamed.txt\n"
    );
}

#[test]
fn path_filter_limits_rename_candidates() {
    let fs = repository();
    ok(&fs, &["mv", "alpha.txt", "renamed.txt"]);
    for (path, expected) in [
        ("alpha.txt", "D  alpha.txt\n"),
        ("renamed.txt", "A  renamed.txt\n"),
        ("control.txt", ""),
    ] {
        assert_eq!(ok(&fs, &["status", "--porcelain", "--", path]), expected);
    }
}

#[test]
fn recreated_source_is_reported_as_untracked_after_the_rename() {
    let fs = repository();
    ok(&fs, &["mv", "alpha.txt", "renamed.txt"]);
    fs.write_str("/repo/alpha.txt", "base\n");
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "R  alpha.txt -> renamed.txt\n?? alpha.txt\n"
    );
    fs.write_str("/repo/aardvark.txt", "new\n");
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "R  alpha.txt -> renamed.txt\n?? aardvark.txt\n?? alpha.txt\n"
    );
    assert_eq!(
        ok(&fs, &["status", "--porcelain", "-uno"]),
        "R  alpha.txt -> renamed.txt\n"
    );
}

#[test]
fn a_deleted_blob_is_paired_only_once() {
    let fs = repository();
    ok(&fs, &["mv", "alpha.txt", "renamed.txt"]);
    fs.write_str("/repo/extra.txt", "base\n");
    ok(&fs, &["add", "extra.txt"]);
    assert_eq!(
        ok(&fs, &["status", "--porcelain"]),
        "R  alpha.txt -> extra.txt\nA  renamed.txt\n"
    );
}
