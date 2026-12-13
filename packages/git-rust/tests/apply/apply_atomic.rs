use git_rust::{MemoryFs, execute_git_cli};

const UPDATE: &str = "diff --git a/invoice b/invoice\n--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\ndiff --git a/shipment b/shipment\n--- a/shipment\n+++ b/shipment\n@@ -1 +1 @@\n-queued\n+sent\n";

fn fixture(shipment: &str, patch: &str) -> MemoryFs {
    let fs = MemoryFs::new();
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["init", "-b", "main"]).exit_code,
        0
    );
    fs.write_str("/repo/invoice", "pending\n");
    fs.write_str("/repo/shipment", shipment);
    fs.write_str("/repo/update.patch", patch);
    fs
}

#[test]
fn failed_later_file_preserves_all_original_contents() {
    for shipment in ["manual\n", ""] {
        let fs = fixture(shipment, UPDATE);
        let result = execute_git_cli(&fs, "/repo", &["apply", "update.patch"]);
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(result.stderr.contains("shipment does not match context"));
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
        assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some(shipment));
    }
}

#[test]
fn failed_later_file_does_not_create_or_delete_earlier_files() {
    for first_patch in [
        "diff --git a/receipt b/receipt\n--- /dev/null\n+++ b/receipt\n@@ -0,0 +1 @@\n+paid\n",
        "diff --git a/invoice b/invoice\n--- a/invoice\n+++ /dev/null\n@@ -1 +0,0 @@\n-pending\n",
    ] {
        let shipment_patch = UPDATE
            .split_at(UPDATE.find("diff --git a/shipment").unwrap())
            .1;
        let fs = fixture("manual\n", &format!("{first_patch}{shipment_patch}"));
        let result = execute_git_cli(&fs, "/repo", &["apply", "update.patch"]);
        assert_eq!(result.exit_code, 1, "{result:?}");
        assert!(!fs.exists("/repo/receipt"));
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
        assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("manual\n"));
    }
}

#[test]
fn failed_reverse_patch_preserves_all_original_contents() {
    let fs = fixture("manual\n", UPDATE);
    fs.write_str("/repo/invoice", "paid\n");
    let result = execute_git_cli(&fs, "/repo", &["apply", "-R", "update.patch"]);
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("paid\n"));
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("manual\n"));
}

#[test]
fn valid_patch_checks_without_writes_and_applies_both_files_in_either_direction() {
    let fs = fixture("queued\n", UPDATE);
    for flag in ["--check", "--stat"] {
        let result = execute_git_cli(&fs, "/repo", &["apply", flag, "update.patch"]);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
        assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("queued\n"));
    }
    let result = execute_git_cli(&fs, "/repo", &["apply", "update.patch"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("paid\n"));
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("sent\n"));
    let result = execute_git_cli(&fs, "/repo", &["apply", "-R", "update.patch"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("queued\n"));
}

#[test]
fn failed_mail_patch_preserves_worktree_and_index() {
    let fs = fixture(
        "manual\n",
        &format!("From: User <user@example.com>\nSubject: [PATCH] Update\n\n---\n{UPDATE}"),
    );
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["add", "invoice", "shipment"]).exit_code,
        0
    );
    let index = fs.read("/repo/.git/index");
    let result = execute_git_cli(&fs, "/repo", &["am", "update.patch"]);
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("manual\n"));
    assert_eq!(fs.read("/repo/.git/index"), index);
}

#[test]
fn valid_patch_publishes_creations_and_deletions_together() {
    let fs = fixture(
        "queued\n",
        "diff --git a/invoice b/invoice\n--- a/invoice\n+++ /dev/null\n@@ -1 +0,0 @@\n-pending\ndiff --git a/receipt b/receipt\n--- /dev/null\n+++ b/receipt\n@@ -0,0 +1 @@\n+paid\n",
    );
    let result = execute_git_cli(&fs, "/repo", &["apply", "update.patch"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!fs.exists("/repo/invoice"));
    assert_eq!(fs.read_str("/repo/receipt").as_deref(), Some("paid\n"));
}

#[test]
fn failed_later_hunk_preserves_every_file() {
    let fs = fixture(
        "queued\nmanual\n",
        &format!("{UPDATE}@@ -2 +2 @@\n-ready\n+shipped\n"),
    );
    let result = execute_git_cli(&fs, "/repo", &["apply", "update.patch"]);
    assert_eq!(result.exit_code, 1, "{result:?}");
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
    assert_eq!(
        fs.read_str("/repo/shipment").as_deref(),
        Some("queued\nmanual\n")
    );
}
