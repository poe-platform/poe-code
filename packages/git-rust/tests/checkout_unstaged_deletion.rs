use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    git(&fs, &["config", "user.name", "Tester"]);
    git(&fs, &["config", "user.email", "tester@example.invalid"]);
    fs.write_str("/repo/report", "baseline\n");
    git(&fs, &["add", "report"]);
    git(&fs, &["commit", "-m", "baseline"]);
    git(&fs, &["checkout", "-b", "next"]);
    fs.write_str("/repo/rates", "rates\n");
    git(&fs, &["add", "rates"]);
    git(&fs, &["commit", "-m", "rates"]);
    git(&fs, &["checkout", "main"]);
    fs.unlink("/repo/report").unwrap();
    fs
}

#[test]
fn branch_checkout_preserves_unrelated_unstaged_deletion() {
    for args in [
        vec!["switch", "next"],
        vec!["checkout", "next"],
        vec!["switch", "-c", "work", "next"],
        vec!["checkout", "-b", "work", "next"],
    ] {
        let fs = repo();
        git(&fs, &args);
        assert!(!fs.exists("/repo/report"), "{args:?} restored report");
        assert_eq!(fs.read_str("/repo/rates").as_deref(), Some("rates\n"));
        assert_eq!(
            git(&fs, &["branch", "--show-current"]),
            if args.len() == 2 { "next\n" } else { "work\n" }
        );
        assert_eq!(git(&fs, &["show", ":report"]), "baseline\n");
        assert_eq!(git(&fs, &["diff", "--cached", "--name-only"]), "");
        git(&fs, &["add", "-u"]);
        assert_eq!(git(&fs, &["diff", "--cached", "--name-only"]), "report\n");
        git(&fs, &["commit", "-m", "remove report"]);
        assert_eq!(git(&fs, &["ls-tree", "--name-only", "HEAD"]), "rates\n");
    }
}

#[test]
fn explicit_checkout_restores_unstaged_deletion() {
    for args in [
        vec!["switch", "--force", "next"],
        vec!["checkout", "--force", "next"],
        vec!["checkout", "next", "--", "report"],
        vec!["checkout", "--", "report"],
    ] {
        let fs = repo();
        git(&fs, &args);
        assert_eq!(fs.read_str("/repo/report").as_deref(), Some("baseline\n"));
        assert_eq!(git(&fs, &["show", ":report"]), "baseline\n");
    }
}

#[test]
fn branch_checkout_updates_deleted_path_when_target_changes() {
    for mode in [0o100644, 0o100755] {
        let fs = repo();
        git(&fs, &["checkout", "--force", "next"]);
        let content = if mode == 0o100644 {
            "changed\n"
        } else {
            "baseline\n"
        };
        fs.write_with_mode("/repo/report", content.as_bytes(), mode);
        git(&fs, &["add", "report"]);
        git(&fs, &["commit", "-m", "change report"]);
        git(&fs, &["checkout", "main"]);
        fs.unlink("/repo/report").unwrap();
        git(&fs, &["switch", "next"]);
        assert_eq!(fs.read_str("/repo/report").as_deref(), Some(content));
        assert_eq!(fs.lstat("/repo/report").unwrap().mode, mode);
        assert_eq!(git(&fs, &["show", ":report"]), content);
    }
}
