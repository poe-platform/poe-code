use git_rust::{MemoryFs, execute_git_cli};

const RENAME: &str =
    "diff --git a/report b/receipt\nsimilarity index 100%\nrename from report\nrename to receipt\n";
const MODE: &str = "diff --git a/report b/report\nold mode 100644\nnew mode 100755\n";
const EMPTY: &str = "diff --git a/empty b/empty\nnew file mode 100644\nindex 0000000..e69de29\n";

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}
fn repo(patch: &str) -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/report", "book\n");
    ok(&fs, &["add", "report"]);
    fs.write_str("/repo/delta.patch", patch);
    fs
}

#[test]
fn pure_rename_and_reverse_preserve_bytes_and_mode() {
    let fs = repo(RENAME);
    let bytes = b"book\r\n\xff\0";
    fs.write_with_mode("/repo/report", bytes, 0o100755);
    ok(&fs, &["apply", "--check", "delta.patch"]);
    assert!(!fs.exists("/repo/receipt"));
    ok(&fs, &["apply", "delta.patch"]);
    assert!(!fs.exists("/repo/report"));
    assert_eq!(fs.read("/repo/receipt").unwrap(), bytes);
    assert_eq!(fs.lstat("/repo/receipt").unwrap().mode, 0o100755);
    ok(&fs, &["apply", "-R", "delta.patch"]);
    assert!(!fs.exists("/repo/receipt"));
    assert_eq!(fs.read("/repo/report").unwrap(), bytes);
}

#[test]
fn header_only_mode_and_empty_file_operations_are_reversible() {
    let fs = repo(MODE);
    ok(&fs, &["apply", "delta.patch"]);
    assert_eq!(fs.lstat("/repo/report").unwrap().mode, 0o100755);
    ok(&fs, &["apply", "-R", "delta.patch"]);
    assert_eq!(fs.lstat("/repo/report").unwrap().mode, 0o100644);
    fs.write_str("/repo/delta.patch", EMPTY);
    ok(&fs, &["apply", "delta.patch"]);
    assert_eq!(fs.read("/repo/empty"), Some(vec![]));
    ok(&fs, &["apply", "-R", "delta.patch"]);
    assert!(!fs.exists("/repo/empty"));
    fs.write_str(
        "/repo/delta.patch",
        "diff --git a/empty b/empty\ndeleted file mode 100644\nindex e69de29..0000000\n",
    );
    fs.write_str("/repo/empty", "");
    ok(&fs, &["apply", "delta.patch"]);
    assert!(!fs.exists("/repo/empty"));
}

#[test]
fn operations_update_index_and_cached_leaves_worktree_untouched() {
    for flag in ["--index", "--cached"] {
        let fs = repo(&format!("{RENAME}{EMPTY}"));
        ok(&fs, &["apply", flag, "delta.patch"]);
        assert_eq!(ok(&fs, &["show", ":receipt"]), "book\n");
        assert_eq!(ok(&fs, &["show", ":empty"]), "");
        assert_ne!(
            execute_git_cli(&fs, "/repo", &["show", ":report"]).exit_code,
            0
        );
        assert_eq!(fs.exists("/repo/report"), flag == "--cached");
        assert_eq!(fs.exists("/repo/receipt"), flag == "--index");
        ok(&fs, &["apply", flag, "-R", "delta.patch"]);
        assert_eq!(ok(&fs, &["show", ":report"]), "book\n");
        fs.write_str("/repo/delta.patch", MODE);
        ok(&fs, &["apply", flag, "delta.patch"]);
        assert!(ok(&fs, &["ls-files", "--stage"]).starts_with("100755"));
    }
}

#[test]
fn rename_rejects_missing_source_and_existing_destination_atomically() {
    for flag in ["", "--check", "--index", "--cached"] {
        for missing in [false, true] {
            let fs = repo(RENAME);
            if missing {
                fs.rm("/repo/report").unwrap();
                ok(&fs, &["rm", "--cached", "report"]);
            } else {
                fs.write_str("/repo/receipt", "keep\n");
                ok(&fs, &["add", "receipt"]);
            }
            let index = fs.read("/repo/.git/index");
            let mut args = vec!["apply"];
            if !flag.is_empty() {
                args.push(flag);
            }
            args.push("delta.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_ne!(result.exit_code, 0, "{flag}: {result:?}");
            assert_eq!(fs.read("/repo/.git/index"), index);
            if !missing {
                assert_eq!(fs.read_str("/repo/receipt").as_deref(), Some("keep\n"));
                assert_eq!(fs.read_str("/repo/report").as_deref(), Some("book\n"));
            }
        }
    }
}

#[test]
fn renamed_file_can_include_text_hunks() {
    let fs = repo(&format!(
        "{RENAME}--- a/report\n+++ b/receipt\n@@ -1 +1 @@\n-book\n+paid\n"
    ));
    ok(&fs, &["apply", "delta.patch"]);
    assert_eq!(fs.read_str("/repo/receipt").as_deref(), Some("paid\n"));
    assert!(!fs.exists("/repo/report"));
    ok(&fs, &["apply", "-R", "delta.patch"]);
    assert_eq!(fs.read_str("/repo/report").as_deref(), Some("book\n"));
    assert!(!fs.exists("/repo/receipt"));
}

#[test]
fn later_failure_does_not_publish_header_operations() {
    for flag in ["--index", "--cached", "--apply"] {
        let fs = repo(&format!(
            "{MODE}{EMPTY}{RENAME}diff --git a/missing b/missing\nold mode 100644\nnew mode 100755\n"
        ));
        let index = fs.read("/repo/.git/index");
        assert_ne!(
            execute_git_cli(&fs, "/repo", &["apply", flag, "delta.patch"]).exit_code,
            0
        );
        assert_eq!(fs.read("/repo/.git/index"), index);
        assert_eq!(fs.lstat("/repo/report").unwrap().mode, 0o100644);
        assert!(!fs.exists("/repo/receipt"));
        assert!(!fs.exists("/repo/empty"));
    }
}

#[test]
fn empty_deletion_cannot_destroy_nonempty_file() {
    let fs =
        repo("diff --git a/report b/report\ndeleted file mode 100644\nindex e69de29..0000000\n");
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["apply", "delta.patch"]).exit_code,
        0
    );
    assert_eq!(fs.read_str("/repo/report").as_deref(), Some("book\n"));
}

