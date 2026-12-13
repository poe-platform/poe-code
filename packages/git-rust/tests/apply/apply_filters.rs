use git_rust::{MemoryFs, execute_git_cli, execute_git_cli_with_input};

const PATCH: &str = "diff --git a/invoice b/invoice\n--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\ndiff --git a/shipment b/shipment\n--- a/shipment\n+++ b/shipment\n@@ -1 +1 @@\n-queued\n+sent\n";

fn repo() -> MemoryFs {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str("/repo/invoice", "pending\n");
    fs.write_str("/repo/shipment", "queued\n");
    fs.write_str("/repo/update.patch", PATCH);
    fs
}

#[test]
fn apply_filters_select_paths_in_command_line_order() {
    for (flags, invoice, shipment) in [
        (vec![], "paid\n", "sent\n"),
        (vec!["--exclude=shipment"], "paid\n", "queued\n"),
        (vec!["--include=invoice"], "paid\n", "queued\n"),
        (vec!["--exclude", "shipment"], "paid\n", "queued\n"),
        (vec!["--include", "invoice"], "paid\n", "queued\n"),
        (vec!["--include=missing"], "pending\n", "queued\n"),
        (vec!["--exclude=*"], "pending\n", "queued\n"),
        (vec!["--include=inv?ic[e]"], "paid\n", "queued\n"),
        (
            vec!["--exclude=invoice", "--include=*"],
            "pending\n",
            "sent\n",
        ),
        (
            vec!["--include=invoice", "--exclude=*"],
            "paid\n",
            "queued\n",
        ),
        (
            vec!["--include=invoice", "--include=shipment"],
            "paid\n",
            "sent\n",
        ),
        (
            vec!["--exclude=invoice", "--exclude=shipment"],
            "pending\n",
            "queued\n",
        ),
    ] {
        let fs = repo();
        let mut args = vec!["apply", "update.patch"];
        args.extend(flags);
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), invoice, "{args:?}");
        assert_eq!(fs.read_str("/repo/shipment").unwrap(), shipment, "{args:?}");
    }
}

#[test]
fn stdin_filters_do_not_treat_the_pattern_as_a_patch_filename() {
    for flags in [vec!["--include", "invoice"], vec!["--exclude", "shipment"]] {
        let fs = repo();
        let mut args = vec!["apply"];
        args.extend(flags);
        let result = execute_git_cli_with_input(
            &fs,
            "/repo",
            &args,
            &git_rust::MockHttpServer::new(),
            PATCH.as_bytes(),
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), "paid\n");
        assert_eq!(fs.read_str("/repo/shipment").unwrap(), "queued\n");
    }
}

#[test]
fn excluded_files_are_not_checked_or_counted_in_statistics() {
    for flag in ["--check", "--stat"] {
        let fs = repo();
        fs.write_str("/repo/shipment", "local changes\n");
        let result = execute_git_cli(
            &fs,
            "/repo",
            &["apply", "--exclude=shipment", flag, "update.patch"],
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
        assert_eq!(fs.read_str("/repo/shipment").unwrap(), "local changes\n");
        if flag == "--stat" {
            assert_eq!(result.stdout, " invoice | 2\n");
        }
    }
}

#[test]
fn reverse_applies_only_selected_files() {
    let fs = repo();
    fs.write_str("/repo/invoice", "paid\n");
    let result = execute_git_cli(
        &fs,
        "/repo",
        &["apply", "-R", "--include=invoice", "update.patch"],
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
    assert_eq!(fs.read_str("/repo/shipment").unwrap(), "queued\n");
}

#[test]
fn excluded_creations_and_deletions_preserve_files() {
    let fs = repo();
    let patch = "diff --git a/invoice b/invoice\n--- a/invoice\n+++ /dev/null\n@@ -1 +0,0 @@\n-pending\ndiff --git a/receipt b/receipt\n--- /dev/null\n+++ b/receipt\n@@ -0,0 +1 @@\n+paid\n";
    for flags in [
        vec!["--exclude=invoice", "--exclude=receipt"],
        vec!["--include=missing"],
    ] {
        let mut args = vec!["apply"];
        args.extend(flags);
        let result = execute_git_cli_with_input(
            &fs,
            "/repo",
            &args,
            &git_rust::MockHttpServer::new(),
            patch.as_bytes(),
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
        assert!(!fs.exists("/repo/receipt"));
    }
}

#[test]
fn missing_pattern_is_rejected_without_modifying_files() {
    for flag in ["--include", "--exclude"] {
        let fs = repo();
        let result = execute_git_cli(&fs, "/repo", &["apply", "update.patch", flag]);
        assert_ne!(result.exit_code, 0);
        assert_eq!(fs.read_str("/repo/invoice").unwrap(), "pending\n");
        assert_eq!(fs.read_str("/repo/shipment").unwrap(), "queued\n");
    }
}
