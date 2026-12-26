use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/file", "main\n");
    git(&fs, &["add", "file"]);
    git(&fs, &["commit", "-m", "base"]);
    fs
}

fn quiet(fs: &MemoryFs, args: &[&str]) {
    let result = execute_git_cli(fs, "/repo", args);
    // Recorded native Git 2.56.1 result: successful quiet checkout emits nothing.
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", ""),
        "{args:?}"
    );
}

#[test]
fn quiet_checkout_creates_and_switches_branches_with_their_files() {
    for flag in ["-q", "--quiet"] {
        for (command, create) in [("checkout", "-b"), ("switch", "-c")] {
            let fs = repo();
            let base = git(&fs, &["rev-parse", "HEAD"]);
            quiet(&fs, &[command, flag, create, "feature"]);
            assert_eq!(git(&fs, &["branch", "--show-current"]), "feature\n");
            assert_eq!(git(&fs, &["rev-parse", "HEAD"]), base);
            fs.write_str("/repo/file", "feature\n");
            git(&fs, &["commit", "-am", "feature"]);

            quiet(&fs, &[command, flag, "main"]);
            assert_eq!(git(&fs, &["branch", "--show-current"]), "main\n");
            assert_eq!(git(&fs, &["rev-parse", "HEAD"]), base);
            assert_eq!(fs.read_str("/repo/file").as_deref(), Some("main\n"));
            quiet(&fs, &[command, flag, "main"]);
            quiet(&fs, &[command, "feature", flag]);
            assert_eq!(fs.read_str("/repo/file").as_deref(), Some("feature\n"));
            assert_eq!(git(&fs, &["status", "--porcelain"]), "");
        }
    }
}

#[test]
fn quiet_checkout_creates_an_unborn_branch() {
    for flag in ["-q", "--quiet"] {
        let fs = MemoryFs::new();
        git(&fs, &["init", "-b", "main"]);
        quiet(&fs, &["checkout", flag, "-b", "feature"]);
        assert_eq!(git(&fs, &["branch", "--show-current"]), "feature\n");
    }
}

#[test]
fn quiet_checkout_preserves_failures_and_diagnostics() {
    for flag in ["-q", "--quiet"] {
        for args in [vec!["missing"], vec!["-b", "main"], vec!["-b"]] {
            let fs = repo();
            let plain_args = [&["checkout"][..], &args].concat();
            let quiet_args = [&["checkout", flag][..], &args].concat();
            let expected = execute_git_cli(&fs, "/repo", &plain_args);
            let actual = execute_git_cli(&fs, "/repo", &quiet_args);
            assert_ne!(expected.exit_code, 0, "{plain_args:?}");
            assert!(!expected.stderr.is_empty());
            assert_eq!(actual.exit_code, expected.exit_code);
            assert_eq!(actual.stdout, expected.stdout);
            assert_eq!(actual.stderr, expected.stderr);
            assert_eq!(git(&fs, &["branch", "--show-current"]), "main\n");
            assert_eq!(fs.read_str("/repo/file").as_deref(), Some("main\n"));
        }
    }
}

#[test]
fn quiet_checkout_restores_paths() {
    for flag in ["-q", "--quiet"] {
        let fs = repo();
        fs.write_str("/repo/file", "modified\n");
        quiet(&fs, &["checkout", flag, "--", "file"]);
        assert_eq!(fs.read_str("/repo/file").as_deref(), Some("main\n"));
    }
}

#[test]
fn checkout_reports_branch_transitions_on_stderr() {
    for (command, create) in [("checkout", "-b"), ("switch", "-c")] {
        let fs = repo();
        let base = git(&fs, &["rev-parse", "HEAD"]);
        // Recorded native Git results: exit 0, empty stdout, one stderr line.
        for (args, expected, branch, contents) in [
            (
                vec![command, create, "feature"],
                "Switched to a new branch 'feature'\n",
                "feature",
                "main\n",
            ),
            (
                vec![command, "main"],
                "Switched to branch 'main'\n",
                "main",
                "main\n",
            ),
            (
                vec![command, "main"],
                "Already on 'main'\n",
                "main",
                "main\n",
            ),
            (
                vec![command, "feature"],
                "Switched to branch 'feature'\n",
                "feature",
                "feature\n",
            ),
        ] {
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(
                (
                    result.exit_code,
                    result.stdout.as_str(),
                    result.stderr.as_str()
                ),
                (0, "", expected),
                "{args:?}"
            );
            assert_eq!(
                git(&fs, &["branch", "--show-current"]),
                format!("{branch}\n")
            );
            assert_eq!(fs.read_str("/repo/file").as_deref(), Some(contents));
            assert_eq!(git(&fs, &["status", "--porcelain"]), "");
            if args.contains(&create) {
                assert_eq!(git(&fs, &["rev-parse", "HEAD"]), base);
                fs.write_str("/repo/file", "feature\n");
                git(&fs, &["commit", "-am", "feature"]);
            } else if branch == "main" {
                assert_eq!(git(&fs, &["rev-parse", "HEAD"]), base);
            }
        }
    }
}
