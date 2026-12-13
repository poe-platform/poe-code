use git_rust::{MemoryFs, execute_git_cli};

const BINARY_PATCH: &str = "diff --git a/invoice b/invoice
index 5f9c6b526befa32b1806dbcfbbd7978f9946bbdd..51b9510565f563b17c5b769f0bf5cf4369de07a2 100644
GIT binary patch
literal 15
WcmeY-N=YqZaLmmw%_~tbHvj-C4g~lB

literal 15
WcmeY-N=YqZaLmmw%_~tbF#rH62n6*2

";
const TEXT_PATCH: &str = "diff --git a/status b/status
--- a/status
+++ b/status
@@ -1 +1 @@
-pending
+paid
";

#[test]
fn binary_patch_refusal_preserves_worktree_and_index() {
    for flags in [
        vec![],
        vec!["--check"],
        vec!["-R"],
        vec!["--index"],
        vec!["--cached"],
        vec!["--index", "--check"],
        vec!["--cached", "--check"],
        vec!["--stat", "--apply"],
    ] {
        for text_first in [false, true] {
            let fs = MemoryFs::new();
            assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
            let reverse = flags.contains(&"-R");
            let invoice = if reverse {
                b"Order\0Amount 70"
            } else {
                b"Order\0Amount 40"
            };
            let status = if reverse { "paid\n" } else { "pending\n" };
            fs.write("/repo/invoice", invoice);
            fs.write_str("/repo/status", status);
            assert_eq!(
                execute_git_cli(&fs, "/repo", &["add", "invoice", "status"]).exit_code,
                0
            );
            let index = fs.read("/repo/.git/index");
            let patch = if text_first {
                format!("{TEXT_PATCH}{BINARY_PATCH}")
            } else {
                BINARY_PATCH.to_string()
            };
            fs.write_str("/repo/delta.patch", &patch);
            let mut args = vec!["apply"];
            args.extend(flags.iter().copied());
            args.push("delta.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_ne!(result.exit_code, 0, "{args:?}: {result:?}");
            assert!(
                result.stderr.contains("binary patches are not supported"),
                "{result:?}"
            );
            assert_eq!(
                fs.read("/repo/invoice").as_deref(),
                Some(invoice.as_slice())
            );
            assert_eq!(fs.read_str("/repo/status").as_deref(), Some(status));
            assert_eq!(fs.read("/repo/.git/index"), index);
        }
    }
}

#[test]
fn binary_mail_patch_refusal_does_not_apply_text_changes() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write("/repo/invoice", b"Order\0Amount 40");
    fs.write_str("/repo/status", "pending\n");
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["add", "invoice", "status"]).exit_code,
        0
    );
    let index = fs.read("/repo/.git/index");
    let head = fs.read("/repo/.git/HEAD");
    fs.write_str("/repo/mail.patch", &format!("From: Test <test@example.com>\nSubject: [PATCH] Correct invoice\n\n---\n{TEXT_PATCH}{BINARY_PATCH}"));
    let result = execute_git_cli(&fs, "/repo", &["am", "mail.patch"]);
    assert_ne!(result.exit_code, 0);
    assert!(
        result.stderr.contains("binary patches are not supported"),
        "{result:?}"
    );
    assert_eq!(
        fs.read("/repo/invoice").as_deref(),
        Some(b"Order\0Amount 40".as_slice())
    );
    assert_eq!(fs.read_str("/repo/status").as_deref(), Some("pending\n"));
    assert_eq!(fs.read("/repo/.git/index"), index);
    assert_eq!(fs.read("/repo/.git/HEAD"), head);
}

#[test]
fn binary_patch_marker_in_text_hunks_is_ordinary_content() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str("/repo/status", "pending\n");
    fs.write_str(
        "/repo/text.patch",
        &TEXT_PATCH.replace("+paid", "+GIT binary patch"),
    );
    let result = execute_git_cli(&fs, "/repo", &["apply", "text.patch"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        fs.read_str("/repo/status").as_deref(),
        Some("GIT binary patch\n")
    );
}
