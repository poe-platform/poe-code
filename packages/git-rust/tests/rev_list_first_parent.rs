use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and expected outputs recorded with native Git; no host Git in tests.
fn check(args: &[&str], expected: &str) {
    let fs = MemoryFs::new();
    let bytes =
        git_rust::utils::zlib_inflate(include_bytes!("fixtures/tag-format.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    let paths = [
        "alpha.txt",
        "feature.txt",
        ".git/HEAD",
        ".git/refs/heads/main",
        ".git/refs/heads/feature",
    ];
    let before = paths.map(|path| fs.read(&format!("/repo/{path}")));
    let result = execute_git_cli(&fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    assert_eq!(result.stdout, expected, "{args:?}");
    assert_eq!(paths.map(|path| fs.read(&format!("/repo/{path}"))), before);
}

#[test]
fn first_parent_listing() {
    check(
        &["rev-list", "--first-parent", "HEAD"],
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe\nc73aaa60615131c8a3f3921046142b2161c487c7\n1d44b211b94a46986e71ab317ee3cd2a0c985c12\n4e7386e3ea098b02ea094e946e455cd121e1bc59\n",
    );
}

#[test]
fn first_parent_count() {
    check(&["rev-list", "--count", "--first-parent", "HEAD"], "4\n");
}

#[test]
fn first_parent_reverse() {
    check(
        &["rev-list", "--first-parent", "--reverse", "HEAD"],
        "4e7386e3ea098b02ea094e946e455cd121e1bc59\n1d44b211b94a46986e71ab317ee3cd2a0c985c12\nc73aaa60615131c8a3f3921046142b2161c487c7\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe\n",
    );
}

#[test]
fn first_parent_reverse_count() {
    check(
        &["rev-list", "--count", "--first-parent", "--reverse", "HEAD"],
        "4\n",
    );
}

#[test]
fn all_parents_listing() {
    check(
        &["rev-list", "HEAD"],
        "8b5b75e5d7aacee99785a5c1f8510a2019e007fe\n0ac99014f511d548a45fd3bee179c83b662992d5\nc73aaa60615131c8a3f3921046142b2161c487c7\n1d44b211b94a46986e71ab317ee3cd2a0c985c12\n4e7386e3ea098b02ea094e946e455cd121e1bc59\n",
    );
}

#[test]
fn all_parents_count() {
    check(&["rev-list", "--count", "HEAD"], "5\n");
}

#[test]
fn linear_first_parent() {
    check(
        &["rev-list", "--first-parent", "feature"],
        "0ac99014f511d548a45fd3bee179c83b662992d5\n4e7386e3ea098b02ea094e946e455cd121e1bc59\n",
    );
}

#[test]
fn linear_first_parent_count() {
    check(&["rev-list", "--count", "--first-parent", "feature"], "2\n");
}

#[test]
fn first_parent_limit() {
    check(
        &[
            "rev-list",
            "--first-parent",
            "--max-count=2",
            "--reverse",
            "HEAD",
        ],
        "c73aaa60615131c8a3f3921046142b2161c487c7\n8b5b75e5d7aacee99785a5c1f8510a2019e007fe\n",
    );
}
