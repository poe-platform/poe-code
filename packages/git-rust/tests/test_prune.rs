use git_rust::{MemoryFs, execute_git_cli, write_blob};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

#[test]
fn prune_preserves_nested_committed_objects_and_parent_history() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/root.txt", "root\n");
    fs.write_str("/repo/sub/deep/file.txt", "old\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "first"]);
    let first = ok(&fs, &["rev-parse", "HEAD"]).trim().to_string();
    fs.write_str("/repo/sub/deep/file.txt", "new\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "second"]);
    let dangling = write_blob(&fs, "/repo/.git", b"unreferenced\n").unwrap();

    // Git prune contract: only the unreferenced blob is pruned; both
    // committed file versions and all intervening trees remain readable.
    assert_eq!(
        ok(&fs, &["prune", "--expire=now", "-v"]),
        format!("{dangling} blob\n")
    );
    assert_eq!(ok(&fs, &["show", "HEAD:root.txt"]), "root\n");
    assert_eq!(ok(&fs, &["show", "HEAD:sub/deep/file.txt"]), "new\n");
    assert_eq!(
        ok(&fs, &["show", &format!("{first}:sub/deep/file.txt")]),
        "old\n"
    );
    assert!(!fs.exists(&format!(
        "/repo/.git/objects/{}/{}",
        &dangling[..2],
        &dangling[2..]
    )));
    assert_eq!(ok(&fs, &["prune", "--expire=now", "-v"]), "");
}

#[test]
fn prune_follows_annotated_tags_to_their_committed_files() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/sub/file.txt", "tagged\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "tagged"]);
    let commit = ok(&fs, &["rev-parse", "HEAD"]).trim().to_string();
    ok(&fs, &["tag", "-a", "saved", "-m", "saved"]);
    fs.rm("/repo/.git/refs/heads/main").unwrap();

    assert_eq!(ok(&fs, &["prune", "--expire=now", "-v"]), "");
    assert_eq!(
        ok(&fs, &["show", &format!("{commit}:sub/file.txt")]),
        "tagged\n"
    );
    assert!(ok(&fs, &["cat-file", "-p", "saved"]).contains(&commit));
}
