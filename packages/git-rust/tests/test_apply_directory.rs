use git_rust::{MemoryFs, execute_git_cli};

const PATCH: &str =
    "diff --git a/invoice b/invoice\n--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\n";

#[test]
fn directory_targets_only_the_regional_invoice() {
    for directory in [
        vec!["--directory=regional"],
        vec!["--directory", "regional"],
    ] {
        for mode in ["--apply", "--reverse", "--check", "--numstat"] {
            let fs = MemoryFs::new();
            execute_git_cli(&fs, "/repo", &["init"]);
            let before = if mode == "--reverse" {
                "paid\n"
            } else {
                "pending\n"
            };
            fs.write_str("/repo/invoice", before);
            fs.write_str("/repo/regional/invoice", before);
            fs.write_str("/repo/update.patch", PATCH);
            let mut args = vec!["apply", mode];
            args.extend_from_slice(&directory);
            args.push("update.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
            assert_eq!(
                fs.read_str("/repo/invoice").as_deref(),
                Some(before),
                "{args:?}"
            );
            let after = match mode {
                "--apply" => "paid\n",
                "--reverse" => "pending\n",
                _ => before,
            };
            assert_eq!(
                fs.read_str("/repo/regional/invoice").as_deref(),
                Some(after),
                "{args:?}"
            );
            if mode == "--numstat" {
                assert_eq!(result.stdout, "1\t1\tregional/invoice\n");
            }
        }
    }
}

#[test]
fn directory_check_reads_the_prefixed_file() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    fs.write_str("/repo/invoice", "pending\n");
    fs.write_str("/repo/regional/invoice", "different\n");
    fs.write_str("/repo/update.patch", PATCH);
    let result = execute_git_cli(
        &fs,
        "/repo",
        &["apply", "--directory=regional", "--check", "update.patch"],
    );
    assert_ne!(result.exit_code, 0);
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
    assert_eq!(
        fs.read_str("/repo/regional/invoice").as_deref(),
        Some("different\n")
    );
}

#[test]
fn directory_prefix_preserves_creation_and_deletion() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    fs.write_str("/repo/invoice", "pending\n");
    fs.write_str("/repo/regional/invoice", "pending\n");
    fs.write_str("/repo/update.patch", "diff --git a/invoice b/invoice\n--- a/invoice\n+++ /dev/null\n@@ -1 +0,0 @@\n-pending\ndiff --git a/receipt b/receipt\n--- /dev/null\n+++ b/receipt\n@@ -0,0 +1 @@\n+paid\n");
    for reverse in [false, true] {
        let result = execute_git_cli(
            &fs,
            "/repo",
            &[
                "apply",
                "--directory=regional",
                if reverse { "--reverse" } else { "--apply" },
                "update.patch",
            ],
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
        assert!(!fs.exists("/repo/receipt"));
        assert_eq!(
            fs.read_str("/repo/regional/invoice").as_deref(),
            if reverse { Some("pending\n") } else { None }
        );
        assert_eq!(
            fs.read_str("/repo/regional/receipt").as_deref(),
            if reverse { None } else { Some("paid\n") }
        );
    }
}
