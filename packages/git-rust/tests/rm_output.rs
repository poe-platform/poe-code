use git_rust::{MemoryFs, execute_git_cli};

fn repo(paths: &[&str]) -> MemoryFs {
    let fs = MemoryFs::new();
    for path in paths {
        fs.write_str(&format!("/repo/{path}"), "content\n");
    }
    for args in [
        vec!["init", "-b", "main"],
        vec!["add", "."],
        vec!["commit", "-m", "base"],
    ] {
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{result:?}");
    }
    fs
}

// Recorded native Git expectations; these tests use only the in-memory engine.
#[test]
fn removal_summary_and_quiet_flags_preserve_index_and_worktree_behavior() {
    for cached in [false, true] {
        for quiet in [None, Some("-q"), Some("--quiet")] {
            let fs = repo(&["alpha.txt", "keep.txt"]);
            let head = fs.read("/repo/.git/refs/heads/main").unwrap();
            let mut args = vec!["rm"];
            if cached {
                args.push("--cached");
            }
            args.extend(quiet);
            args.push("alpha.txt");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(
                result.stdout,
                if quiet.is_some() {
                    ""
                } else {
                    "rm 'alpha.txt'\n"
                }
            );
            assert_eq!(fs.exists("/repo/alpha.txt"), cached);
            assert_eq!(fs.read_str("/repo/keep.txt").unwrap(), "content\n");
            assert_eq!(
                execute_git_cli(&fs, "/repo", &["ls-files"]).stdout,
                "keep.txt\n"
            );
            assert_eq!(fs.read("/repo/.git/refs/heads/main").unwrap(), head);
        }
    }
}

#[test]
fn recursive_removal_reports_each_removed_path() {
    let fs = repo(&["sub/alpha.txt", "sub/beta.txt"]);
    let result = execute_git_cli(&fs, "/repo", &["rm", "-r", "sub"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout, "rm 'sub/alpha.txt'\nrm 'sub/beta.txt'\n");
    assert!(!fs.exists("/repo/sub/alpha.txt"));
    assert!(!fs.exists("/repo/sub/beta.txt"));
    assert_eq!(execute_git_cli(&fs, "/repo", &["ls-files"]).stdout, "");
}

