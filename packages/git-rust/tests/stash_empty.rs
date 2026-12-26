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
fn empty_push_succeeds_without_changing_files_index_or_existing_stash() {
    for existing_stash in [false, true] {
        for untracked in [false, true] {
            let fs = repository();
            if existing_stash {
                fs.write_str("/repo/file", "saved\n");
                ok(&fs, &["stash", "push", "-q"]);
            }
            if untracked {
                fs.write_str("/repo/untracked", "keep\n");
            }
            let index = fs.read("/repo/.git/index").unwrap();
            let stash_ref = fs.read("/repo/.git/refs/stash");
            let reflog = fs.read("/repo/.git/logs/refs/stash");
            for operation in [vec!["stash", "push"], vec!["stash"]] {
                for flag in [None, Some("-q"), Some("--quiet")] {
                    let mut args = operation.clone();
                    args.extend(flag);
                    // Recorded native Git 2.56.1: empty push succeeds; quiet suppresses the notice.
                    assert_eq!(ok(&fs, &args), if flag.is_some() { "" } else { "No local changes to save\n" });
                    assert_eq!(fs.read("/repo/.git/index").unwrap(), index);
                    assert_eq!(fs.read("/repo/.git/refs/stash"), stash_ref);
                    assert_eq!(fs.read("/repo/.git/logs/refs/stash"), reflog);
                    assert_eq!(fs.read_str("/repo/file").unwrap(), "base\n");
                    if untracked {
                        assert_eq!(fs.read_str("/repo/untracked").unwrap(), "keep\n");
                    }
                }
            }
            if existing_stash {
                assert_eq!(ok(&fs, &["show", "refs/stash:file"]), "saved\n");
            }
            if untracked {
                assert_eq!(ok(&fs, &["stash", "push", "-q", "-u"]), "");
                assert_eq!(ok(&fs, &["show", "refs/stash:untracked"]), "keep\n");
                assert!(!fs.exists("/repo/untracked"));
            }
        }
    }
}

#[test]
fn empty_create_returns_no_object_id_or_status_message() {
    let fs = repository();
    assert_eq!(stash(&fs, "/repo", None, Some("create"), None, 0, None).unwrap(), None);
    assert!(!fs.exists("/repo/.git/refs/stash"));
}

#[test]
fn empty_push_still_rejects_missing_repositories_and_invalid_head() {
    let fs = MemoryFs::new();
    assert_ne!(execute_git_cli(&fs, "/repo", &["stash", "push", "-q"]).exit_code, 0);
    let fs = repository();
    fs.write_str("/repo/.git/refs/heads/main", &format!("{}\n", "1".repeat(40)));
    assert_ne!(execute_git_cli(&fs, "/repo", &["stash", "push", "-q"]).exit_code, 0);
}
