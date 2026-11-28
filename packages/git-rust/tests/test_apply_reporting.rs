use git_rust::{MemoryFs, execute_git_cli};

const PATCH: &str = "diff --git a/invoice b/invoice\n--- a/invoice\n+++ b/invoice\n@@ -1 +1,2 @@\n-pending\n+paid\n+receipt\n";

fn reporting_preserves_worktree_unless_apply_is_requested(flag: &str) {
    for apply in [false, true] {
        let fs = MemoryFs::new();
        assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
        fs.write_str("/repo/invoice", "pending\n");
        fs.write_str("/repo/update.patch", PATCH);
        let mut args = vec!["apply", flag];
        if apply {
            args.push("--apply");
        }
        args.push("update.patch");
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        assert_eq!(
            fs.read_str("/repo/invoice").as_deref(),
            Some(if apply {
                "paid\nreceipt\n"
            } else {
                "pending\n"
            }),
            "{args:?}"
        );
        match flag {
            "--numstat" => assert_eq!(result.stdout, "2\t1\tinvoice\n"),
            "--summary" => assert_eq!(result.stdout, ""),
            _ => assert!(result.stdout.contains("invoice | 3")),
        }
    }
}

#[test]
fn stat_reporting() {
    reporting_preserves_worktree_unless_apply_is_requested("--stat");
}

#[test]
fn numstat_reporting() {
    reporting_preserves_worktree_unless_apply_is_requested("--numstat");
}

#[test]
fn summary_reporting() {
    reporting_preserves_worktree_unless_apply_is_requested("--summary");
}

#[test]
fn reporting_does_not_require_matching_worktree_but_check_does() {
    for flag in ["--stat", "--numstat", "--summary"] {
        let fs = MemoryFs::new();
        assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
        fs.write_str("/repo/invoice", "different\n");
        fs.write_str("/repo/update.patch", PATCH);
        let result = execute_git_cli(&fs, "/repo", &["apply", flag, "update.patch"]);
        assert_eq!(result.exit_code, 0, "{flag}: {}", result.stderr);
        let result = execute_git_cli(&fs, "/repo", &["apply", flag, "--check", "update.patch"]);
        assert_ne!(result.exit_code, 0, "{flag}");
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("different\n"));
    }
}

#[test]
fn reporting_neither_creates_nor_deletes_files() {
    let patch = "diff --git a/invoice b/invoice\ndeleted file mode 100644\n--- a/invoice\n+++ /dev/null\n@@ -1 +0,0 @@\n-pending\ndiff --git a/receipt b/receipt\nnew file mode 100644\n--- /dev/null\n+++ b/receipt\n@@ -0,0 +1 @@\n+paid\n";
    for flag in ["--stat", "--numstat", "--summary"] {
        let fs = MemoryFs::new();
        execute_git_cli(&fs, "/repo", &["init"]);
        fs.write_str("/repo/invoice", "pending\n");
        fs.write_str("/repo/update.patch", patch);
        let result = execute_git_cli(&fs, "/repo", &["apply", flag, "update.patch"]);
        assert_eq!(result.exit_code, 0, "{flag}: {}", result.stderr);
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
        assert!(!fs.exists("/repo/receipt"), "{flag}");
    }
}

#[test]
fn reverse_numstat_from_stdin_preserves_worktree() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    fs.write_str("/repo/invoice", "paid\nreceipt\n");
    let result = git_rust::execute_git_cli_with_input(
        &fs,
        "/repo",
        &["apply", "--numstat", "--reverse", "-"],
        &git_rust::MockHttpServer::new(),
        PATCH.as_bytes(),
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "1\t2\tinvoice\n");
    assert_eq!(
        fs.read_str("/repo/invoice").as_deref(),
        Some("paid\nreceipt\n")
    );
}
