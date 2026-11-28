use git_rust::{MemoryFs, execute_git_cli};

fn check_patch(before: &str, after: &str, hunk: &str) {
    for option in ["--verbose", "--index", "--cached"] {
        for reverse in [false, true] {
            let fs = MemoryFs::new();
            execute_git_cli(&fs, "/repo", &["init"]);
            let (before, after) = if reverse {
                (after, before)
            } else {
                (before, after)
            };
            fs.write_str("/repo/ledger", before);
            execute_git_cli(&fs, "/repo", &["add", "ledger"]);
            fs.write_str(
                "/repo/delta.patch",
                &format!("--- a/ledger\n+++ b/ledger\n{hunk}"),
            );
            let mut args = vec!["apply", option];
            if reverse {
                args.push("--reverse");
            }
            args.push("delta.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
            assert_eq!(
                fs.read_str("/repo/ledger").unwrap(),
                if option == "--cached" { before } else { after },
                "{args:?}"
            );
            if option != "--verbose" {
                assert_eq!(
                    execute_git_cli(&fs, "/repo", &["show", ":ledger"]).stdout,
                    after,
                    "{args:?}"
                );
            }
        }
    }
}

#[test]
fn preserves_crlf_and_mixed_line_endings() {
    check_patch(
        "a\r\nb\r\n",
        "a\r\nc\r\n",
        "@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\r\n",
    );
    check_patch("a\r\nb\nc\r\n", "a\r\nB\nc\r\n", "@@ -2 +2 @@\n-b\n+B\n");
    check_patch("a\nb\n", "a\nc\n", "@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
}

#[test]
fn preserves_missing_final_newline_and_honors_markers() {
    check_patch(
        "b",
        "c",
        "@@ -1 +1 @@\n-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n",
    );
    check_patch(
        "b",
        "c\n",
        "@@ -1 +1 @@\n-b\n\\ No newline at end of file\n+c\n",
    );
    check_patch(
        "a\nb",
        "A\nb",
        "@@ -1,2 +1,2 @@\n-a\n+A\n b\n\\ No newline at end of file\n",
    );
    check_patch("a\nb", "A\nb", "@@ -1 +1 @@\n-a\n+A\n");
}

#[test]
fn mismatching_line_endings_are_rejected_without_rewriting_file() {
    for before in ["a\r\nb\r\n", "a\nb"] {
        let fs = MemoryFs::new();
        execute_git_cli(&fs, "/repo", &["init"]);
        fs.write_str("/repo/ledger", before);
        fs.write_str("/repo/delta.patch", "diff --git a/ledger b/ledger\nindex c30dea8..06c9c76 100644\n--- a/ledger\n+++ b/ledger\n@@ -1,2 +1,2 @@\n a\n-b\n+c\n");
        let result = execute_git_cli(&fs, "/repo", &["apply", "delta.patch"]);
        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read_str("/repo/ledger").unwrap(), before);
    }
}
