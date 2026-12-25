use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    result.stdout
}
fn save(fs: &MemoryFs, path: &str, text: &str, message: &str) -> String {
    fs.write_str(&format!("/repo/{path}"), text);
    ok(fs, &["add", path]);
    ok(fs, &["commit", "-m", message]);
    ok(fs, &["rev-parse", "HEAD"]).trim().into()
}
fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "A User"]);
    ok(&fs, &["config", "user.email", "a@example.com"]);
    fs
}

#[test]
fn init_parses_options_before_creating_any_files() {
    for args in [
        vec!["init", "--initial-branch=topic", "--object-format=sha1"],
        vec![
            "init",
            "--initial-branch",
            "topic",
            "--object-format",
            "sha1",
        ],
        vec!["init", "-btopic"],
    ] {
        let fs = MemoryFs::new();
        ok(&fs, &args);
        assert_eq!(
            fs.read_str("/repo/.git/HEAD").unwrap(),
            "ref: refs/heads/topic\n"
        );
    }
    for (args, status, diagnostic) in [
        (vec!["init", "--unknown"], 129, "unknown option"),
        (vec!["init", "--initial-branch"], 129, "requires a value"),
        (vec!["init", "--initial-branch="], 128, "branch"),
        (
            vec!["init", "--object-format=sha512"],
            128,
            "unsupported object format",
        ),
        (
            vec!["init", "--object-format", "bogus"],
            128,
            "unsupported object format",
        ),
        (vec!["init", "one", "two"], 129, "too many"),
    ] {
        let fs = MemoryFs::new();
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, status, "{args:?}: {result:?}");
        assert!(result.stderr.contains(diagnostic), "{result:?}");
        assert_eq!(result.stdout, "");
        assert!(!fs.exists("/repo"), "{args:?} created files");
    }
    let fs = MemoryFs::new();
    assert_eq!(ok(&fs, &["init", "-q", "--bare", "--", "-bare"]), "");
    assert!(fs.exists("/repo/-bare/HEAD"));
    assert!(!fs.exists("/repo/-bare/.git"));
}

#[test]
fn help_describes_supported_options_without_a_repository() {
    let fs = MemoryFs::new();
    for args in [vec!["help", "init"], vec!["init", "--help"]] {
        let text = ok(&fs, &args);
        assert!(text.contains("--initial-branch"), "{text}");
        assert!(text.contains("SHA-1"), "{text}");
    }
    let text = ok(&fs, &["help", "blame"]);
    assert!(text.contains("--line-porcelain"), "{text}");
    assert!(ok(&fs, &["--help"]).contains("blame"));
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["help", "made-up"]).exit_code,
        0
    );
    assert!(!fs.exists("/repo"));
}

// Recorded with Git 2.56.1. Git's porcelain protocol: OID, original line, final line, group
// length; author/committer metadata and filename; then a tab-prefixed source line.
#[test]
fn blame_porcelain_preserves_source_positions_and_metadata() {
    let _env = git_rust::environment::EnvironmentScope::new(std::collections::BTreeMap::from([
        ("GIT_AUTHOR_DATE".into(), "1700000000 +0000".into()),
        ("GIT_COMMITTER_DATE".into(), "1700000000 +0000".into()),
    ]));
    let fs = repo();
    let base = save(&fs, "file", "first\nsecond\n", "base");
    let tip = save(&fs, "file", "inserted\nfirst\nsecond\n", "insert");
    let text = ok(&fs, &["blame", "--line-porcelain", "file"]);
    assert!(
        text.starts_with(&format!("{tip} 1 1 1\nauthor A User\n")),
        "{text}"
    );
    assert!(
        text.contains(&format!("{base} 1 2 2\nauthor A User\n")),
        "{text}"
    );
    assert!(
        text.contains(&format!("{base} 2 3\nauthor A User\n")),
        "{text}"
    );
    assert_eq!(text.matches("author-mail <a@example.com>\n").count(), 3);
    assert!(
        text.contains("summary base\nboundary\nfilename file\n\tfirst\n"),
        "{text}"
    );
    assert!(text.contains("committer-mail <a@example.com>\n"));
    let compact = ok(&fs, &["blame", "-p", "file"]);
    assert_eq!(
        compact.replace(&base, "BASE").replace(&tip, "TIP"),
        include_str!("fixtures/blame-porcelain.txt")
    );
    assert_eq!(compact.matches("author A User\n").count(), 2);
    assert!(
        compact.ends_with(&format!("{base} 2 3\n\tsecond\n")),
        "{compact}"
    );
    assert_eq!(
        ok(&fs, &["blame", "-l", "-L", "2,3", "file"])
            .lines()
            .count(),
        2
    );
}

