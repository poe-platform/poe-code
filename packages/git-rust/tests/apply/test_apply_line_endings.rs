use git_rust::{MemoryFs, execute_git_cli};

fn check_patch(before: &str, after: &str, hunks: &str) {
    for target in ["--verbose", "--index", "--cached"] {
        for reverse in [false, true] {
            let fs = MemoryFs::new();
            assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
            let (original, expected) = if reverse {
                (after, before)
            } else {
                (before, after)
            };
            fs.write_str("/repo/ledger", original);
            assert_eq!(
                execute_git_cli(&fs, "/repo", &["add", "ledger"]).exit_code,
                0
            );
            fs.write_str(
                "/repo/delta.patch",
                &format!("diff --git a/ledger b/ledger\n--- a/ledger\n+++ b/ledger\n{hunks}"),
            );
            let mut args = vec!["apply", target];
            if reverse {
                args.push("-R");
            }
            args.extend(["--check", "delta.patch"]);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
            assert_eq!(fs.read_str("/repo/ledger").as_deref(), Some(original));
            assert_eq!(
                execute_git_cli(&fs, "/repo", &["show", ":ledger"]).stdout,
                original
            );
            args.remove(args.len() - 2);
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
            assert_eq!(
                fs.read_str("/repo/ledger").as_deref(),
                Some(if target == "--cached" {
                    original
                } else {
                    expected
                }),
                "{args:?}"
            );
            assert_eq!(
                execute_git_cli(&fs, "/repo", &["show", ":ledger"]).stdout,
                if target == "--verbose" {
                    original
                } else {
                    expected
                },
                "{args:?}"
            );
        }
    }
}

#[test]
fn preserves_crlf_and_lf_records() {
    check_patch(
        "a\r\nb\r\n",
        "a\r\nc\r\n",
        "@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\r\n",
    );
    check_patch("a\nb\n", "a\nc\n", "@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
}

#[test]
fn preserves_mixed_endings_and_honors_explicit_conversion() {
    check_patch(
        "a\r\nb\nc\r\n",
        "a\r\nd\nc\r\n",
        "@@ -1,3 +1,3 @@\n a\r\n-b\n+d\n c\r\n",
    );
    check_patch(
        "a\r\nb\r\n",
        "a\r\nc\n",
        "@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\n",
    );
}

#[test]
fn preserves_missing_final_newline_in_context_and_outside_hunks() {
    check_patch(
        "a\nb",
        "c\nb",
        "@@ -1,2 +1,2 @@\n-a\n+c\n b\n\\ No newline at end of file\n",
    );
    check_patch("a\nb\nc", "d\nb\nc", "@@ -1,2 +1,2 @@\n-a\n+d\n b\n");
}

#[test]
fn honors_missing_newline_markers_on_replaced_lines() {
    check_patch(
        "a",
        "b",
        "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n\\ No newline at end of file\n",
    );
    check_patch(
        "a",
        "b\n",
        "@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n",
    );
    check_patch(
        "a\r",
        "b\r",
        "@@ -1 +1 @@\n-a\r\n\\ No newline at end of file\n+b\r\n\\ No newline at end of file\n",
    );
}

#[test]
fn creates_and_deletes_files_without_final_newline() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str(
        "/repo/delta.patch",
        "--- /dev/null\n+++ b/ledger\n@@ -0,0 +1 @@\n+a\n\\ No newline at end of file\n",
    );
    let result = execute_git_cli(&fs, "/repo", &["apply", "delta.patch"]);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_str("/repo/ledger").as_deref(), Some("a"));
    let result = execute_git_cli(&fs, "/repo", &["apply", "-R", "delta.patch"]);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(fs.read("/repo/ledger").is_none());
}

#[test]
fn rejects_mismatched_line_terminators_without_modifying_file() {
    for original in ["a\r\nb\r\n", "a\nb"] {
        let fs = MemoryFs::new();
        assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
        fs.write_str("/repo/ledger", original);
        fs.write_str("/repo/delta.patch", "diff --git a/ledger b/ledger\nindex c30dea8..06c9c76 100644\n--- a/ledger\n+++ b/ledger\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
        let result = execute_git_cli(&fs, "/repo", &["apply", "delta.patch"]);
        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read_str("/repo/ledger").as_deref(), Some(original));
    }
}

#[test]
fn mail_patch_preserves_line_endings_in_worktree_and_commit() {
    let fs = MemoryFs::new();
    for args in [
        vec!["init"],
        vec!["config", "user.name", "User"],
        vec!["config", "user.email", "user@example.com"],
    ] {
        assert_eq!(execute_git_cli(&fs, "/repo", &args).exit_code, 0);
    }
    fs.write_str("/repo/ledger", "a\r\nb");
    fs.write_str("/repo/delta.patch", "From: User <user@example.com>\nSubject: [PATCH] Update\n\n---\ndiff --git a/ledger b/ledger\n--- a/ledger\n+++ b/ledger\n@@ -1,2 +1,2 @@\n a\r\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n");
    let result = execute_git_cli(&fs, "/repo", &["am", "delta.patch"]);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_str("/repo/ledger").as_deref(), Some("a\r\nc"));
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["show", "HEAD:ledger"]).stdout,
        "a\r\nc"
    );
}
