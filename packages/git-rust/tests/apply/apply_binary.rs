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
fn binary_patch_updates_selected_worktree_and_index() {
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
            assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
            assert_eq!(result.stderr, "");
            let updated = if reverse {
                b"Order\0Amount 40"
            } else {
                b"Order\0Amount 70"
            };
            let check = flags.contains(&"--check");
            let worktree_changes = !check && !flags.contains(&"--cached");
            assert_eq!(
                fs.read("/repo/invoice").as_deref(),
                Some(if worktree_changes {
                    updated.as_slice()
                } else {
                    invoice.as_slice()
                })
            );
            let expected_status = if text_first && worktree_changes {
                if reverse { "pending\n" } else { "paid\n" }
            } else {
                status
            };
            assert_eq!(
                fs.read_str("/repo/status").as_deref(),
                Some(expected_status)
            );
            if !check && (flags.contains(&"--index") || flags.contains(&"--cached")) {
                let staged = execute_git_cli(&fs, "/repo", &["show", ":invoice"]);
                assert_eq!(staged.exit_code, 0, "{staged:?}");
                assert_eq!(staged.stdout.as_bytes(), updated);
            } else {
                assert_eq!(fs.read("/repo/.git/index"), index);
            }
        }
    }
}

#[test]
fn corrupt_binary_mail_patch_does_not_apply_text_changes() {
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
    let patch = fs
        .read_str("/repo/mail.patch")
        .unwrap()
        .replace("WcmeY", "W:meY");
    fs.write_str("/repo/mail.patch", &patch);
    let result = execute_git_cli(&fs, "/repo", &["am", "mail.patch"]);
    assert_ne!(result.exit_code, 0);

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

// Recorded with Git 2.56.1: git diff --binary, 1024 bytes cycling through 0..255.
#[test]
fn delta_binary_patch_is_reversible_and_reports_binary_numstat() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    let before: Vec<u8> = (0..1024).map(|i| (i % 256) as u8).collect();
    let mut after = before.clone();
    after[512..525].copy_from_slice(b"changed bytes");
    fs.write("/repo/delta", &before);
    fs.write_str(
        "/repo/change.patch",
        include_str!("../fixtures/apply-binary-delta.patch"),
    );
    let stat = execute_git_cli(&fs, "/repo", &["apply", "--numstat", "change.patch"]);
    assert_eq!(stat.exit_code, 0, "{stat:?}");
    assert_eq!(stat.stdout, "-\t-\tdelta\n");
    assert_eq!(fs.read("/repo/delta"), Some(before.clone()));
    for (flags, expected) in [(vec![], &after), (vec!["-R"], &before)] {
        let mut args = vec!["apply"];
        args.extend(flags);
        args.push("change.patch");
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stdout, "");
        assert_eq!(result.stderr, "");
        assert_eq!(fs.read("/repo/delta").as_ref(), Some(expected));
    }
}

#[test]
fn binary_creation_and_deletion_update_worktree_and_index() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    let patch = BINARY_PATCH
        .replace(
            "index 5f9c6b526befa32b1806dbcfbbd7978f9946bbdd",
            "new file mode 100644\nindex 0000000000000000000000000000000000000000",
        )
        .replace(
            "literal 15\nWcmeY-N=YqZaLmmw%_~tbF#rH62n6*2",
            "literal 0\nHcmV?d00001",
        );
    fs.write_str("/repo/change.patch", &patch);
    let result = execute_git_cli(&fs, "/repo", &["apply", "--index", "change.patch"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        fs.read("/repo/invoice").as_deref(),
        Some(b"Order\0Amount 70".as_slice())
    );
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["show", ":invoice"])
            .stdout
            .as_bytes(),
        b"Order\0Amount 70"
    );
    let result = execute_git_cli(&fs, "/repo", &["apply", "--index", "-R", "change.patch"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!fs.exists("/repo/invoice"));
    assert_eq!(execute_git_cli(&fs, "/repo", &["ls-files"]).stdout, "");
}

#[test]
fn invalid_binary_data_and_object_ids_preserve_all_files_and_index() {
    for patch in [
        BINARY_PATCH.replace("literal 15", "literal 67108865"),
        BINARY_PATCH.replace("literal 15", "literal 14"),
        BINARY_PATCH.replace("literal 15", "literal 16"),
        BINARY_PATCH.replace("literal 15", "delta 15"),
        BINARY_PATCH.replace("WcmeY", "W:meY"),
        BINARY_PATCH.replace("WcmeY", "W~~~~"),
        BINARY_PATCH.replace("WcmeY", "VcmeY"),
        BINARY_PATCH.replace("WcmeY", "Wcme"),
        BINARY_PATCH.replace("4g~lB", "5g~lB"),
        BINARY_PATCH.replace(
            "51b9510565f563b17c5b769f0bf5cf4369de07a2",
            "1111111111111111111111111111111111111111",
        ),
        BINARY_PATCH.replace("5f9c6b526befa32b1806dbcfbbd7978f9946bbdd", "5f9c6b5"),
    ] {
        for flags in [vec![], vec!["--index"], vec!["--cached"], vec!["--check"]] {
            let fs = MemoryFs::new();
            execute_git_cli(&fs, "/repo", &["init"]);
            fs.write("/repo/invoice", b"Order\0Amount 40");
            fs.write_str("/repo/status", "pending\n");
            execute_git_cli(&fs, "/repo", &["add", "invoice", "status"]);
            let index = fs.read("/repo/.git/index");
            fs.write_str("/repo/change.patch", &format!("{TEXT_PATCH}{patch}"));
            let mut args = vec!["apply"];
            args.extend(flags);
            args.push("change.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_ne!(result.exit_code, 0, "{args:?} {patch}: {result:?}");
            assert!(!result.stderr.is_empty());
            assert_eq!(
                fs.read("/repo/invoice").as_deref(),
                Some(b"Order\0Amount 40".as_slice())
            );
            assert_eq!(fs.read_str("/repo/status").as_deref(), Some("pending\n"));
            assert_eq!(fs.read("/repo/.git/index"), index);
        }
    }
}

#[test]
fn binary_source_identity_is_checked_even_for_literal_patches() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    fs.write("/repo/invoice", b"unrelated\0bytes");
    fs.write_str("/repo/change.patch", BINARY_PATCH);
    for flags in [vec![], vec!["--check"]] {
        let mut args = vec!["apply"];
        args.extend(flags);
        args.push("change.patch");
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_ne!(result.exit_code, 0);
        assert!(
            result.stderr.contains("source does not match"),
            "{result:?}"
        );
        assert_eq!(
            fs.read("/repo/invoice").as_deref(),
            Some(b"unrelated\0bytes".as_slice())
        );
    }
}
