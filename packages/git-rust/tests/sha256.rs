use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

#[test]
fn repository_object_formats_roundtrip() {
    for (format, blob) in [
        (
            "sha256",
            "2cf8d83d9ee29543b34a87727421fdecb7e3f3a183d337639025de576db9ebb4",
        ),
        ("sha1", "ce013625030ba8dba906f756967f9e9ca394464a"),
    ] {
        let fs = MemoryFs::new();
        ok(&fs, &["init", "-q", "--object-format", format]);
        assert_eq!(
            ok(&fs, &["rev-parse", "--show-object-format"]),
            format!("{format}\n")
        );
        ok(&fs, &["config", "user.name", "A"]);
        ok(&fs, &["config", "user.email", "a@b"]);
        fs.write_str("/repo/dir/file", "hello\n");
        assert_eq!(ok(&fs, &["hash-object", "-w", "dir/file"]).trim(), blob);
        assert_eq!(ok(&fs, &["cat-file", "-p", blob]), "hello\n");
        ok(&fs, &["add", "dir/file"]);
        ok(&fs, &["commit", "-m", "first"]);
        let head = ok(&fs, &["rev-parse", "HEAD"]);
        assert_eq!(head.trim().len(), blob.len());
        assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
        assert_eq!(ok(&fs, &["show", "HEAD:dir/file"]), "hello\n");
        ok(&fs, &["update-ref", "refs/heads/copy", head.trim(), ""]);
        assert_eq!(ok(&fs, &["rev-parse", "copy"]), head);
        ok(&fs, &["tag", "-a", "v1", "-m", "tag"]);
        ok(&fs, &["fsck", "--full"]);
        ok(&fs, &["repack", "-a", "-d"]);
        assert_eq!(ok(&fs, &["show", "v1:dir/file"]), "hello\n");
        ok(&fs, &["fsck", "--full"]);
        fs.write_str("/repo/dir/file", "changed\n");
        ok(&fs, &["reset", "--hard", "HEAD"]);
        assert_eq!(fs.read_str("/repo/dir/file").unwrap(), "hello\n");
        assert_eq!(ok(&fs, &["status", "--porcelain"]), "");
    }
}

#[test]
fn reinit_preserves_format_and_rejects_conversion_without_mutation() {
    for format in ["sha1", "sha256"] {
        let fs = MemoryFs::new();
        ok(&fs, &["init", "--bare", "--object-format", format]);
        let config = fs.read_str("/repo/config").unwrap();
        ok(&fs, &["init", "--bare"]);
        ok(&fs, &["init", "--bare", "--object-format", format]);
        let other = if format == "sha1" { "sha256" } else { "sha1" };
        let result = execute_git_cli(&fs, "/repo", &["init", "--bare", "--object-format", other]);
        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read_str("/repo/config").unwrap(), config);
    }
}

#[test]
fn sha256_rejects_wrong_width_refs_trees_and_indexes() {
    use git_rust::{
        ObjectFormat,
        http::MockHttpServer,
        models::{GitIndex, GitObject},
    };
    let fs = MemoryFs::new();
    ok(&fs, &["init", "--object-format=sha256"]);
    let wrong_oid = "ce013625030ba8dba906f756967f9e9ca394464a";
    assert!(
        git_rust::GitRefManager::write_ref(&fs, "/repo/.git", "refs/heads/wrong", wrong_oid)
            .is_err()
    );
    assert!(
        git_rust::GitRefManager::update_ref(
            &fs,
            "/repo/.git",
            "refs/heads/wrong",
            Some(wrong_oid),
            None
        )
        .is_err()
    );
    let mut tree = b"100644 file\0".to_vec();
    tree.extend_from_slice(&[1; 20]);
    let before = fs.list_paths_under("/repo/.git");
    let result = git_rust::execute_git_cli_with_input(
        &fs,
        "/repo",
        &["hash-object", "-w", "-t", "tree", "--stdin"],
        &MockHttpServer::new(),
        &tree,
    );
    assert_ne!(result.exit_code, 0);
    assert_eq!(fs.list_paths_under("/repo/.git"), before);
    assert!(GitObject::validate_with_format("tree", &tree, ObjectFormat::Sha1).is_ok());
    let index = GitIndex::new().to_object().unwrap();
    assert!(GitIndex::from_buffer_with_format(&index, ObjectFormat::Sha256).is_err());
    assert!(GitIndex::from_buffer(&index).is_ok());
}

#[test]
fn sha256_virtual_clone_push_and_format_mismatch() {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "--object-format=sha256"]);
    ok(&fs, &["config", "user.name", "A"]);
    ok(&fs, &["config", "user.email", "a@b"]);
    fs.write_str("/repo/file", "hello\n");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "first"]);
    ok(&fs, &["clone", "/repo", "/copy"]);
    assert_eq!(
        execute_git_cli(&fs, "/copy", &["rev-parse", "--show-object-format"]).stdout,
        "sha256\n"
    );
    assert_eq!(fs.read_str("/copy/file").unwrap(), "hello\n");
    ok(
        &fs,
        &["init", "--bare", "--object-format=sha256", "/remote"],
    );
    ok(&fs, &["remote", "add", "destination", "/remote"]);
    ok(&fs, &["push", "destination", "master"]);
    assert_eq!(
        fs.read_str("/remote/refs/heads/master"),
        fs.read_str("/repo/.git/refs/heads/master")
    );
    let check = execute_git_cli(&fs, "/remote", &["--git-dir=/remote", "fsck"]);
    assert_eq!(check.exit_code, 0, "{}", check.stderr);
    ok(&fs, &["init", "--bare", "/sha1"]);
    let before = fs.list_paths_under("/sha1");
    ok(&fs, &["remote", "add", "sha1", "/sha1"]);
    let result = execute_git_cli(&fs, "/repo", &["push", "sha1", "master"]);
    assert_ne!(result.exit_code, 0);
    assert!(result.stderr.contains("object format"), "{}", result.stderr);
    assert_eq!(fs.list_paths_under("/sha1"), before);
}
