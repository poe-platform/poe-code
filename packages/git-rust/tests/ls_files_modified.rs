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
    for name in ["staged.txt", "restored.txt", "unstaged.txt", "deleted.txt"] {
        fs.write_str(&format!("/repo/{name}"), "base\n");
    }
    git(&fs, &["add", "."]);
    git(&fs, &["commit", "-m", "initial"]);
    fs.write_str("/repo/staged.txt", "staged\n");
    fs.write_str("/repo/restored.txt", "staged\n");
    fs.write_str("/repo/new.txt", "new\n");
    git(&fs, &["add", "staged.txt", "restored.txt", "new.txt"]);
    fs.write_str("/repo/unstaged.txt", "changed\n");
    fs.write_str("/repo/restored.txt", "base\n");
    fs.unlink("/repo/deleted.txt").unwrap();
    fs
}

#[test]
fn modified_lists_worktree_changes_relative_to_index() {
    let fs = repository();
    for option in ["-m", "--modified"] {
        assert_eq!(
            git(&fs, &["ls-files", option]),
            "deleted.txt\nrestored.txt\nunstaged.txt\n"
        );
        assert_eq!(
            git(&fs, &["ls-files", option, "-z"]),
            "deleted.txt\0restored.txt\0unstaged.txt\0"
        );
    }
}

#[test]
fn modified_preserves_exact_path_filters() {
    let fs = repository();
    for name in [
        "deleted.txt",
        "restored.txt",
        "unstaged.txt",
        "staged.txt",
        "new.txt",
    ] {
        let changed = matches!(name, "deleted.txt" | "restored.txt" | "unstaged.txt");
        for option in ["-m", "--modified"] {
            assert_eq!(
                git(&fs, &["ls-files", option, "--", name]),
                if changed {
                    format!("{name}\n")
                } else {
                    String::new()
                },
                "{name}"
            );
            assert_eq!(
                git(&fs, &["ls-files", option, "-z", "--", name]),
                if changed {
                    format!("{name}\0")
                } else {
                    String::new()
                },
                "{name}"
            );
        }
    }
}

#[test]
fn deleted_and_diff_controls_preserve_index_and_worktree_views() {
    let fs = repository();
    assert_eq!(git(&fs, &["ls-files", "-d"]), "deleted.txt\n");
    assert_eq!(
        git(&fs, &["diff", "--name-only"]),
        "deleted.txt\nrestored.txt\nunstaged.txt\n"
    );
    assert_eq!(
        git(&fs, &["diff", "--cached", "--name-only"]),
        "new.txt\nrestored.txt\nstaged.txt\n"
    );
}
