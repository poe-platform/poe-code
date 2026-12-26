use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and expected outputs recorded with Git 2.56.1, LC_ALL=C, TZ=UTC.
// Five commits: root -> second -> third -> merge, root -> feature -> merge.
// Annotated and lightweight tags cover root, second, third, and merge.
fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    let bytes = git_rust::utils::zlib_inflate(include_bytes!("fixtures/tag-ancestry.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    fs
}

fn check(args: &[&str], status: i32, expected: &str) {
    let fs = repo();
    let paths = ["alpha.txt", "feature.txt", ".git/HEAD", ".git/refs/heads/main", ".git/refs/tags/v1"];
    let before: Vec<_> = paths.iter().map(|path| fs.read(&format!("/repo/{path}"))).collect();
    let result = execute_git_cli(&fs, "/repo", args);
    assert_eq!(result.exit_code, status, "{args:?}: {}", result.stderr);
    assert_eq!(result.stdout, expected, "{args:?}");
    assert_eq!(result.stderr.is_empty(), status == 0, "{args:?}: {}", result.stderr);
    for (path, bytes) in paths.iter().zip(before) {
        assert_eq!(fs.read(&format!("/repo/{path}")), bytes, "mutated {path}");
    }
}

#[test]
fn merged() {
    check(&["tag", "--merged", "HEAD"], 0, "release\nv-café\nv0\nv1\nv10\nv2\n");
    check(&["tag", "--merged=feature"], 0, "v0\n");
    check(&["tag", "--merged"], 0, "release\nv-café\nv0\nv1\nv10\nv2\n");
    check(&["tag", "--merged", "v2"], 0, "v0\nv1\nv10\nv2\n");
    check(&["tag", "--merged=HEAD~1", "v*"], 0, "v0\nv1\nv10\nv2\n");
    check(&["tag", "--merged", "feature", "--merged", "HEAD~1"], 0, "v0\nv1\nv10\nv2\n");
}

#[test]
fn no_merged() {
    check(&["tag", "--no-merged", "HEAD~1"], 0, "release\nv-café\n");
    check(&["tag", "--no-merged=HEAD"], 0, "");
    check(&["tag", "--no-merged"], 0, "");
    check(&["tag", "--no-merged", "v1"], 0, "release\nv-café\nv10\nv2\n");
    check(&["tag", "--no-merged", "HEAD~1", "--no-merged", "feature"], 0, "release\nv-café\n");
}

#[test]
fn no_contains() {
    check(&["tag", "--no-contains=HEAD"], 0, "v0\nv1\nv10\nv2\n");
    check(&["tag", "--no-contains", "HEAD~1"], 0, "v0\nv1\n");
    check(&["tag", "--no-contains"], 0, "v0\nv1\nv10\nv2\n");
    check(&["tag", "--no-contains", "v1"], 0, "v0\n");
    check(&["tag", "--no-contains", "HEAD~1", "--no-contains", "feature"], 0, "v0\nv1\n");
}

#[test]
fn combined() {
    check(&["tag", "--merged", "HEAD", "--no-contains", "v1"], 0, "v0\n");
    check(&["tag", "--merged", "feature", "--contains", "HEAD~1"], 0, "");
    check(&["tag", "--contains", "feature", "--contains", "HEAD~1"], 0, "release\nv-café\nv10\nv2\n");
    check(&["tag", "--contains", "v0", "--no-contains", "HEAD", "--no-merged", "v1"], 0, "v10\nv2\n");
    check(&["tag", "--no-contains", "HEAD", "--points-at", "HEAD~1"], 0, "v10\nv2\n");
    check(&["tag", "-l", "--no-merged", "HEAD~1", "v*"], 0, "v-café\n");
}

#[test]
fn controls() {
    check(&["tag", "--contains", "HEAD~1"], 0, "release\nv-café\nv10\nv2\n");
    check(&["tag", "--contains=HEAD~1"], 0, "release\nv-café\nv10\nv2\n");
    check(&["tag", "--points-at", "HEAD"], 0, "release\nv-café\n");
    check(&["tag", "--points-at=HEAD"], 0, "release\nv-café\n");
    check(&["tag", "--contains", "v1"], 0, "release\nv-café\nv1\nv10\nv2\n");
}

#[test]
fn invalid() {
    check(&["tag", "--merged=absent"], 128, "");
    check(&["tag", "--no-merged", "absent"], 128, "");
    check(&["tag", "--no-contains=absent"], 129, "");
    check(&["tag", "--merged=absent", "missing*"], 128, "");
}
