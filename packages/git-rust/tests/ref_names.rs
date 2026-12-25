use git_rust::{MemoryFs, execute_git_cli, is_valid_ref};

#[test]
fn public_ref_validation_matches_recorded_git_results() {
    // Recorded Git 2.56.1 check-ref-format results (with/without --allow-onelevel).
    for (name, qualified, onelevel) in [
        ("refs/a./b", true, true),
        ("a./b", true, true),
        ("a.lock./b", true, true),
        ("a/b./c", true, true),
        ("a/b", true, true),
        ("main", false, true),
        (".hidden/b", false, false),
        ("a/.hidden/b", false, false),
        ("a/./b", false, false),
        ("a../b", false, false),
        ("a/../b", false, false),
        ("a/b.", false, false),
        ("a.lock/b", false, false),
        ("a/b.lock", false, false),
        ("a//b", false, false),
        ("/a/b", false, false),
        ("a/b/", false, false),
        ("a@{b", false, false),
        ("a b", false, false),
        ("a\\b", false, false),
        ("a\tb", false, false),
        ("a\u{7f}b", false, false),
        ("a*b", false, false),
        ("@", false, false),
        ("", false, false),
    ] {
        assert_eq!(is_valid_ref(name, false), qualified, "{name:?}");
        assert_eq!(is_valid_ref(name, true), onelevel, "{name:?}");
    }
}

#[test]
fn init_ref_admission_matches_recorded_git_results() {
    // Recorded Git 2.56.1 init -q -b results; all writes stay in MemoryFs.
    for (branch, exit_code) in [
        ("a./b", 0),
        ("a.lock./b", 0),
        ("a/b", 0),
        ("a.lock/b", 128),
        ("a/.hidden", 128),
        ("a../b", 128),
        ("a/b.", 128),
    ] {
        let fs = MemoryFs::new();
        let result = execute_git_cli(&fs, "/", &["init", "-q", "-b", branch, "/repo"]);
        assert_eq!(result.exit_code, exit_code, "{branch}: {result:?}");
        assert_eq!(result.stdout, "", "{branch}");
        if exit_code == 0 {
            assert_eq!(result.stderr, "", "{branch}");
            assert_eq!(
                fs.read_str("/repo/.git/HEAD").unwrap(),
                format!("ref: refs/heads/{branch}\n")
            );
        } else {
            assert_eq!(
                result.stderr,
                format!("fatal: invalid initial branch name: '{branch}'\n")
            );
            assert!(!fs.exists("/repo/.git/HEAD"), "{branch}");
        }
    }
}
