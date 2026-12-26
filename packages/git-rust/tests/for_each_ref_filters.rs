use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and expected outputs recorded with Git 2.56.1, LC_ALL=C, TZ=UTC.
// Five commits: root -> second -> third -> merge, root -> feature -> merge.
// Annotated and lightweight tags cover root, second, third, and merge.
fn repo() -> MemoryFs {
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

fn check(options: &[&str], status: i32, stdout: &str, stderr: &str) {
    let fs = repo();
    let paths = [
        "alpha.txt",
        "feature.txt",
        ".git/HEAD",
        ".git/refs/heads/main",
        ".git/refs/tags/v1",
    ];
    let before = paths.map(|path| fs.read(&format!("/repo/{path}")));
    let mut args = vec!["for-each-ref", "--format=%(refname:short)"];
    args.extend_from_slice(options);
    let result = execute_git_cli(&fs, "/repo", &args);
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (status, stdout, stderr),
        "{args:?}"
    );
    assert_eq!(paths.map(|path| fs.read(&format!("/repo/{path}"))), before);
}

#[test]
fn points_at() {
    check(&["--points-at=HEAD"], 0, "main\nrelease\nv-café\n", "");
    check(&["--points-at", "v1"], 0, "v1\n", "");
    check(
        &["--points-at=HEAD~1", "--points-at=feature"],
        0,
        "feature\nv10\nv2\n",
        "",
    );
    check(&["--points-at=HEAD^{tree}"], 0, "", "");
}

#[test]
fn contains() {
    check(
        &["--contains=HEAD~1"],
        0,
        "main\nrelease\nv-café\nv10\nv2\n",
        "",
    );
    check(&["--contains"], 0, "main\nrelease\nv-café\n", "");
    check(
        &["--contains", "v1"],
        0,
        "main\nrelease\nv-café\nv1\nv10\nv2\n",
        "",
    );
    check(
        &["--contains=feature", "--contains=HEAD~1"],
        0,
        "feature\nmain\nrelease\nv-café\nv10\nv2\n",
        "",
    );
}

#[test]
fn no_contains() {
    check(&["--no-contains=HEAD~1"], 0, "feature\nv0\nv1\n", "");
    check(&["--no-contains"], 0, "feature\nv0\nv1\nv10\nv2\n", "");
    check(
        &["--no-contains=feature", "--no-contains=HEAD~1"],
        0,
        "v0\nv1\n",
        "",
    );
}

#[test]
fn merged() {
    check(&["--merged=HEAD~1"], 0, "v0\nv1\nv10\nv2\n", "");
    check(
        &["--merged"],
        0,
        "feature\nmain\nrelease\nv-café\nv0\nv1\nv10\nv2\n",
        "",
    );
    check(&["--merged", "v1"], 0, "v0\nv1\n", "");
    check(
        &["--merged=feature", "--merged=HEAD~1"],
        0,
        "feature\nv0\nv1\nv10\nv2\n",
        "",
    );
}

#[test]
fn no_merged() {
    check(
        &["--no-merged=HEAD~1"],
        0,
        "feature\nmain\nrelease\nv-café\n",
        "",
    );
    check(&["--no-merged"], 0, "", "");
    check(
        &["--no-merged=feature", "--no-merged=HEAD~1"],
        0,
        "main\nrelease\nv-café\n",
        "",
    );
}

#[test]
fn combined() {
    check(&["--merged=feature", "--contains=HEAD~1"], 0, "", "");
    check(
        &["--contains=v0", "--no-contains=HEAD", "--no-merged=v1"],
        0,
        "feature\nv10\nv2\n",
        "",
    );
    check(
        &[
            "--contains=HEAD~1",
            "--sort=-refname",
            "--count=2",
            "refs/tags/v*",
        ],
        0,
        "v2\nv10\n",
        "",
    );
}

#[test]
fn controls() {
    check(&["--count=2"], 0, "feature\nmain\n", "");
    check(
        &["--merged=HEAD"],
        0,
        "feature\nmain\nrelease\nv-café\nv0\nv1\nv10\nv2\n",
        "",
    );
    check(
        &["--points-at=HEAD", "--count=0"],
        0,
        "main\nrelease\nv-café\n",
        "",
    );
}

#[test]
fn invalid() {
    check(
        &["--points-at"],
        129,
        "",
        "error: option `points-at' requires a value\n",
    );
    check(
        &["--points-at=absent"],
        129,
        "",
        "error: malformed object name 'absent'\n",
    );
    check(
        &["--contains=absent"],
        129,
        "",
        "error: malformed object name absent\n",
    );
    check(
        &["--no-contains=absent"],
        129,
        "",
        "error: malformed object name absent\n",
    );
    check(
        &["--merged=absent"],
        128,
        "",
        "fatal: malformed object name absent\n",
    );
    check(
        &["--no-merged=absent"],
        128,
        "",
        "fatal: malformed object name absent\n",
    );
}
