use git_rust::{MemoryFs, execute_git_cli};

#[test]
fn header_shaped_hunk_lines_remain_file_contents() {
    for (before, after, hunk) in [
        ("unpaid\n", "++ paid\n", "@@ -1 +1 @@\n-unpaid\n+++ paid\n"),
        ("-- unpaid\n", "paid\n", "@@ -1 +1 @@\n--- unpaid\n+paid\n"),
        (
            "-- unpaid\n++ pending\n",
            "++ paid\n-- settled\n",
            "@@ -1,2 +1,2 @@\n--- unpaid\n-++ pending\n+++ paid\n+-- settled\n",
        ),
    ] {
        for reverse in [false, true] {
            let fs = MemoryFs::new();
            assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
            fs.write_str("/repo/ledger", if reverse { after } else { before });
            fs.write_str("/repo/receipt", if reverse { "sent\n" } else { "queued\n" });
            fs.write_str(
                "/repo/update.patch",
                &format!(
                    "diff --git a/ledger b/ledger\n--- a/ledger\n+++ b/ledger\n{hunk}\
                     diff --git a/receipt b/receipt\n--- a/receipt\n+++ b/receipt\n\
                     @@ -1 +1 @@\n-queued\n+sent\n"
                ),
            );
            let mut args = vec!["apply"];
            if reverse {
                args.push("--reverse");
            }
            args.push("update.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 0, "{args:?}, {hunk:?}: {}", result.stderr);
            assert_eq!(
                fs.read_str("/repo/ledger").as_deref(),
                Some(if reverse { before } else { after })
            );
            assert_eq!(
                fs.read_str("/repo/receipt").as_deref(),
                Some(if reverse { "queued\n" } else { "sent\n" })
            );
            assert!(fs.read_str("/repo/paid").is_none());
            assert!(fs.read_str("/repo/unpaid").is_none());
        }
    }
}
