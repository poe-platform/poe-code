use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    git(&fs, &["config", "user.name", "Audit"]);
    git(&fs, &["config", "user.email", "audit@example.invalid"]);
    git(
        &fs,
        &[
            "commit",
            "--allow-empty",
            "-q",
            "-m",
            "initial subject\n\nCommit details\nLast commit line",
        ],
    );
    git(&fs, &["tag", "light"]);
    git(
        &fs,
        &[
            "tag",
            "-a",
            "v1",
            "-m",
            "Version one\n\nDetails line one\nDetails line two",
        ],
    );
    fs
}

// Recorded with native Git 2.56.1 (LC_ALL=C, TZ=UTC). No native Git is
// required at test time; both tag kinds use the in-memory repository above.
#[test]
fn ordinary_and_one_line_controls() {
    let fs = repo();
    assert_eq!(git(&fs, &["tag"]), "light\nv1\n");
    assert_eq!(git(&fs, &["tag", "--list"]), "light\nv1\n");
    for flag in ["-n", "-n1"] {
        assert_eq!(
            git(&fs, &["tag", flag]),
            "light           initial subject\nv1              Version one\n"
        );
        assert_eq!(
            git(&fs, &["tag", flag, "light"]),
            "light           initial subject\n"
        );
    }
}

#[test]
fn zero_lists_names_and_preserves_patterns() {
    let fs = repo();
    assert_eq!(git(&fs, &["tag", "-n0"]), "light\nv1\n");
    assert_eq!(git(&fs, &["tag", "-n0", "v1"]), "v1\n");
}

#[test]
fn blank_lines_count_and_are_indented() {
    let fs = repo();
    assert_eq!(
        git(&fs, &["tag", "-n2", "v1"]),
        "v1              Version one\n    \n"
    );
    assert_eq!(
        git(&fs, &["tag", "-n3"]),
        "light           initial subject\n    \n    Commit details\nv1              Version one\n    \n    Details line one\n"
    );
}

#[test]
fn count_exceeding_message_stops_at_last_line() {
    let fs = repo();
    assert_eq!(
        git(&fs, &["tag", "-n5"]),
        "light           initial subject\n    \n    Commit details\n    Last commit line\nv1              Version one\n    \n    Details line one\n    Details line two\n"
    );
}

#[test]
fn last_count_wins() {
    let fs = repo();
    assert_eq!(
        git(&fs, &["tag", "-n3", "-n1", "light"]),
        "light           initial subject\n"
    );
    assert_eq!(git(&fs, &["tag", "-n1", "-n0"]), "light\nv1\n");
}
