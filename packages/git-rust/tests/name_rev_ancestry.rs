use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    let bytes =
        git_rust::utils::zlib_inflate(include_bytes!("fixtures/tag-ancestry.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    fs
}

fn run(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn check(fs: &MemoryFs, rev: &str, oid: &str) {
    let name = run(fs, &["name-rev", "--name-only", rev]);
    assert_ne!(name.trim(), "undefined", "{rev}");
    assert_eq!(
        run(fs, &["rev-parse", "--verify", name.trim()]).trim(),
        oid,
        "{rev} named {}",
        name.trim()
    );
    assert_eq!(run(fs, &["name-rev", rev]), format!("{rev} {name}"));
}

#[test]
fn recorded_merge_commits_resolve_to_the_original_objects() {
    let fs = repository();
    // Native Git 2.56.1 names these tags/v10, tags/v1^0 and tags/release^2.
    // Equivalent aliases must retain the recorded object identity.
    for (rev, oid) in [
        ("HEAD^", "c73aaa60615131c8a3f3921046142b2161c487c7"),
        ("v1^{}", "1d44b211b94a46986e71ab317ee3cd2a0c985c12"),
        ("HEAD^2", "0ac99014f511d548a45fd3bee179c83b662992d5"),
        ("HEAD~3", "4e7386e3ea098b02ea094e946e455cd121e1bc59"),
        ("HEAD", "8b5b75e5d7aacee99785a5c1f8510a2019e007fe"),
    ] {
        check(&fs, rev, oid);
    }
}

#[test]
fn merged_side_history_without_a_branch_name_roundtrips() {
    let fs = repository();
    run(&fs, &["branch", "-D", "feature"]);
    let tree = run(&fs, &["rev-parse", "HEAD^{tree}"]);
    let side = run(&fs, &["rev-parse", "HEAD^2"]);
    let next = run(
        &fs,
        &[
            "commit-tree",
            tree.trim(),
            "-p",
            side.trim(),
            "-m",
            "side next",
        ],
    );
    let head = run(&fs, &["rev-parse", "HEAD"]);
    let merge = run(
        &fs,
        &[
            "commit-tree",
            tree.trim(),
            "-p",
            head.trim(),
            "-p",
            next.trim(),
            "-m",
            "merge again",
        ],
    );
    run(&fs, &["update-ref", "refs/heads/main", merge.trim()]);
    for rev in [
        "HEAD^", "HEAD^2", "HEAD^2~1", "HEAD^2~2", "HEAD~1^2", "HEAD~2", "HEAD~3", "HEAD~4",
    ] {
        let oid = run(&fs, &["rev-parse", rev]);
        check(&fs, rev, oid.trim());
    }
}
