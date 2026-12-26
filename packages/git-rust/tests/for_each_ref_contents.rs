use git_rust::{MemoryFs, execute_git_cli};
use std::io::Read;

// Repository and expected output recorded with native Git; no host Git in tests.
fn repo() -> MemoryFs {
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
    fs
}

#[test]
fn full_contents_and_subjects_preserve_annotation_and_record_newlines() {
    let fs = repo();
    let paths = [
        ".git/HEAD",
        ".git/refs/heads/main",
        ".git/refs/tags/v1",
        "alpha.txt",
    ];
    let before = paths.map(|path| fs.read(&format!("/repo/{path}")));
    for (args, expected) in [
        (
            vec!["for-each-ref", "refs/tags/v1", "--format=%(contents)%00"],
            "Version one\n\nDetails line one\nDetails line two\n\0\n",
        ),
        (
            vec![
                "for-each-ref",
                "refs/tags/v1",
                "--format=%(contents:subject)",
            ],
            "Version one\n",
        ),
        (
            vec!["tag", "-l", "v1", "--format=%(contents)%00"],
            "Version one\n\nDetails line one\nDetails line two\n\0\n",
        ),
        (
            vec!["for-each-ref", "refs/tags/v0", "--format=%(contents)%00"],
            "initial subject\n\0\n",
        ),
        (
            vec![
                "for-each-ref",
                "refs/heads/main",
                "--format=%(refname:short)%09%(contents)%0A%%",
            ],
            "main\tmerge subject\n\n%\n",
        ),
        (
            vec![
                "for-each-ref",
                "refs/tags/v1",
                "--format=%(objectname:short)|%(subject)",
            ],
            "c70b7a3|Version one\n",
        ),
    ] {
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        assert_eq!(result.stderr, "", "{args:?}");
        assert_eq!(result.stdout, expected, "{args:?}");
    }
    assert_eq!(paths.map(|path| fs.read(&format!("/repo/{path}"))), before);
}

#[test]
fn hexadecimal_separators_preserve_non_utf8_bytes() {
    let result = execute_git_cli(
        &repo(),
        "/repo",
        &[
            "for-each-ref",
            "refs/tags/v1",
            "--format=%(contents:subject)%ff%00",
        ],
    );
    assert_eq!(result.exit_code, 0);
    assert_eq!(result.stderr, "");
    assert_eq!(result.stdout_bytes.unwrap(), b"Version one\xff\0\n");
}
