use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and outputs recorded with native Git, LC_ALL=C, TZ=UTC.
// Tests use the existing five-commit fixture without invoking host Git.
fn check(args: &[&str], status: i32, stdout: &str, stderr: &str) {
    let fs = MemoryFs::new();
    let bytes = git_rust::utils::zlib_inflate(include_bytes!("fixtures/tag-ancestry.tar.zlib")).unwrap();
    for entry in tar::Archive::new(bytes.as_slice()).entries().unwrap() {
        let mut entry = entry.unwrap();
        let path = format!("/repo/{}", entry.path().unwrap().display());
        let mut contents = Vec::new();
        entry.read_to_end(&mut contents).unwrap();
        fs.write(&path, &contents);
    }
    let paths = ["alpha.txt", ".git/HEAD", ".git/refs/heads/main", ".git/refs/tags/release", ".git/refs/tags/v2"];
    let before = paths.map(|path| fs.read(&format!("/repo/{path}")));
    let result = execute_git_cli(&fs, "/repo", &[&["describe"], args].concat());
    assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (status, stdout, stderr), "{args:?}");
    assert_eq!(paths.map(|path| fs.read(&format!("/repo/{path}"))), before);
}

#[test]
fn match_filters_before_tag_selection_and_consumes_its_argument() {
    for args in [
        vec!["--tags", "--match", "v[0-9]*", "HEAD"],
        vec!["--tags", "--match=v[0-9]*", "HEAD"],
        vec!["--tags", "--match", "v[0-9]*"],
        vec!["--tags", "HEAD", "--match", "v[0-9]*"],
        vec!["--match", "v[0-9]*", "HEAD"],
    ] {
        check(&args, 0, "v2-2-g8b5b75e\n", "");
    }
}

#[test]
fn exclude_removes_exact_tag_before_selection() {
    for args in [
        vec!["--tags", "--exclude", "release", "HEAD"],
        vec!["--tags", "--exclude=release", "HEAD"],
        vec!["--tags", "--exclude", "release"],
    ] {
        check(&args, 0, "v-café\n", "");
    }
    check(&["--exclude=release", "HEAD"], 0, "v2-2-g8b5b75e\n", "");
}

#[test]
fn no_candidates_and_always_fallback() {
    for args in [
        vec!["--tags", "--match", "missing*"],
        vec!["--tags", "--match=missing*", "HEAD"],
        vec!["--tags", "--exclude", "*"],
        vec!["--tags", "--exclude=*", "HEAD"],
        vec!["--tags", "--match", "v1", "--exclude", "v1", "--exact-match", "v1"],
    ] {
        check(&args, 128, "", "fatal: No names found, cannot describe anything.\n");
    }
    check(&["--tags", "--match", "missing*", "--always"], 0, "8b5b75e\n", "");
}

#[test]
fn repeated_filters_and_resets() {
    check(&["--tags", "--match", "v[0-9]*", "--match", "release"], 0, "release\n", "");
    check(&["--tags", "--match", "v*", "--exclude", "v-*", "--exclude=v10"], 0, "v2-2-g8b5b75e\n", "");
    check(&["--tags", "--match", "v[0-9]*", "--no-match"], 0, "release\n", "");
    check(&["--tags", "--exclude", "*", "--no-exclude"], 0, "release\n", "");
}

#[test]
fn unfiltered_and_exact_match_controls() {
    check(&["--tags", "HEAD"], 0, "release\n", "");
    check(&[], 0, "release\n", "");
    check(&["--tags", "--match", "v1", "--exact-match", "v1"], 0, "v1\n", "");
}
