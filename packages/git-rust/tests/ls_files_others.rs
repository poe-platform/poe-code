use git_rust::{MemoryFs, execute_git_cli};

fn git(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    assert_eq!(result.stderr, "", "{args:?}");
    result.stdout
}

fn repository() -> MemoryFs {
    let fs = MemoryFs::new();
    git(&fs, &["init", "-b", "main"]);
    fs.write_str("/repo/.gitignore", "*.ignored\ncache/\n");
    git(&fs, &["add", "."]);
    git(&fs, &["commit", "-m", "initial"]);
    for path in [
        "visible.txt",
        "sub/visible.txt",
        "note.ignored",
        "sub/note.ignored",
        "cache/item.txt",
    ] {
        fs.write_str(&format!("/repo/{path}"), "data\n");
    }
    fs.mkdir("/repo/empty").unwrap();
    fs
}

#[test]
fn others_includes_ignored_files_unless_standard_exclusions_are_requested() {
    let fs = repository();
    for option in ["-o", "--others"] {
        for (flags, separator) in [(vec![], "\n"), (vec!["-z"], "\0")] {
            let mut args = vec!["ls-files", option];
            args.extend(flags);
            assert_eq!(
                git(&fs, &args),
                format!(
                    "cache/item.txt{separator}note.ignored{separator}sub/note.ignored{separator}sub/visible.txt{separator}visible.txt{separator}"
                )
            );
            args.push("--exclude-standard");
            assert_eq!(
                git(&fs, &args),
                format!("sub/visible.txt{separator}visible.txt{separator}")
            );
        }
    }
}

#[test]
fn others_preserves_path_filters_and_excludes_indexed_ignored_files() {
    let fs = repository();
    git(&fs, &["add", "-f", "note.ignored"]);
    assert_eq!(git(&fs, &["ls-files", "-o", "--", "note.ignored"]), "");
    assert_eq!(
        git(&fs, &["ls-files", "-o", "-z", "--", "sub"]),
        "sub/note.ignored\0sub/visible.txt\0"
    );
    assert_eq!(
        git(
            &fs,
            &["ls-files", "-o", "--exclude-standard", "--", "cache"]
        ),
        ""
    );
}

#[test]
fn others_includes_unchanged_files_removed_from_the_index() {
    let fs = repository();
    git(&fs, &["rm", "--cached", ".gitignore"]);
    assert_eq!(
        git(&fs, &["ls-files", "-o", "--", ".gitignore"]),
        ".gitignore\n"
    );
}

#[test]
fn status_still_excludes_ignored_untracked_files() {
    let fs = repository();
    assert_eq!(
        git(&fs, &["status", "--porcelain", "-uall"]),
        "?? sub/visible.txt\n?? visible.txt\n"
    );
}

#[test]
fn others_combines_with_modified_and_deleted_in_path_order() {
    let fs = repository();
    fs.write_str("/repo/.gitignore", "*.ignored\ncache/\n# changed\n");
    assert_eq!(
        git(&fs, &["ls-files", "-o", "-m", "--exclude-standard"]),
        ".gitignore\nsub/visible.txt\nvisible.txt\n"
    );
    fs.unlink("/repo/.gitignore").unwrap();
    assert_eq!(
        git(&fs, &["ls-files", "-o", "-d", "--", ".gitignore", "cache"]),
        ".gitignore\ncache/item.txt\n"
    );
}
