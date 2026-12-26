use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> (MemoryFs, String) {
    let fs = MemoryFs::new();
    ok(&fs, &["init"]);
    ok(&fs, &["config", "user.name", "Tester"]);
    ok(&fs, &["config", "user.email", "tester@example.com"]);
    fs.write("/repo/file", b"initial\n");
    ok(&fs, &["add", "file"]);
    ok(&fs, &["commit", "-m", "initial"]);
    let head = ok(&fs, &["rev-parse", "HEAD"]).trim().to_owned();
    (fs, head)
}

#[test]
fn hard_reset_reports_destination_unless_quiet() {
    let (fs, head) = repository();
    // Recorded Git 2.56.1 output; the fixture's commit ID is substituted.
    let summary = format!("HEAD is now at {} initial\n", &head[..7]);
    for (args, expected) in [
        (vec!["reset", "--hard", "HEAD"], summary.as_str()),
        (vec!["reset", "--hard", "-q", "HEAD"], ""),
        (vec!["reset", "--hard", "--quiet", "HEAD"], ""),
        (vec!["reset", "--hard"], summary.as_str()),
    ] {
        fs.write("/repo/file", b"staged\n");
        ok(&fs, &["add", "file"]);
        fs.write("/repo/file", b"unstaged\n");
        assert_eq!(ok(&fs, &args), expected, "{args:?}");
        assert_eq!(fs.read("/repo/file").unwrap(), b"initial\n");
        assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
        assert_eq!(ok(&fs, &["rev-parse", "HEAD"]).trim(), head);
    }
}

#[test]
fn hard_reset_reports_new_head_subject_without_message_body() {
    let (fs, _) = repository();
    fs.write("/repo/file", b"second\n");
    ok(&fs, &["add", "file"]);
    ok(&fs, &["commit", "-m", "destination\n\nmessage body"]);
    let destination = ok(&fs, &["rev-parse", "HEAD"]).trim().to_owned();
    ok(&fs, &["commit", "--allow-empty", "-m", "later"]);
    assert_eq!(
        ok(&fs, &["reset", "--hard", "HEAD^"]),
        format!("HEAD is now at {} destination\n", &destination[..7])
    );
    assert_eq!(ok(&fs, &["rev-parse", "HEAD"]).trim(), destination);
}

#[test]
fn other_reset_modes_remain_silent() {
    let (fs, _) = repository();
    for mode in ["--soft", "--mixed", "--keep", "--merge"] {
        assert_eq!(ok(&fs, &["reset", mode, "HEAD"]), "", "{mode}");
    }
    assert_eq!(ok(&fs, &["reset", "HEAD", "--", "file"]), "");
    let failed = execute_git_cli(&fs, "/repo", &["reset", "--hard", "missing"]);
    assert_eq!(failed.exit_code, 128);
    assert_eq!(failed.stdout, "");
}
