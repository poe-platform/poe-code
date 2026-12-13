use git_rust::{MemoryFs, execute_git_cli};

fn check_patch(before: &str, after: &str, hunks: &str) {
    for reverse in [false, true] {
        let fs = MemoryFs::new();
        execute_git_cli(&fs, "/repo", &["init"]);
        fs.write_str("/repo/ledger", if reverse { after } else { before });
        fs.write_str(
            "/repo/update.patch",
            &format!("diff --git a/ledger b/ledger\n--- a/ledger\n+++ b/ledger\n{hunks}"),
        );
        let mut args = vec!["apply"];
        if reverse {
            args.push("--reverse");
        }
        args.push("update.patch");
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        assert_eq!(
            fs.read_str("/repo/ledger").as_deref(),
            Some(if reverse { before } else { after }),
            "{args:?}"
        );
    }
}

#[test]
fn repeated_context_uses_declared_account() {
    check_patch(
        "A\nStart\npending\nEnd\nB\nStart\npending\nEnd\n",
        "A\nStart\npending\nEnd\nB\nStart\npaid\nEnd\n",
        "@@ -6,3 +6,3 @@\n Start\n-pending\n+paid\n End\n",
    );
}

#[test]
fn repeated_context_insertion_and_deletion() {
    check_patch(
        "A\nStart\nEnd\nB\nStart\nEnd\n",
        "A\nStart\nEnd\nB\nStart\npaid\nEnd\n",
        "@@ -5,2 +5,3 @@\n Start\n+paid\n End\n",
    );
}

#[test]
fn multiple_hunks_account_for_changed_line_counts() {
    check_patch(
        "A\nStart\npending\nEnd\nB\nStart\npending\nEnd\n",
        "A\nreceipt\nStart\npending\nEnd\nB\nStart\npaid\nEnd\n",
        "@@ -1 +1,2 @@\n A\n+receipt\n@@ -6,3 +7,3 @@\n Start\n-pending\n+paid\n End\n",
    );
}

#[test]
fn offset_hunks_search_nearest_and_carry_displacement() {
    check_patch(
        "extra\nA\nStart\npending\nEnd\nB\nStart\npending\nEnd\n",
        "extra\nA\nStart\npaid\nEnd\nB\nStart\npaid\nEnd\n",
        "@@ -1,4 +1,4 @@\n A\n Start\n-pending\n+paid\n End\n@@ -6,3 +6,3 @@\n Start\n-pending\n+paid\n End\n",
    );
}

#[test]
fn zero_context_insertions_use_header_position() {
    check_patch("A\nB\n", "A\npaid\nB\n", "@@ -1,0 +2 @@\n+paid\n");
    check_patch("A\nB\n", "paid\nA\nB\n", "@@ -0,0 +1 @@\n+paid\n");
}

#[test]
fn oversized_context_is_rejected_without_panicking() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    fs.write_str("/repo/ledger", "A\n");
    fs.write_str(
        "/repo/update.patch",
        "--- a/ledger\n+++ b/ledger\n@@ -1,2 +1 @@\n A\n-B\n",
    );
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["apply", "update.patch"]).exit_code,
        0
    );
    assert_eq!(fs.read_str("/repo/ledger").as_deref(), Some("A\n"));
}
