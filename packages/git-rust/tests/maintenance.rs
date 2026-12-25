use git_rust::cli::execute_git_cli_with_input;
use git_rust::http::MockHttpServer;
use git_rust::models::{encode_pack, git_object::UnwrappedObject};
use git_rust::{MemoryFs, execute_git_cli, write_blob};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
    assert!(result.stderr.is_empty(), "{result:?}");
    result.stdout
}

fn repository() -> (MemoryFs, String) {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/sub/file", "hello");
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "first"]);
    let blob = write_blob(&fs, "/repo/.git", b"hello").unwrap();
    (fs, blob)
}

fn loose(oid: &str) -> String {
    format!("/repo/.git/objects/{}/{}", &oid[..2], &oid[2..])
}

#[test]
fn fsck_no_progress_suppresses_progress_but_preserves_errors() {
    let (fs, blob) = repository();
    // Recorded native Git 2.56.1 expectation for a valid committed repository:
    // --no-progress exits 0 with empty stdout and stderr.
    for args in [
        vec!["fsck", "--no-progress"],
        vec!["fsck", "--full", "--strict", "--no-progress"],
    ] {
        assert_eq!(ok(&fs, &args), "");
    }
    assert!(ok(&fs, &["fsck"]).contains("Checking object directories:"));

    for missing in [false, true] {
        if missing {
            fs.unlink(&loose(&blob)).unwrap();
        } else {
            fs.write(&loose(&blob), b"corrupt");
        }
        let normal = execute_git_cli(&fs, "/repo", &["fsck"]);
        let quiet = execute_git_cli(&fs, "/repo", &["fsck", "--no-progress"]);
        assert_eq!(quiet.exit_code, 1, "{quiet:?}");
        assert!(quiet.stdout.is_empty(), "{quiet:?}");
        assert!(quiet.stderr.contains(&blob), "{quiet:?}");
        assert_eq!(quiet.stderr, normal.stderr);
    }
}

// Documented Git contract: corrupt content and broken links are errors;
// valid unreachable objects are not corruption. No native reference process.
#[test]
fn fsck_checks_content_and_connectivity() {
    let (fs, blob) = repository();
    write_blob(&fs, "/repo/.git", b"unreachable").unwrap();
    ok(&fs, &["fsck"]);
    for missing in [false, true] {
        if missing {
            fs.unlink(&loose(&blob)).unwrap();
        } else {
            fs.write(&loose(&blob), b"corrupt");
        }
        let result = execute_git_cli(&fs, "/repo", &["fsck"]);
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(&blob), "{result:?}");
        assert!(result.stdout.is_empty());
    }
}

#[test]
fn maintenance_packs_complete_history_and_keeps_it_readable() {
    for command in ["gc", "repack"] {
        let (fs, blob) = repository();
        let first = ok(&fs, &["rev-parse", "HEAD"]).trim().to_owned();
        fs.write_str("/repo/sub/file", "second");
        ok(&fs, &["add", "."]);
        ok(&fs, &["commit", "-m", "second"]);
        ok(&fs, &[command]);
        let packs = fs.readdir("/repo/.git/objects/pack").unwrap();
        assert!(packs.iter().any(|name| name.ends_with(".idx")), "{packs:?}");
        // Remove loose storage to prove that nested trees, blobs and parents
        // actually made it into the pack, not just the branch-tip commit.
        for fanout in fs.readdir("/repo/.git/objects").unwrap() {
            if fanout.len() == 2 {
                let dir = format!("/repo/.git/objects/{fanout}");
                for name in fs.readdir(&dir).unwrap() {
                    fs.unlink(&format!("{dir}/{name}")).unwrap();
                }
                fs.rmdir(&dir).unwrap();
            }
        }
        assert_eq!(ok(&fs, &["cat-file", "-p", &blob]), "hello");
        assert_eq!(ok(&fs, &["show", &format!("{first}:sub/file")]), "hello");
        assert_eq!(ok(&fs, &["show", "HEAD:sub/file"]), "second");
        ok(&fs, &["fsck"]);
        ok(&fs, &[command]);
    }
}

#[test]
fn maintenance_propagates_corruption_without_writing_packs() {
    for command in ["gc", "repack"] {
        let (fs, blob) = repository();
        fs.write(&loose(&blob), b"corrupt");
        let result = execute_git_cli(&fs, "/repo", &[command]);
        assert_ne!(result.exit_code, 0, "{command}: {result:?}");
        assert!(result.stderr.contains(&blob), "{result:?}");
        assert!(
            fs.readdir("/repo/.git/objects/pack")
                .unwrap_or_default()
                .is_empty()
        );
    }
}

#[test]
fn unpack_imports_binary_stdin_and_rejects_corrupt_input() {
    let fs = MemoryFs::new();
    ok(&fs, &["init"]);
    let pack = encode_pack([Ok(UnwrappedObject {
        object_type: "blob".into(),
        object: b"hello\0binary\xff".to_vec(),
    })])
    .unwrap();
    let oid = git_rust::hash_object("blob", b"hello\0binary\xff");
    let run = |input: &[u8]| {
        execute_git_cli_with_input(
            &fs,
            "/repo",
            &["unpack-objects"],
            &MockHttpServer::new(),
            input,
        )
    };
    let mut corrupt = pack.clone();
    *corrupt.last_mut().unwrap() ^= 1;
    for input in [b"garbage".as_slice(), corrupt.as_slice(), &[]] {
        let result = run(input);
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(!fs.exists(&loose(&oid)));
    }
    let result = run(&pack);
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(result.stdout.is_empty());
    assert!(result.stderr.is_empty());
    assert!(fs.exists(&loose(&oid)));
    assert_eq!(
        git_rust::_read_object(&fs, "/repo/.git", &oid, "content")
            .unwrap()
            .object,
        b"hello\0binary\xff"
    );
}

