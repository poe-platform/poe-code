use git_rust::{execute_git_cli, MemoryFs};
use std::io::Read;

// Repository and results recorded with Git 2.56.1, LC_ALL=C, TZ=UTC.
fn check(args: &[&str], status: i32, expected: &str) {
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
    let result = execute_git_cli(&fs, "/repo", args);
    assert_eq!(result.exit_code, status, "{args:?}: {}", result.stderr);
    assert_eq!(result.stdout, expected, "{args:?}");
    assert_eq!(
        result.stderr.is_empty(),
        status == 0,
        "{args:?}: {}",
        result.stderr
    );
}

#[test]
fn exact_tag_keeps_long_suffix() {
    check(
        &["describe", "--tags", "--long", "HEAD"],
        0,
        "release-0-g8b5b75e\n",
    );
    check(&["describe", "--long", "HEAD"], 0, "release-0-g8b5b75e\n");
    check(
        &["describe", "--tags", "--long", "v0"],
        0,
        "v0-0-g4e7386e\n",
    );
}

#[test]
fn exact_tag_long_suffix_uses_explicit_abbreviation() {
    check(
        &["describe", "--tags", "--long", "--abbrev=10", "HEAD"],
        0,
        "release-0-g8b5b75e5d7\n",
    );
}

#[test]
fn exact_match_keeps_long_suffix() {
    check(
        &["describe", "--tags", "--long", "--exact-match", "HEAD"],
        0,
        "release-0-g8b5b75e\n",
    );
    check(
        &[
            "describe",
            "--tags",
            "--long",
            "--exact-match",
            "--abbrev=10",
            "HEAD",
        ],
        0,
        "release-0-g8b5b75e5d7\n",
    );
}

#[test]
fn bare_exact_tags_and_nonexact_matches_are_unchanged() {
    check(&["describe", "--tags", "HEAD"], 0, "release\n");
    check(
        &["describe", "--tags", "--exact-match", "--abbrev=10", "HEAD"],
        0,
        "release\n",
    );
    check(&["describe", "--tags", "feature"], 0, "v0-1-g0ac9901\n");
    check(
        &["describe", "--tags", "--long", "feature"],
        0,
        "v0-1-g0ac9901\n",
    );
    check(
        &["describe", "--tags", "--long", "--exact-match", "feature"],
        128,
        "",
    );
}
