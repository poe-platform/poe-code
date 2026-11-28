use git_rust::{MemoryFs, execute_git_cli};

const PATCH: &str = "diff --git a/invoice b/invoice\n--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\ndiff --git a/shipment b/shipment\n--- a/shipment\n+++ b/shipment\n@@ -1 +1 @@\n-queued\n+sent\n";

#[test]
fn filters_prevent_creation_and_deletion() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    fs.write_str("/repo/shipment", "queued\n");
    fs.write_str("/repo/update.patch", "diff --git a/shipment b/shipment\n--- a/shipment\n+++ /dev/null\n@@ -1 +0,0 @@\n-queued\ndiff --git a/receipt b/receipt\n--- /dev/null\n+++ b/receipt\n@@ -0,0 +1 @@\n+paid\n");
    let result = execute_git_cli(
        &fs,
        "/repo",
        &[
            "apply",
            "--exclude=shipment",
            "--exclude=receipt",
            "update.patch",
        ],
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("queued\n"));
    assert!(!fs.exists("/repo/receipt"));
}

#[test]
fn filters_select_paths_in_argument_order() {
    for (filters, invoice, shipment) in [
        (vec![], true, true),
        (vec!["--exclude=shipment"], true, false),
        (vec!["--exclude", "shipment"], true, false),
        (vec!["--include=invoice"], true, false),
        (vec!["--include", "invoice"], true, false),
        (vec!["--include=missing"], false, false),
        (vec!["--exclude=missing"], true, true),
        (vec!["--exclude=*", "--include=invoice"], false, false),
        (vec!["--include=inv?ice", "--exclude=*"], true, false),
        (
            vec!["--include=invoice", "--include=ship[mt]ent"],
            true,
            true,
        ),
    ] {
        for mode in ["--apply", "--reverse", "--check", "--numstat"] {
            let fs = MemoryFs::new();
            execute_git_cli(&fs, "/repo", &["init"]);
            let before_invoice = if mode == "--reverse" {
                "paid\n"
            } else {
                "pending\n"
            };
            let before_shipment = if mode == "--reverse" {
                "sent\n"
            } else {
                "queued\n"
            };
            fs.write_str("/repo/invoice", before_invoice);
            fs.write_str("/repo/shipment", before_shipment);
            fs.write_str("/repo/update.patch", PATCH);
            let mut args = vec!["apply", mode];
            args.extend_from_slice(&filters);
            args.push("update.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}: {}", result.stderr);
            let writes = mode == "--apply" || mode == "--reverse";
            assert_eq!(
                fs.read_str("/repo/invoice").as_deref(),
                Some(if writes && invoice {
                    if mode == "--reverse" {
                        "pending\n"
                    } else {
                        "paid\n"
                    }
                } else {
                    before_invoice
                }),
                "{args:?}"
            );
            assert_eq!(
                fs.read_str("/repo/shipment").as_deref(),
                Some(if writes && shipment {
                    if mode == "--reverse" {
                        "queued\n"
                    } else {
                        "sent\n"
                    }
                } else {
                    before_shipment
                }),
                "{args:?}"
            );
            if mode == "--numstat" {
                assert_eq!(
                    result.stdout,
                    format!(
                        "{}{}",
                        if invoice { "1\t1\tinvoice\n" } else { "" },
                        if shipment { "1\t1\tshipment\n" } else { "" }
                    )
                );
            }
        }
    }
}

#[test]
fn excluded_paths_are_not_validated_after_directory_prefixing() {
    let fs = MemoryFs::new();
    execute_git_cli(&fs, "/repo", &["init"]);
    fs.write_str("/repo/regional/invoice", "pending\n");
    fs.write_str("/repo/regional/shipment", "different\n");
    fs.write_str("/repo/update.patch", PATCH);
    for mode in ["--check", "--apply"] {
        let result = execute_git_cli(
            &fs,
            "/repo",
            &[
                "apply",
                mode,
                "--directory=regional",
                "--exclude=regional/ship*",
                "update.patch",
            ],
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            fs.read_str("/repo/regional/shipment").as_deref(),
            Some("different\n")
        );
    }
    assert_eq!(
        fs.read_str("/repo/regional/invoice").as_deref(),
        Some("paid\n")
    );
}
