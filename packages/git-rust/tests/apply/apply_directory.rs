use git_rust::{MemoryFs, MockHttpServer, execute_git_cli, execute_git_cli_with_input};

const PATCH: &str =
    "diff --git a/invoice b/invoice\n--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\n";

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str("/repo/invoice", "pending\n");
    fs.write_str("/repo/regional/invoice", "pending\n");
    fs.write_str("/repo/update.patch", PATCH);
    fs
}

#[test]
fn directory_targets_only_the_regional_invoice() {
    for flags in [
        vec!["--directory=regional"],
        vec!["--directory", "regional"],
        vec!["--directory=regional/"],
        vec!["--directory=other", "--directory=regional"],
        vec!["--directory=regional/../regional"],
    ] {
        for stdin in [false, true] {
            let fs = repo();
            let mut args = vec!["apply"];
            args.extend_from_slice(&flags);
            if !stdin {
                args.push("update.patch");
            }
            let result = execute_git_cli_with_input(
                &fs,
                "/repo",
                &args,
                &MockHttpServer::new(),
                PATCH.as_bytes(),
            );
            assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
            assert_eq!(
                fs.read_str("/repo/invoice").unwrap(),
                "pending\n",
                "{args:?}"
            );
            assert_eq!(
                fs.read_str("/repo/regional/invoice").unwrap(),
                "paid\n",
                "{args:?}"
            );
        }
    }
}

#[test]
fn check_reverse_and_stat_use_the_prefixed_path() {
    let fs = repo();
    fs.write_str("/repo/invoice", "unrelated root contents\n");
    for flag in ["--check", "--stat"] {
        let result = execute_git_cli(
            &fs,
            "/repo",
            &["apply", "--directory=regional", flag, "update.patch"],
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_str("/repo/regional/invoice").unwrap(), "pending\n");
        if flag == "--stat" {
            assert_eq!(result.stdout, " regional/invoice | 2\n");
        }
    }
    fs.write_str("/repo/regional/invoice", "paid\n");
    let result = execute_git_cli(
        &fs,
        "/repo",
        &["apply", "--directory=regional", "-R", "update.patch"],
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_str("/repo/regional/invoice").unwrap(), "pending\n");
    assert_eq!(
        fs.read_str("/repo/invoice").unwrap(),
        "unrelated root contents\n"
    );
}

#[test]
fn directory_applies_to_creations_and_deletions() {
    let fs = repo();
    let patch = "diff --git a/invoice b/invoice\n--- a/invoice\n+++ /dev/null\n@@ -1 +0,0 @@\n-pending\ndiff --git a/receipt b/receipt\n--- /dev/null\n+++ b/receipt\n@@ -0,0 +1 @@\n+paid\n";
    for reverse in [false, true] {
        let mut args = vec!["apply", "--directory=regional"];
        if reverse {
            args.push("-R");
        }
        let result = execute_git_cli_with_input(
            &fs,
            "/repo",
            &args,
            &MockHttpServer::new(),
            patch.as_bytes(),
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.exists("/repo/regional/invoice"), reverse);
        assert_eq!(fs.exists("/repo/regional/receipt"), !reverse);
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
        assert!(!fs.exists("/repo/receipt"));
    }
}

#[test]
fn filters_match_the_prefixed_path() {
    for (filter, expected) in [
        ("--include=regional/invoice", "paid\n"),
        ("--include=invoice", "pending\n"),
        ("--exclude=regional/*", "pending\n"),
    ] {
        let fs = repo();
        let result = execute_git_cli(
            &fs,
            "/repo",
            &["apply", "--directory=regional", filter, "update.patch"],
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_str("/repo/regional/invoice").unwrap(), expected);
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
    }
}

#[test]
fn missing_or_escaping_directory_does_not_modify_files() {
    for flags in [
        vec!["--directory"],
        vec!["--directory=../repo"],
        vec!["--directory=/repo/regional"],
    ] {
        let fs = repo();
        let mut args = vec!["apply", "update.patch"];
        args.extend(flags);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_ne!(result.exit_code, 0, "{args:?}");
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
        assert_eq!(fs.read_str("/repo/regional/invoice").unwrap(), "pending\n");
    }
}
