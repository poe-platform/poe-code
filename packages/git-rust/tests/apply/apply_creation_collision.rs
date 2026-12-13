use git_rust::{MemoryFs, execute_git_cli};

const CREATION: &str = "diff --git a/invoice b/invoice\nnew file mode 100644\nindex 0000000..86d4c2d\n--- /dev/null\n+++ b/invoice\n@@ -0,0 +1 @@\n+generated\n";

#[test]
fn creation_rejects_existing_files_and_preserves_bytes() {
    for flags in [
        vec![],
        vec!["--check"],
        vec!["--index"],
        vec!["--index", "--check"],
    ] {
        for bytes in [b"local-bill\n".as_slice(), b"", b"\xff\0\r\n"] {
            let fs = MemoryFs::new();
            assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
            fs.write("/repo/invoice", bytes);
            fs.write_str("/repo/delta.patch", CREATION);
            let mut args = vec!["apply"];
            args.extend(&flags);
            args.push("delta.patch");
            let result = execute_git_cli(&fs, "/repo", &args);
            assert_eq!(result.exit_code, 1, "{flags:?}: {}", result.stderr);
            assert!(
                result.stderr.contains("invoice: already exists"),
                "{}",
                result.stderr
            );
            assert_eq!(fs.read("/repo/invoice").unwrap(), bytes);
        }
    }
}

#[test]
fn creation_installs_an_absent_file_but_cannot_be_reapplied() {
    let fs = MemoryFs::new();
    assert_eq!(execute_git_cli(&fs, "/repo", &["init"]).exit_code, 0);
    fs.write_str("/repo/delta.patch", CREATION);
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["apply", "--check", "delta.patch"]).exit_code,
        0
    );
    assert!(!fs.exists("/repo/invoice"));
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["apply", "delta.patch"]).exit_code,
        0
    );
    assert_eq!(fs.read_str("/repo/invoice").unwrap(), "generated\n");
    assert_eq!(
        execute_git_cli(&fs, "/repo", &["apply", "delta.patch"]).exit_code,
        1
    );
    assert_eq!(fs.read_str("/repo/invoice").unwrap(), "generated\n");
}
