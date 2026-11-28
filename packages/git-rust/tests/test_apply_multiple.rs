use git_rust::{MemoryFs, MockHttpServer, execute_git_cli, execute_git_cli_with_input};

const INVOICE: &str =
    "diff --git a/invoice b/invoice\n--- a/invoice\n+++ b/invoice\n@@ -1 +1 @@\n-pending\n+paid\n";
const SHIPMENT: &str = "diff --git a/shipment b/shipment\n--- a/shipment\n+++ b/shipment\n@@ -1 +1 @@\n-queued\n+sent\n";

fn setup() -> MemoryFs {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str("/repo/invoice", "pending\n");
    fs.write_str("/repo/shipment", "queued\n");
    fs.write_str("/repo/invoice.patch", INVOICE);
    fs.write_str("/repo/shipment.patch", SHIPMENT);
    fs
}

#[test]
fn applies_every_patch_in_order() {
    let fs = setup();
    fs.write_str(
        "/repo/receipt.patch",
        &INVOICE
            .replace("-pending", "-paid")
            .replace("+paid", "+receipted"),
    );
    let result = execute_git_cli(
        &fs,
        "/repo",
        &["apply", "invoice.patch", "shipment.patch", "receipt.patch"],
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("receipted\n"));
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("sent\n"));
}

#[test]
fn stops_at_missing_or_invalid_patch_preserving_earlier_changes() {
    for (patch, code) in [("missing.patch", 128), ("bad.patch", 1)] {
        for first in [true, false] {
            let fs = setup();
            fs.write_str("/repo/bad.patch", &INVOICE.replace("-pending", "-wrong"));
            let args = if first {
                vec!["apply", patch, "invoice.patch", "shipment.patch"]
            } else {
                vec!["apply", "invoice.patch", patch, "shipment.patch"]
            };
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, code, "{args:?}: {}", result.stderr);
            assert!(!result.stderr.is_empty());
            assert_eq!(
                fs.read_str("/repo/invoice").as_deref(),
                Some(if first { "pending\n" } else { "paid\n" })
            );
            assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("queued\n"));
        }
    }
}

#[test]
fn stdin_operands_are_processed_in_order() {
    for args in [
        vec!["apply", "-", "shipment.patch"],
        vec!["apply", "shipment.patch", "-"],
    ] {
        let fs = setup();
        let result = execute_git_cli_with_input(
            &fs,
            "/repo",
            &args,
            &MockHttpServer::new(),
            INVOICE.as_bytes(),
        );
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("paid\n"));
        assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("sent\n"));
    }
}

#[test]
fn reporting_keeps_output_from_every_patch_even_before_a_read_error() {
    for missing in [false, true] {
        let fs = setup();
        let mut args = vec!["apply", "--numstat", "invoice.patch", "shipment.patch"];
        if missing {
            args.push("missing.patch");
        }
        let result = execute_git_cli(&fs, "/repo", &args);
        assert_eq!(result.exit_code, if missing { 128 } else { 0 });
        assert_eq!(result.stdout, "1\t1\tinvoice\n1\t1\tshipment\n");
        assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
        assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("queued\n"));
    }
}

#[test]
fn directory_value_is_not_a_patch_operand() {
    let fs = setup();
    fs.write_str("/repo/regional/invoice", "pending\n");
    fs.write_str("/repo/regional/shipment", "queued\n");
    let result = execute_git_cli(
        &fs,
        "/repo",
        &[
            "apply",
            "--directory",
            "regional",
            "invoice.patch",
            "shipment.patch",
        ],
    );
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(
        fs.read_str("/repo/regional/invoice").as_deref(),
        Some("paid\n")
    );
    assert_eq!(
        fs.read_str("/repo/regional/shipment").as_deref(),
        Some("sent\n")
    );
}

#[test]
fn check_and_reverse_cover_every_patch() {
    let fs = setup();
    let checked = execute_git_cli(
        &fs,
        "/repo",
        &["apply", "--check", "invoice.patch", "shipment.patch"],
    );
    assert_eq!(checked.exit_code, 0, "{}", checked.stderr);
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("queued\n"));
    fs.write_str("/repo/invoice", "paid\n");
    fs.write_str("/repo/shipment", "sent\n");
    let reversed = execute_git_cli(
        &fs,
        "/repo",
        &["apply", "-R", "invoice.patch", "shipment.patch"],
    );
    assert_eq!(reversed.exit_code, 0, "{}", reversed.stderr);
    assert_eq!(fs.read_str("/repo/invoice").as_deref(), Some("pending\n"));
    assert_eq!(fs.read_str("/repo/shipment").as_deref(), Some("queued\n"));
}
