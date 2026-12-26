use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/alpha.txt", "base\n");
    fs.write_str("/repo/keep.txt", "keep\n");
    git(&fs, &["add", "."]);
    git(&fs, &["commit", "-m", "initial"]);
    fs
}

// Recorded short/porcelain-v1 output from Git 2.56.1; no host Git required.
#[test]
fn cached_removal_reports_deletion_and_retained_file_separately() {
    for contents in ["base\n", "edited\n"] {
        let fs = repository();
        git(&fs, &["rm", "--cached", "alpha.txt"]);
        fs.write_str("/repo/alpha.txt", contents);
        for option in ["--porcelain", "--porcelain=v1", "--short"] {
            assert_eq!(
                git(&fs, &["status", option]),
                "D  alpha.txt\n?? alpha.txt\n"
            );
            assert_eq!(
                git(&fs, &["status", option, "--untracked-files=no"]),
                "D  alpha.txt\n"
            );
        }
        assert_eq!(git(&fs, &["ls-files"]), "keep.txt\n");
        assert_eq!(fs.read_str("/repo/alpha.txt").as_deref(), Some(contents));
        assert_eq!(fs.read_str("/repo/keep.txt").as_deref(), Some("keep\n"));
    }
}

#[test]
fn retained_files_sort_with_untracked_files_after_all_tracked_changes() {
    let fs = repository();
    git(&fs, &["rm", "--cached", "alpha.txt"]);
    fs.write_str("/repo/keep.txt", "changed\n");
    fs.write_str("/repo/aardvark.txt", "new\n");
    fs.write_str("/repo/zebra.txt", "new\n");
    for option in ["--porcelain", "--short"] {
        assert_eq!(
            git(&fs, &["status", option]),
            "D  alpha.txt\n M keep.txt\n?? aardvark.txt\n?? alpha.txt\n?? zebra.txt\n"
        );
        assert_eq!(
            git(&fs, &["status", option, "-uno"]),
            "D  alpha.txt\n M keep.txt\n"
        );
        assert_eq!(
            git(&fs, &["status", option, "--", "alpha.txt"]),
            "D  alpha.txt\n?? alpha.txt\n"
        );
    }
}

#[test]
fn cached_removal_controls_preserve_status_index_and_worktree() {
    for state in ["clean", "removed", "readded", "untracked", "renamed"] {
        let fs = repository();
        let (status, hidden, index, contents) = match state {
            "removed" => {
                git(&fs, &["rm", "alpha.txt"]);
                ("D  alpha.txt\n", "D  alpha.txt\n", "keep.txt\n", None)
            }
            "readded" => {
                git(&fs, &["rm", "--cached", "alpha.txt"]);
                git(&fs, &["add", "alpha.txt"]);
                ("", "", "alpha.txt\nkeep.txt\n", Some("base\n"))
            }
            "untracked" => {
                fs.write_str("/repo/new.txt", "new\n");
                ("?? new.txt\n", "", "alpha.txt\nkeep.txt\n", Some("base\n"))
            }
            "renamed" => {
                git(&fs, &["mv", "alpha.txt", "renamed.txt"]);
                (
                    "R  alpha.txt -> renamed.txt\n",
                    "R  alpha.txt -> renamed.txt\n",
                    "keep.txt\nrenamed.txt\n",
                    None,
                )
            }
            _ => ("", "", "alpha.txt\nkeep.txt\n", Some("base\n")),
        };
        for option in ["--porcelain", "--short"] {
            assert_eq!(git(&fs, &["status", option]), status, "{state}");
            assert_eq!(
                git(&fs, &["status", option, "--untracked-files=no"]),
                hidden,
                "{state}"
            );
        }
        assert_eq!(git(&fs, &["ls-files"]), index, "{state}");
        assert_eq!(
            fs.read_str("/repo/alpha.txt").as_deref(),
            contents,
            "{state}"
        );
        assert_eq!(fs.read_str("/repo/keep.txt").as_deref(), Some("keep\n"));
        if state == "renamed" {
            assert_eq!(fs.read_str("/repo/renamed.txt").as_deref(), Some("base\n"));
        } else if state == "untracked" {
            assert_eq!(fs.read_str("/repo/new.txt").as_deref(), Some("new\n"));
        }
    }
}