#[test]
fn fsck_checks_packs_refs_index_and_reflogs() {
    let (fs, blob) = repository();
    for command in ["gc", "repack"] {
        ok(&fs, &[command]);
    }
    let pack_dir = "/repo/.git/objects/pack";
    let names = fs.readdir(pack_dir).unwrap();
    for suffix in [".pack", ".idx"] {
        let name = names.iter().find(|name| name.ends_with(suffix)).unwrap();
        let path = format!("{pack_dir}/{name}");
        let original = fs.read(&path).unwrap();
        fs.write(&path, b"corrupt");
        assert_ne!(execute_git_cli(&fs, "/repo", &["fsck"]).exit_code, 0);
        fs.write(&path, &original);
    }
    let head = ok(&fs, &["rev-parse", "HEAD"]).trim().to_owned();
    fs.write_str("/repo/.git/refs/heads/main", &blob);
    assert_ne!(execute_git_cli(&fs, "/repo", &["fsck"]).exit_code, 0);
    fs.write_str("/repo/.git/refs/heads/main", &head);
    fs.write_str("/repo/.git/refs/tags/missing", &"1".repeat(40));
    assert_ne!(execute_git_cli(&fs, "/repo", &["fsck"]).exit_code, 0);
    fs.unlink("/repo/.git/refs/tags/missing").unwrap();
    fs.write_str("/repo/staged", "staged");
    ok(&fs, &["add", "staged"]);
    let staged = write_blob(&fs, "/repo/.git", b"staged").unwrap();
    fs.unlink(&loose(&staged)).unwrap();
    assert_ne!(execute_git_cli(&fs, "/repo", &["fsck"]).exit_code, 0);
    write_blob(&fs, "/repo/.git", b"staged").unwrap();
    fs.write_str(
        "/repo/.git/logs/HEAD",
        &format!("{} {head} A <a@b> 1 +0000\tmissing\n", "1".repeat(40)),
    );
    assert_ne!(execute_git_cli(&fs, "/repo", &["fsck"]).exit_code, 0);
}

#[test]
fn malformed_objects_fail_even_when_their_hashes_match() {
    for wrapped in [
        b"blob 9\0short".as_slice(),
        b"blob\0 1x",
        b"bogus 0\0",
        b"commit 0\0",
    ] {
        let fs = MemoryFs::new();
        ok(&fs, &["init"]);
        let oid = git_rust::utils::shasum(wrapped);
        fs.write(&loose(&oid), &git_rust::utils::zlib_deflate(wrapped));
        let result = execute_git_cli(&fs, "/repo", &["fsck"]);
        assert_ne!(result.exit_code, 0, "{result:?}");
        assert!(result.stderr.contains(&oid));
    }
}

#[test]
fn shallow_history_and_gitlinks_do_not_require_external_objects() {
    let fs = MemoryFs::new();
    ok(&fs, &["init"]);
    let tree = git_rust::models::GitTree::from_entries(vec![git_rust::models::TreeEntry {
        mode: "160000".into(),
        path: "submodule".into(),
        oid: "1".repeat(40),
        entry_type: "commit".into(),
    }])
    .unwrap()
    .to_object()
    .unwrap();
    let tree =
        git_rust::_write_object(&fs, "/repo/.git", "tree", &tree, "content", None, false).unwrap();
    let content = format!(
        "tree {tree}\nparent {}\nauthor A <a@b> 1 +0000\ncommitter A <a@b> 1 +0000\n\nshallow\n",
        "2".repeat(40)
    );
    let commit = git_rust::_write_object(
        &fs,
        "/repo/.git",
        "commit",
        content.as_bytes(),
        "content",
        None,
        false,
    )
    .unwrap();
    assert_ne!(execute_git_cli(&fs, "/repo", &["fsck"]).exit_code, 0);
    fs.write_str("/repo/.git/shallow", &format!("{commit}\n"));
    ok(&fs, &["fsck"]);
    ok(&fs, &["gc"]);
}

#[test]
fn maintenance_rejects_unsupported_options_and_write_failures() {
    let (fs, blob) = repository();
    for command in ["fsck", "gc", "repack", "unpack-objects"] {
        let result = execute_git_cli(&fs, "/repo", &[command, "--unsupported"]);
        assert_eq!(result.exit_code, 129, "{result:?}");
        assert!(result.stderr.contains("unsupported"));
    }
    fs.rmdir("/repo/.git/objects/pack").unwrap();
    fs.write_str("/repo/.git/objects/pack", "blocked");
    for command in ["gc", "repack"] {
        assert_ne!(execute_git_cli(&fs, "/repo", &[command]).exit_code, 0);
        assert!(fs.exists(&loose(&blob)));
    }
}

#[test]
fn empty_repository_maintenance_succeeds_without_fake_packs() {
    let fs = MemoryFs::new();
    ok(&fs, &["init"]);
    for command in ["fsck", "gc", "repack"] {
        ok(&fs, &[command]);
    }
    assert!(fs.readdir("/repo/.git/objects/pack").unwrap().is_empty());
}
