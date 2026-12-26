use git_rust::{MemoryFs, execute_git_cli, stash};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    ok(&fs, &["config", "user.name", "Tester"]);
    ok(&fs, &["config", "user.email", "tester@example.com"]);
    fs.write_str("/repo/file", "base\n");
    ok(&fs, &["add", "file"]);
    ok(&fs, &["commit", "-m", "base"]);
    fs
}

#[test]
fn quiet_push_saves_changes_and_cleans_the_worktree_without_output() {
    for flag in ["-q", "--quiet"] {
        for operation in [vec!["stash", "push"], vec!["stash"]] {
            for staged in [false, true] {
                let fs = repository();
                fs.write_str("/repo/file", "saved\n");
                if staged {
                    ok(&fs, &["add", "file"]);
                }
                let mut args = operation.clone();
                args.extend([flag, "-m", "save"]);
                // Recorded native Git 2.56.1 expectation: exit 0, empty stdout/stderr.
                assert_eq!(ok(&fs, &args), "", "{args:?}");
                assert_eq!(fs.read_str("/repo/file").unwrap(), "base\n");
                assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
                assert_eq!(ok(&fs, &["show", "refs/stash:file"]), "saved\n");
                let oid = ok(&fs, &["rev-parse", "refs/stash"]);
                assert_eq!(ok(&fs, &["stash", "list", "--format=%H"]), oid);
                assert_eq!(ok(&fs, &["stash", "list", "--format=%s"]), "On main: save\n");
                ok(&fs, &["stash", "pop"]);
                assert_eq!(fs.read_str("/repo/file").unwrap(), "saved\n");
            }
        }
    }
}

#[test]
fn quiet_flags_are_not_taken_from_messages_or_paths() {
    for flag in ["-q", "--quiet"] {
        let fs = repository();
        fs.write_str("/repo/file", "saved\n");
        assert!(!ok(&fs, &["stash", "push", "-m", flag]).is_empty());
        fs.write_str(&format!("/repo/{flag}"), "base\n");
        ok(&fs, &["add", "."]);
        ok(&fs, &["commit", "-m", "flag path"]);
        fs.write_str(&format!("/repo/{flag}"), "saved\n");
        assert!(!ok(&fs, &["stash", "push", "--", flag]).is_empty());
    }
}

#[test]
fn stash_create_api_still_returns_an_object_id_without_saving_or_cleaning() {
    let fs = repository();
    fs.write_str("/repo/file", "saved\n");
    let oid = stash(&fs, "/repo", None, Some("create"), Some("save"), 0, None)
        .unwrap().unwrap();
    assert_eq!(ok(&fs, &["show", &format!("{oid}:file")]), "saved\n");
    assert_eq!(fs.read_str("/repo/file").unwrap(), "saved\n");
    assert!(!fs.exists("/repo/.git/refs/stash"));
}
