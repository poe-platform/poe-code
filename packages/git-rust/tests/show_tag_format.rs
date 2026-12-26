use git_rust::{_write_object, MemoryFs, execute_git_cli};

const COMMIT: &str = "1d44b211b94a46986e71ab317ee3cd2a0c985c12";
const MESSAGE: &str = "Version one\n\nDetails line one\nDetails line two\n";
const IDENTITY: &str = "Audit User <audit@example.invalid>";
const DATE: &str = "Sat Jan 1 00:00:01 2000 +0000";

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "");
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init", "-b", "main"]);
    let commit = format!(
        "tree 84825162924c725d8e571ecdf7d2b7fdf3738a14\nparent 4e7386e3ea098b02ea094e946e455cd121e1bc59\nauthor {IDENTITY} 946684801 +0000\ncommitter {IDENTITY} 946684801 +0000\n\nsecond subject\n"
    );
    assert_eq!(
        _write_object(
            &fs,
            "/repo/.git",
            "commit",
            commit.as_bytes(),
            "content",
            None,
            false
        )
        .unwrap(),
        COMMIT
    );
    let tag = format!(
        "object {COMMIT}\ntype commit\ntag v1\ntagger {IDENTITY} 946684801 +0000\n\n{MESSAGE}"
    );
    let oid = _write_object(
        &fs,
        "/repo/.git",
        "tag",
        tag.as_bytes(),
        "content",
        None,
        false,
    )
    .unwrap();
    fs.write_str("/repo/.git/refs/tags/v1", &format!("{oid}\n"));
    fs.write_str("/repo/.git/refs/heads/main", &format!("{COMMIT}\n"));
    fs
}

#[test]
fn annotated_show_matches_recorded_native_pretty_formats() {
    // Recorded native Git output; the fixture objects retain their original IDs.
    let fs = repo();
    for (format, expected) in [
        (
            "%H|%s",
            format!("tag v1\nTagger: {IDENTITY}\n\n{MESSAGE}{COMMIT}|second subject\n"),
        ),
        (
            "oneline",
            format!("tag v1\n\n{MESSAGE}{COMMIT} second subject\n"),
        ),
        (
            "short",
            format!(
                "tag v1\nTagger: {IDENTITY}\n\n{MESSAGE}\ncommit {COMMIT}\nAuthor: {IDENTITY}\n\n    second subject\n"
            ),
        ),
        (
            "full",
            format!(
                "tag v1\nTagger: {IDENTITY}\n\n{MESSAGE}\ncommit {COMMIT}\nAuthor: {IDENTITY}\nCommit: {IDENTITY}\n\n    second subject\n"
            ),
        ),
        (
            "medium",
            format!(
                "tag v1\nTagger: {IDENTITY}\nDate:   {DATE}\n\n{MESSAGE}\ncommit {COMMIT}\nAuthor: {IDENTITY}\nDate:   {DATE}\n\n    second subject\n"
            ),
        ),
    ] {
        for option in ["--format", "--pretty"] {
            assert_eq!(
                ok(&fs, &["show", "--no-patch", option, format, "v1"]),
                expected,
                "{option}={format}"
            );
        }
    }
    assert_eq!(ok(&fs, &["rev-parse", "v1^{}"]), format!("{COMMIT}\n"));
}

#[test]
fn annotated_show_honors_custom_terminators_and_oneline_abbreviation() {
    let fs = repo();
    for (option, expected) in [
        (
            "--format=format:%H|%s",
            format!("tag v1\nTagger: {IDENTITY}\n\n{MESSAGE}{COMMIT}|second subject"),
        ),
        (
            "--format=tformat:%H|%s",
            format!("tag v1\nTagger: {IDENTITY}\n\n{MESSAGE}{COMMIT}|second subject\n"),
        ),
        (
            "--oneline",
            format!("tag v1\n\n{MESSAGE}1d44b21 second subject\n"),
        ),
    ] {
        assert_eq!(
            ok(&fs, &["show", "--no-patch", option, "v1"]),
            expected,
            "{option}"
        );
    }
}
