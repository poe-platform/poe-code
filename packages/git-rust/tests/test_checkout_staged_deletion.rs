use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn setup(changed: bool) -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Tester"]);
    ok(&fs, &["config", "user.email", "tester@example.invalid"]);
    fs.write_str("/repo/report", "base\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "baseline"]);
    ok(&fs, &["checkout", "-b", "next"]);
    fs.write_str("/repo/rates", "target\n");
    if changed {
        fs.write_str("/repo/report", "changed\n");
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "target"]);
    ok(&fs, &["checkout", "main"]);
    ok(&fs, &["rm", "--cached", "report"]);
    fs
}

#[test]
fn branch_checkout_preserves_staged_deletion_and_working_bytes() {
    for args in [
        vec!["checkout", "next"],
        vec!["switch", "next"],
        vec!["checkout", "-b", "work", "next"],
        vec!["switch", "-c", "work", "next"],
    ] {
        for working in [Some("base\n"), Some("local\n"), None] {
            let fs = setup(false);
            if let Some(content) = working {
                fs.write_str("/repo/report", content);
            } else {
                fs.unlink("/repo/report").unwrap();
            }
            ok(&fs, &args);
            assert_eq!(ok(&fs, &["ls-files"]), "rates\n");
            assert_eq!(fs.read_str("/repo/report").as_deref(), working);
            assert_eq!(fs.read_str("/repo/rates").as_deref(), Some("target\n"));
            assert_eq!(
                ok(&fs, &["rev-parse", "HEAD"]),
                ok(&fs, &["rev-parse", "next"])
            );
            ok(&fs, &["commit", "-m", "remove report"]);
            assert_ne!(
                execute_git_cli(&fs, "/repo", &["show", "HEAD:report"]).exit_code,
                0
            );
        }
    }
}

#[test]
fn branch_checkout_rejects_target_changes_to_staged_deletion() {
    for args in [
        vec!["checkout", "next"],
        vec!["switch", "next"],
        vec!["checkout", "-b", "work", "next"],
        vec!["switch", "-c", "work", "next"],
    ] {
        for working in [Some("base\n"), None] {
            let fs = setup(true);
            if working.is_none() {
                fs.unlink("/repo/report").unwrap();
            }
            let index = fs.read("/repo/.git/index");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_ne!(result.exit_code, 0, "{args:?}");
            assert!(result.stderr.contains("report"));
            assert_eq!(ok(&fs, &["branch", "--show-current"]), "main\n");
            assert_eq!(fs.read("/repo/.git/index"), index);
            assert_eq!(fs.read_str("/repo/report").as_deref(), working);
            assert!(!fs.exists("/repo/rates"));
            assert!(!fs.exists("/repo/.git/refs/heads/work"));
        }
    }
}

#[test]
fn forced_checkout_restores_staged_deletion() {
    let fs = setup(true);
    ok(&fs, &["checkout", "--force", "next"]);
    assert_eq!(ok(&fs, &["ls-files"]), "rates\nreport\n");
    assert_eq!(fs.read_str("/repo/report").as_deref(), Some("changed\n"));
}

#[test]
fn branch_checkout_rejects_target_mode_change_to_staged_deletion() {
    let fs = setup(false);
    ok(&fs, &["reset", "--hard", "HEAD"]);
    ok(&fs, &["checkout", "next"]);
    fs.write_with_mode("/repo/report", b"base\n", 0o100755);
    ok(&fs, &["add", "report"]);
    ok(&fs, &["commit", "-m", "executable report"]);
    ok(&fs, &["checkout", "main"]);
    ok(&fs, &["rm", "--cached", "report"]);
    let result = execute_git_cli(&fs, "/repo", &["switch", "next"]);
    assert_ne!(result.exit_code, 0);
    assert_eq!(ok(&fs, &["branch", "--show-current"]), "main\n");
    assert_eq!(ok(&fs, &["ls-files"]), "");
}

#[test]
fn matching_target_deletion_keeps_untracked_working_bytes() {
    let fs = setup(false);
    ok(&fs, &["reset", "--hard", "HEAD"]);
    ok(&fs, &["checkout", "next"]);
    ok(&fs, &["rm", "report"]);
    ok(&fs, &["commit", "-m", "remove report"]);
    ok(&fs, &["checkout", "main"]);
    ok(&fs, &["rm", "--cached", "report"]);
    fs.write_str("/repo/report", "local\n");
    ok(&fs, &["switch", "next"]);
    assert_eq!(ok(&fs, &["ls-files"]), "rates\n");
    assert_eq!(fs.read_str("/repo/report").as_deref(), Some("local\n"));
}
