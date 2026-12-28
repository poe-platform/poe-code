use git_rust::{MemoryFs, execute_git_cli};

fn ok(fs: &MemoryFs, args: &[&str]) -> String {
    let result = execute_git_cli(fs, "/repo", args);
    assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
    result.stdout
}

fn changed_repo() -> MemoryFs {
    let fs = MemoryFs::new();
    ok(&fs, &["init"]);
    ok(&fs, &["config", "user.name", "Test"]);
    ok(&fs, &["config", "user.email", "test@example.com"]);
    for path in ["a.txt", "b.md", "sub/c.txt", "sub/d.md"] {
        fs.write_str(&format!("/repo/{path}"), "old\n");
    }
    ok(&fs, &["add", "."]);
    ok(&fs, &["commit", "-m", "base"]);
    for path in ["a.txt", "b.md", "sub/c.txt", "sub/d.md"] {
        fs.write_str(&format!("/repo/{path}"), "new\n");
    }
    fs
}

#[test]
fn diff_pathspecs_select_native_paths_and_exit_codes() {
    let fs = changed_repo();
    // Recorded native Git results; no host Git subprocess is needed.
    let cases: &[(&[&str], &[&str])] = &[
        (&["a.txt"], &["a.txt"]),
        (&["sub"], &["sub/c.txt", "sub/d.md"]),
        (&["*.txt"], &["a.txt", "sub/c.txt"]),
        (&["sub/*.txt"], &["sub/c.txt"]),
        (&["**/*.txt"], &["sub/c.txt"]),
        (&[":(glob)*.txt"], &["a.txt"]),
        (&[":(glob)**/*.txt"], &["a.txt", "sub/c.txt"]),
        (&[":(literal)a.txt"], &["a.txt"]),
        (&[":(exclude)a.txt"], &["b.md", "sub/c.txt", "sub/d.md"]),
        (&["*.txt", ":(exclude)sub"], &["a.txt"]),
        (&[":(exclude)sub", "*.txt"], &["a.txt"]),
        (&[":(exclude)*.txt"], &["b.md", "sub/d.md"]),
        (&["missing*"], &[]),
        (&[":(literal)*.txt"], &[]),
    ];
    for comparison in [
        vec![],
        vec!["--cached"],
        vec!["HEAD"],
        vec!["HEAD", "HEAD~"],
    ] {
        if comparison == ["--cached"] {
            ok(&fs, &["add", "."]);
        } else if comparison == ["HEAD", "HEAD~"] {
            ok(&fs, &["commit", "-m", "changed"]);
        }
        for (paths, selected) in cases {
            for mode in ["--name-only", "--quiet", "--exit-code"] {
                let mut args = vec!["diff"];
                args.extend(&comparison);
                // Reverse the commit comparison to keep the recorded old -> new patch.
                if comparison.len() == 2 {
                    args.push("-R");
                }
                args.extend([mode, "--"]);
                args.extend(*paths);
                let result = execute_git_cli(&fs, "/repo", &args);
                let expected = match mode {
                    "--quiet" => String::new(),
                    "--name-only" => selected.iter().map(|p| format!("{p}\n")).collect(),
                    _ => selected.iter().map(|p| format!(
                        "diff --git a/{p} b/{p}\nindex 3367afd..3e75765 100644\n--- a/{p}\n+++ b/{p}\n@@ -1 +1 @@\n-old\n+new\n"
                    )).collect(),
                };
                assert_eq!(result.stderr, "", "{args:?}");
                assert_eq!(result.stdout, expected, "{args:?}");
                assert_eq!(
                    result.exit_code,
                    i32::from(mode != "--name-only" && !selected.is_empty()),
                    "{args:?}"
                );
            }
        }
    }
}

#[test]
fn diff_magic_is_relative_to_cwd_unless_top_is_requested() {
    let fs = changed_repo();
    for (path, expected) in [
        ("*.txt", "sub/c.txt\n"),
        (":(glob)*.txt", "sub/c.txt\n"),
        (":(literal)c.txt", "sub/c.txt\n"),
        (":(top,glob)*.txt", "a.txt\n"),
        (":/a.txt", "a.txt\n"),
    ] {
        let result = execute_git_cli(&fs, "/repo/sub", &["diff", "--name-only", "--", path]);
        assert_eq!(result.exit_code, 0, "{path}: {}", result.stderr);
        assert_eq!(result.stdout, expected, "{path}");
    }
}

#[test]
fn diff_rejects_unsupported_or_incompatible_magic() {
    let fs = changed_repo();
    for path in [":(glob,literal)*.txt", ":(unknown)*.txt"] {
        let result = execute_git_cli(&fs, "/repo", &["diff", "--quiet", "--", path]);
        assert_eq!(result.exit_code, 128, "{path}");
        assert!(!result.stderr.is_empty(), "{path}");
    }
}

#[test]
fn literal_paths_with_unclosed_brackets_still_match() {
    let fs = changed_repo();
    fs.write_str("/repo/bracket[.txt", "old\n");
    ok(&fs, &["add", "."]);
    fs.write_str("/repo/bracket[.txt", "new\n");
    assert_eq!(
        ok(&fs, &["diff", "--name-only", "--", "bracket[.txt"]),
        "bracket[.txt\n"
    );
}
