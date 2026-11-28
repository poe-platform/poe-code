use git_rust::{MemoryFs, execute_git_cli};

fn setup() -> MemoryFs {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str("/repo/invoice", "pending\n");
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["add", "invoice"]).exit_code,
        0
    );
    fs.write_str(
        "/repo/update.patch",
        "--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\n",
    );
    fs
}

#[test]
fn apply_targets_worktree_index_or_both() {
    for option in ["--cached", "--index", "--verbose"] {
        let fs = setup();
        let result = execute_git_cli(&fs, "/repo", &["apply", option, "update.patch"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            fs.read_str("/repo/invoice").unwrap(),
            if option == "--cached" {
                "pending\n"
            } else {
                "paid\n"
            }
        );
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["show", ":invoice"]).stdout,
            if option == "--verbose" {
                "pending\n"
            } else {
                "paid\n"
            }
        );
    }
}

#[test]
fn cached_uses_index_even_with_dirty_or_missing_worktree() {
    for missing in [false, true] {
        let fs = setup();
        if missing {
            fs.rm("/repo/invoice").unwrap();
        } else {
            fs.write_str("/repo/invoice", "local\n");
        }
        let before = fs.read("/repo/invoice");
        let result = execute_git_cli(&fs, "/repo", &["apply", "--cached", "update.patch"]);
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read("/repo/invoice"), before);
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["show", ":invoice"]).stdout,
            "paid\n"
        );
    }
}

#[test]
fn index_rejects_worktree_mismatch_and_check_never_writes() {
    for option in ["--cached", "--index"] {
        for dirty in [false, true] {
            let fs = setup();
            if dirty {
                fs.write_str("/repo/invoice", "local\n");
            }
            let before = fs.read("/repo/invoice");
            let index = fs.read("/repo/.git/index");
            let result =
                execute_git_cli(&fs, "/repo", &["apply", option, "--check", "update.patch"]);
            assert_eq!(
                result.exit_code == 0,
                option == "--cached" || !dirty,
                "{}",
                result.stderr
            );
            assert_eq!(fs.read("/repo/invoice"), before);
            assert_eq!(fs.read("/repo/.git/index"), index);
            if dirty && option == "--index" {
                assert_ne!(
                    execute_git_cli(&fs, "/repo", &["apply", option, "update.patch"]).exit_code,
                    0
                );
                assert_eq!(fs.read("/repo/invoice"), before);
                assert_eq!(fs.read("/repo/.git/index"), index);
            }
        }
    }
}

#[test]
fn index_add_delete_reverse_and_modes() {
    for option in ["--cached", "--index"] {
        let fs = setup();
        fs.write_with_mode("/repo/invoice", b"pending\n", 0o100755);
        execute_git_cli(&fs, "/repo", &["add", "invoice"]);
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["apply", option, "update.patch"]).exit_code,
            0
        );
        assert!(
            execute_git_cli(&fs, "/repo", &["ls-files", "--stage"])
                .stdout
                .starts_with("100755")
        );
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["apply", option, "-R", "update.patch"]).exit_code,
            0
        );
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["show", ":invoice"]).stdout,
            "pending\n"
        );
        fs.write_str(
            "/repo/new.patch",
            "--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+new\n",
        );
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["apply", option, "new.patch"]).exit_code,
            0
        );
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["show", ":new"]).stdout,
            "new\n"
        );
        assert_eq!(fs.read("/repo/new").is_some(), option == "--index");
        assert_eq!(
            execute_git_cli(&fs, "/repo", &["apply", option, "-R", "new.patch"]).exit_code,
            0
        );
        assert_ne!(
            execute_git_cli(&fs, "/repo", &["show", ":new"]).exit_code,
            0
        );
        assert!(fs.read("/repo/new").is_none());
    }
}

#[test]
fn index_checks_all_files_before_writing() {
    let fs = setup();
    fs.write_str("/repo/second", "pending\n");
    execute_git_cli(&fs, "/repo", &["add", "second"]);
    fs.write_str("/repo/second", "local\n");
    let patch = fs.read_str("/repo/update.patch").unwrap();
    fs.write_str(
        "/repo/update.patch",
        &format!(
            "diff --git a/invoice b/invoice\n{patch}diff --git a/second b/second\n{}",
            patch.replace("invoice", "second")
        ),
    );
    let index = fs.read("/repo/.git/index");
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["apply", "--index", "update.patch"]).exit_code,
        0
    );
    assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
    assert_eq!(fs.read("/repo/.git/index"), index);
}

#[test]
fn index_rejects_missing_files_mode_changes_and_untracked_collisions() {
    for change in ["missing", "mode", "untracked"] {
        let fs = setup();
        match change {
            "missing" => {
                fs.rm("/repo/invoice").unwrap();
            }
            "mode" => {
                assert_eq!(
                    execute_git_cli(&fs, "/repo", &["config", "core.filemode", "true"]).exit_code,
                    0
                );
                fs.write_with_mode("/repo/invoice", b"pending\n", 0o100755);
            }
            _ => {
                fs.write_str("/repo/new", "local\n");
                fs.write_str(
                    "/repo/update.patch",
                    "--- /dev/null\n+++ b/new\n@@ -0,0 +1 @@\n+new\n",
                );
            }
        }
        let before = fs.read("/repo/invoice");
        let index = fs.read("/repo/.git/index");
        assert_ne!(
            execute_git_cli(&fs, "/repo", &["apply", "--index", "update.patch"]).exit_code,
            0,
            "{change}"
        );
        assert_eq!(fs.read("/repo/invoice"), before);
        assert_eq!(fs.read("/repo/.git/index"), index);
        if change == "untracked" {
            assert_eq!(fs.read_str("/repo/new").unwrap(), "local\n");
        }
    }
}