#[test]
fn blame_ignores_whitespace_only_when_requested() {
    let fs = repo();
    let base = save(&fs, "file", "alpha beta\nsecond\n", "base");
    let tip = save(&fs, "file", "  alpha\tbeta \nsecond\n", "space");
    assert!(ok(&fs, &["blame", "-l", "file"]).starts_with(&tip));
    assert!(ok(&fs, &["blame", "-w", "-l", "file"]).starts_with(&base));
    fs.write_str("/repo/file", "alpha  beta\nsecond\n");
    assert!(ok(&fs, &["blame", "-w", "-l", "file"]).starts_with(&base));
}

#[test]
fn blame_tracks_moved_and_copied_blocks_with_thresholds() {
    let fs = repo();
    let base = save(
        &fs,
        "source",
        "alpha_beta_gamma_delta_epsilon\nkeep\n",
        "base",
    );
    save(
        &fs,
        "source",
        "keep\nalpha_beta_gamma_delta_epsilon\n",
        "move",
    );
    let moved = ok(&fs, &["blame", "-M1", "--line-porcelain", "source"]);
    assert!(moved.contains(&format!("{base} 1 2 1\n")), "{moved}");
    let copied = save(&fs, "copy", "alpha_beta_gamma_delta_epsilon\n", "copy");
    assert!(ok(&fs, &["blame", "-C1", "-l", "copy"]).starts_with(&copied));
    let traced = ok(&fs, &["blame", "-C1", "-C", "--line-porcelain", "copy"]);
    assert!(traced.starts_with(&format!("{base} 1 1 1\n")), "{traced}");
    assert!(traced.contains("filename source\n"), "{traced}");
    assert!(ok(&fs, &["blame", "-C1", "-C", "copy"]).contains(" source ("));
    assert!(ok(&fs, &["blame", "-C26", "-C", "-l", "copy"]).starts_with(&base));
    assert!(ok(&fs, &["blame", "-C27", "-C", "-l", "copy"]).starts_with(&copied));
    assert!(ok(&fs, &["blame", "-C100", "-C", "-l", "copy"]).starts_with(&copied));
    assert!(ok(&fs, &["blame", "-l", "copy"]).starts_with(&copied));
}

#[test]
fn blame_tracks_exact_renames_including_blank_lines() {
    let fs = repo();
    let base = save(&fs, "before", "\nfirst\n", "base");
    ok(&fs, &["mv", "before", "after"]);
    ok(&fs, &["commit", "-m", "rename"]);
    let text = ok(&fs, &["blame", "--line-porcelain", "after"]);
    assert!(text.starts_with(&format!("{base} 1 1 2\n")), "{text}");
    assert_eq!(text.matches("filename before\n").count(), 2);
}

#[test]
fn blame_uncommitted_lines_and_rejected_options_leave_files_unchanged() {
    let fs = repo();
    let base = save(&fs, "file", "first\n", "base");
    fs.write_str("/repo/file", "changed\nfirst\n");
    let text = ok(&fs, &["blame", "--line-porcelain", "file"]);
    assert!(
        text.starts_with(&format!(
            "{} 1 1 1\nauthor Not Committed Yet\n",
            "0".repeat(40)
        )),
        "{text}"
    );
    assert!(text.contains(&format!("previous {base} file\n")), "{text}");
    assert!(text.contains(&format!("{base} 1 2 1\n")), "{text}");
    for option in ["--made-up", "--reverse", "-Mbad", "-Cbad"] {
        let result = execute_git_cli(&fs, "/repo", &["blame", option, "file"]);
        assert_ne!(result.exit_code, 0, "{option}");
        assert_eq!(result.stdout, "");
    }
    assert_eq!(fs.read_str("/repo/file").unwrap(), "changed\nfirst\n");
    assert_eq!(ok(&fs, &["rev-parse", "HEAD"]).trim(), base);
}