#[test]
fn rename_preserves_symbolic_link() {
    let fs = repo(RENAME);
    fs.rm("/repo/report").unwrap();
    fs.writelink("/repo/report", b"target").unwrap();
    ok(&fs, &["apply", "delta.patch"]);
    assert!(fs.lstat("/repo/receipt").unwrap().is_symbolic_link());
    assert_eq!(fs.readlink("/repo/receipt").unwrap(), b"target");
    assert!(!fs.exists("/repo/report"));
}

#[test]
fn copy_header_preserves_the_source() {
    let fs = repo(
        "diff --git a/report b/receipt\nsimilarity index 100%\ncopy from report\ncopy to receipt\n",
    );
    let result = execute_git_cli(&fs, "/repo", &["apply", "delta.patch"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stdout, "");
    assert_eq!(result.stderr, "");
    assert_eq!(fs.read_str("/repo/report").as_deref(), Some("book\n"));
    assert_eq!(fs.read_str("/repo/receipt").as_deref(), Some("book\n"));
}

#[test]
fn copies_with_hunks_preserve_source_and_obey_index_modes() {
    let patch = "diff --git a/report b/receipt\nsimilarity index 50%\ncopy from report\ncopy to receipt\n--- a/report\n+++ b/receipt\n@@ -1 +1 @@\n-book\n+paid\n";
    for flag in ["--apply", "--check", "--index", "--cached"] {
        let fs = repo(patch);
        let index = fs.read("/repo/.git/index");
        ok(&fs, &["apply", flag, "delta.patch"]);
        assert_eq!(fs.read_str("/repo/report").as_deref(), Some("book\n"));
        assert_eq!(
            fs.read_str("/repo/receipt").as_deref(),
            if flag == "--check" || flag == "--cached" {
                None
            } else {
                Some("paid\n")
            }
        );
        assert_eq!(ok(&fs, &["show", ":report"]), "book\n");
        if flag == "--index" || flag == "--cached" {
            assert_eq!(ok(&fs, &["show", ":receipt"]), "paid\n");
        } else {
            assert_eq!(fs.read("/repo/.git/index"), index);
        }
    }
}

#[test]
fn copy_collision_and_later_failure_do_not_change_the_source() {
    let copy = RENAME.replace("rename", "copy");
    for collision in [false, true] {
        let fs = repo(&if collision {
            copy.clone()
        } else {
            format!("{copy}diff --git a/missing b/missing\nold mode 100644\nnew mode 100755\n")
        });
        if collision {
            fs.write_str("/repo/receipt", "keep\n");
            ok(&fs, &["add", "receipt"]);
        }
        let index = fs.read("/repo/.git/index");
        for flag in ["--apply", "--check", "--index", "--cached"] {
            let result = execute_git_cli(&fs, "/repo", &["apply", flag, "delta.patch"]);
            assert_ne!(result.exit_code, 0, "{result:?}");
            assert_eq!(fs.read("/repo/.git/index"), index);
            assert_eq!(fs.read_str("/repo/report").as_deref(), Some("book\n"));
            assert_eq!(
                fs.read_str("/repo/receipt").as_deref(),
                if collision { Some("keep\n") } else { None }
            );
        }
    }
}

#[test]
fn reverse_copy_preserves_its_source_and_rejects_existing_destination() {
    // Git 2.56.1 reverses a copy by copying back, so the original must be absent.
    let fs = repo(&RENAME.replace("rename", "copy"));
    ok(&fs, &["apply", "--index", "delta.patch"]);
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["apply", "--index", "-R", "delta.patch"]).exit_code,
        0
    );
    ok(&fs, &["rm", "report"]);
    ok(&fs, &["apply", "--index", "-R", "delta.patch"]);
    for path in ["report", "receipt"] {
        assert_eq!(
            fs.read_str(&format!("/repo/{path}")).as_deref(),
            Some("book\n")
        );
        assert_eq!(ok(&fs, &["show", &format!(":{path}")]), "book\n");
    }
}

#[test]
fn copy_uses_original_source_when_the_same_patch_modifies_it() {
    let copy = RENAME.replace("rename", "copy");
    let patch = format!("diff --git a/report b/report\n--- a/report\n+++ b/report\n@@ -1 +1 @@\n-book\n+revised\n{copy}");
    for flag in ["--apply", "--index"] {
        let fs = repo(&patch);
        ok(&fs, &["apply", flag, "delta.patch"]);
        assert_eq!(fs.read_str("/repo/report").as_deref(), Some("revised\n"));
        assert_eq!(fs.read_str("/repo/receipt").as_deref(), Some("book\n"));
    }
}
