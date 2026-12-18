use git_rust::{MemoryFs, execute_git_cli, execute_git_cli_with_input, http::MockHttpServer};

const TREE: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const BLOB: &str = "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391";

#[test]
fn empty_stdin_uses_requested_type_without_repository() {
    let fs = MemoryFs::new();
    for (args, expected) in [
        (vec!["hash-object", "--stdin"], BLOB),
        (vec!["hash-object", "--stdin", "-t", "tree"], TREE),
        (vec!["hash-object", "-ttree", "--stdin"], TREE),
    ] {
        let result = execute_git_cli_with_input(&fs, "/", &args, &MockHttpServer::new(), b"");
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, format!("{expected}\n"));
    }
    assert!(!fs.exists("/.git"));
}

#[test]
fn writes_requested_types_from_stdin_and_relative_files() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    let commit =
        format!("tree {TREE}\nauthor A <a@b> 1 +0000\ncommitter A <a@b> 1 +0000\n\nmessage\n");
    let tag = format!("object {TREE}\ntype tree\ntag v1\ntagger A <a@b> 1 +0000\n\ntag\n");
    for (kind, bytes) in [
        ("blob", b"\0binary\xff".as_slice()),
        ("tree", b""),
        ("commit", commit.as_bytes()),
        ("tag", tag.as_bytes()),
    ] {
        let result = execute_git_cli_with_input(
            &fs,
            "/repo",
            &["hash-object", "-w", "-t", kind, "--stdin"],
            &MockHttpServer::new(),
            bytes,
        );
        assert_eq!(result.exit_code, 0, "{kind}: {}", result.stderr);
        let oid = result.stdout.trim();
        let object =
            git_rust::read_object(&fs, "/repo/.git", oid, Some("content"), None, None).unwrap();
        assert_eq!(object.obj_type, kind);
        assert_eq!(object.object, bytes);
        fs.write("/repo/sub/input", bytes);
        let file = execute_git_cli(&fs, "/repo/sub", &["hash-object", "-t", kind, "input"]);
        assert_eq!(file.exit_code, 0, "{}", file.stderr);
        assert_eq!(file.stdout, result.stdout);
    }
}

#[test]
fn rejects_invalid_types_payloads_and_missing_type_before_writing() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    let before = fs.list_paths_under("/repo/.git/objects");
    for (kind, bytes) in [
        ("bogus", b"".as_slice()),
        ("tree", b"100644 file\0short"),
        ("tree", b"garbage"),
        ("commit", b""),
        ("commit", b"tree bad\n\n"),
        ("tag", b""),
        ("tag", b"garbage\n"),
    ] {
        for write in [false, true] {
            let mut args = vec!["hash-object", "--stdin", "-t", kind];
            if write {
                args.push("-w");
            }
            let result =
                execute_git_cli_with_input(&fs, "/repo", &args, &MockHttpServer::new(), bytes);
            assert_ne!(result.exit_code, 0, "accepted {kind}: {bytes:?}");
            assert!(result.stdout.is_empty());
            assert!(!result.stderr.is_empty());
        }
    }
    assert_ne!(
        execute_git_cli(&fs, "/repo", &["hash-object", "--stdin", "-t"]).exit_code,
        0
    );
    assert_eq!(before, fs.list_paths_under("/repo/.git/objects"));
}

#[test]
fn validates_structured_payloads_without_changing_bytes() {
    use git_rust::models::GitObject;
    let mut tree = b"100644 a\0".to_vec();
    tree.extend_from_slice(&[1; 20]);
    assert!(GitObject::validate("tree", &tree).is_ok());
    let mut invalid_trees = vec![tree[..tree.len() - 1].to_vec()];
    for name in [b"".as_slice(), b".", b"..", b".git", b"dir/file"] {
        let mut invalid = b"100644 ".to_vec();
        invalid.extend_from_slice(name);
        invalid.push(0);
        invalid.extend_from_slice(&[1; 20]);
        invalid_trees.push(invalid);
    }
    let mut duplicate = tree.clone();
    duplicate.extend_from_slice(&tree);
    invalid_trees.push(duplicate);
    for invalid in invalid_trees {
        assert!(GitObject::validate("tree", &invalid).is_err());
    }
    let commit = format!(
        "tree {TREE}\nparent {BLOB}\nauthor A <a@b> 1 +0000\ncommitter A <a@b> 1 +0000\ngpgsig signature\n continuation\n\nmessage\n"
    );
    assert!(GitObject::validate("commit", commit.as_bytes()).is_ok());
    for invalid in [
        commit.replace("parent ", "parent z"),
        commit.replace("author ", "other "),
        commit.replace("committer ", "other "),
        commit.replace("1 +0000", "01 +0000"),
        commit.replace("+0000", "UTC"),
        commit.replace("<a@b>", "a@b"),
        commit.replace("tree ", "tree \0"),
    ] {
        assert!(
            GitObject::validate("commit", invalid.as_bytes()).is_err(),
            "{invalid:?}"
        );
    }
    let tag = format!("object {TREE}\ntype tree\ntag v1\ntagger A <a@b> 1 +0000\n\nmessage\n");
    for invalid in [
        tag.replace("type tree", "type other"),
        tag.replace("tag v1", "tag .."),
        tag.replace("tagger ", "other "),
        tag.replace("+0000", "+000"),
    ] {
        assert!(GitObject::validate("tag", invalid.as_bytes()).is_err());
    }
    // The SDK hashes exactly the same framing across SHA-1 block boundaries.
    for size in [0, 1, 48, 55, 56, 63, 64, 65, 128] {
        let bytes = vec![0xa5; size];
        assert_eq!(
            git_rust::hash_object("blob", &bytes),
            git_rust::utils::shasum(&GitObject::wrap("blob", &bytes))
        );
    }
}

#[test]
fn rejects_oversized_file_before_loading_its_payload() {
    let fs = MemoryFs::new();
    // No host file is created or read: advertised size must reject it first.
    fs.register_host_file(
        "/large",
        "unread-payload".into(),
        64 * 1024 * 1024 + 1,
        0o100644,
    );
    let result = execute_git_cli(&fs, "/", &["hash-object", "-t", "blob", "/large"]);
    assert_eq!(result.exit_code, 128);
    assert_eq!(result.stderr, "fatal: object exceeds size limit\n");
}
