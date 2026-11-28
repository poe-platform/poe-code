use git_rust::{MemoryFs, execute_git_cli};

fn fixture() -> MemoryFs {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str("/repo/.gitignore", "*.cache\nbuild/\nempty/\n!keep.cache\n");
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["add", ".gitignore"]).exit_code,
        0
    );
    for path in [
        "invoice.txt",
        "build.cache",
        "keep.cache",
        "mixed/invoice.txt",
        "mixed/build.cache",
        "only/build.cache",
        "build/data.txt",
    ] {
        fs.write_str(&format!("/repo/{path}"), "data\n");
    }
    fs.mkdir("/repo/empty").unwrap();
    fs.mkdir("/repo/ordinary-empty").unwrap();
    fs
}

#[test]
fn ignored_only_preserves_untracked_files() {
    let fs = fixture();
    let result = execute_git_cli(&fs, "/repo", &["clean", "-fX"]);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "Removing build.cache\nRemoving mixed/build.cache\n"
    );
    assert!(fs.exists("/repo/invoice.txt"));
    assert!(fs.exists("/repo/keep.cache"));
    assert!(fs.exists("/repo/build/data.txt"));
    assert!(fs.exists("/repo/only/build.cache"));
    assert!(!fs.exists("/repo/build.cache"));
    assert!(!fs.exists("/repo/mixed/build.cache"));
}

#[test]
fn ignored_only_classifies_directories_and_their_contents() {
    let fs = fixture();
    let result = execute_git_cli(&fs, "/repo", &["clean", "-fdX"]);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        result.stdout,
        "Removing build.cache\nRemoving build/\nRemoving empty/\nRemoving mixed/build.cache\nRemoving only/\n"
    );
    for path in [
        "invoice.txt",
        "keep.cache",
        "mixed/invoice.txt",
        "ordinary-empty",
        ".gitignore",
    ] {
        assert!(fs.exists(&format!("/repo/{path}")), "preserve {path}");
    }
    for path in ["build.cache", "build", "empty", "mixed/build.cache", "only"] {
        assert!(!fs.exists(&format!("/repo/{path}")), "remove {path}");
    }
}

#[test]
fn ignored_only_respects_pathspecs_tracked_files_and_nested_repositories() {
    let fs = fixture();
    fs.write_str("/repo/mixed/tracked.cache", "tracked\n");
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["add", "-f", "mixed/tracked.cache"]).exit_code,
        0
    );
    assert_eq!(
        execute_git_cli(&fs, "/repo/mixed/nested.cache", &["init"]).exit_code,
        0
    );
    fs.write_str("/repo/mixed/nested.cache/invoice.txt", "pending\n");
    let result = execute_git_cli(&fs, "/repo", &["clean", "-f", "-X", "--", "mixed"]);
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout, "Removing mixed/build.cache\n");
    for path in [
        "mixed/invoice.txt",
        "mixed/tracked.cache",
        "mixed/nested.cache/.git",
        "mixed/nested.cache/invoice.txt",
        "build.cache",
    ] {
        assert!(fs.exists(&format!("/repo/{path}")), "preserve {path}");
    }
}

#[test]
fn conflicting_ignore_modes_fail_without_deleting_files() {
    let fs = fixture();
    let result = execute_git_cli(&fs, "/repo", &["clean", "-fdxX"]);
    assert_ne!(result.exit_code, 0);
    assert!(
        result
            .stderr
            .contains("options '-x' and '-X' cannot be used together")
    );
    assert!(fs.exists("/repo/invoice.txt"));
    assert!(fs.exists("/repo/build.cache"));
}
