use git_rust::{MemoryFs, execute_git_cli};

fn fixture() -> MemoryFs {
    let fs = MemoryFs::new();
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["init", "-b", "main"]).exit_code,
        0
    );
    fs.write_str("/repo/invoice.txt", "pending\n");
    fs.write_str("/repo/scratch.txt", "scrap\n");
    fs
}

#[test]
fn exclusions_protect_the_file_in_every_argument_form() {
    for args in [
        vec!["clean", "-f", "-e", "invoice.txt"],
        vec!["clean", "-f", "--exclude", "invoice.txt"],
        vec!["clean", "-f", "--exclude=invoice.txt"],
        vec!["clean", "-f", "-einvoice.txt"],
        vec!["clean", "-feinvoice.txt"],
    ] {
        let fs = fixture();
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
        assert_eq!(
            fs.read_str("/repo/invoice.txt").as_deref(),
            Some("pending\n"),
            "{args:?}"
        );
        assert!(!fs.exists("/repo/scratch.txt"), "{args:?}");
        assert_eq!(result.stdout, "Removing scratch.txt\n", "{args:?}");
    }
}

#[test]
fn ordinary_clean_still_removes_both_files() {
    let fs = fixture();
    assert_eq!(execute_git_cli(&fs, "/repo", &["clean", "-f"]).exit_code, 0);
    assert!(!fs.exists("/repo/invoice.txt"));
    assert!(!fs.exists("/repo/scratch.txt"));
}

#[test]
fn exclusions_protect_children_during_recursive_clean_even_with_x() {
    for flags in ["-fd", "-fdx"] {
        let fs = fixture();
        fs.write_str("/repo/docs/invoice.txt", "pending\n");
        fs.write_str("/repo/docs/scratch.txt", "scrap\n");
        fs.write_str("/repo/keep/scratch.txt", "keep\n");
        let result = execute_git_cli(
            &fs,
            "/repo",
            &["clean", flags, "-e", "invoice.*", "-e", "keep/"],
        );
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(fs.exists("/repo/invoice.txt"));
        assert!(fs.exists("/repo/docs/invoice.txt"));
        assert!(fs.exists("/repo/keep/scratch.txt"));
        assert!(!fs.exists("/repo/scratch.txt"));
        assert!(!fs.exists("/repo/docs/scratch.txt"));
    }
}

#[test]
fn exclusions_and_paths_remain_separate_in_subdirectories() {
    let fs = fixture();
    fs.write_str("/repo/docs/invoice.txt", "pending\n");
    fs.write_str("/repo/docs/scratch.txt", "scrap\n");
    let result = execute_git_cli(
        &fs,
        "/repo/docs",
        &["clean", "-f", "-e", "/docs/invoice.txt", "--", "."],
    );
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(fs.exists("/repo/docs/invoice.txt"));
    assert!(!fs.exists("/repo/docs/scratch.txt"));
    assert!(fs.exists("/repo/scratch.txt"));
}

#[test]
fn patterns_and_paths_cannot_supply_flags() {
    let fs = fixture();
    fs.write_str("/repo/-f", "keep\n");
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["clean", "-e", "-f"]).exit_code,
        0
    );
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["clean", "--", "-f"]).exit_code,
        0
    );
    assert!(fs.exists("/repo/invoice.txt"));
    assert!(fs.exists("/repo/scratch.txt"));
    assert!(fs.exists("/repo/-f"));
    let result = execute_git_cli(&fs, "/repo", &["clean", "-f", "--", "-f"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!fs.exists("/repo/-f"));
    assert!(fs.exists("/repo/invoice.txt"));
    assert!(fs.exists("/repo/scratch.txt"));
}

#[test]
fn missing_exclusion_pattern_refuses_before_removing_anything() {
    for option in ["-e", "--exclude", "-fe"] {
        let fs = fixture();
        assert_ne!(
            execute_git_cli(&fs, "/repo", &["clean", "-f", option]).exit_code,
            0
        );
        assert!(fs.exists("/repo/invoice.txt"));
        assert!(fs.exists("/repo/scratch.txt"));
    }
}

#[test]
fn excluded_directories_with_tracked_files_keep_untracked_children() {
    let fs = fixture();
    fs.write_str("/repo/docs/tracked.txt", "tracked\n");
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["add", "docs/tracked.txt"]).exit_code,
        0
    );
    fs.write_str("/repo/docs/invoice.txt", "pending\n");
    let result = execute_git_cli(&fs, "/repo", &["clean", "-fd", "-e", "/docs/"]);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(fs.exists("/repo/docs/invoice.txt"));
    assert!(!fs.exists("/repo/scratch.txt"));
}

#[test]
fn later_negations_override_exclusions() {
    let fs = fixture();
    let result = execute_git_cli(
        &fs,
        "/repo",
        &["clean", "-f", "-e", "*.txt", "-e", "!scratch.txt"],
    );
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(fs.exists("/repo/invoice.txt"));
    assert!(!fs.exists("/repo/scratch.txt"));
}
