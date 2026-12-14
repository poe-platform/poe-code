use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn final_endobj_at_eof_is_fatal_but_an_eof_marker_allows_recovery() {
    // QPDF 12.4.2 reference: recovered-catalogs.json/no-trailer-valid-pages,
    // with the paired control appending only %%EOF\n to the exact 184 bytes.
    let original = b"%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 10 20] >> endobj\n";
    assert_eq!(original.len(), 184);
    for suffix in [b"".as_slice(), b"%%EOF\n"] {
        let input = [original.as_slice(), suffix].concat();
        let recoverable = !suffix.is_empty();
        for flag in ["", "--warning-exit-0"] {
            for (operation, stdout) in [
                ("--show-npages", "1\n"),
                ("--show-pages", "page 1: 3 0 R\n  content:\n"),
                ("--show-object=trailer", "<< /Root 1 0 R >>\n"),
                ("out.pdf", ""),
            ] {
                let fs = Arc::new(MemoryVfs::new());
                for (path, bytes) in [
                    (b"/in.pdf".as_slice(), input.as_slice()),
                    (b"/out.pdf", b"KEEP"),
                ] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path,
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        cwd: Some("/".into()),
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let command = format!("qpdf in.pdf {operation} {flag}");
                let result = shell.exec(&command).unwrap();
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    (result.exit_code, result.stdout.as_str()),
                    if recoverable {
                        (if flag.is_empty() { 3 } else { 0 }, stdout)
                    } else {
                        (2, "")
                    },
                    "{command}, recoverable={recoverable}: {}",
                    result.stderr
                );
                assert!(
                    result
                        .stderr
                        .contains("Attempting to reconstruct cross-reference table")
                );
                if recoverable {
                    assert!(!result.stderr.contains("EOF after endobj"));
                    assert!(result.stderr.contains("operation succeeded with warnings"));
                } else {
                    assert!(
                        result
                            .stderr
                            .contains("(object 3 0, offset 184): EOF after endobj\n")
                    );
                    assert!(result.stderr.ends_with(
                        "qpdf: in.pdf: unable to find any pages while recovering damaged file\n"
                    ));
                    assert!(!result.stderr.contains("operation succeeded"));
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input
                );
                if recoverable && operation == "out.pdf" {
                    let reopened = shell.exec("qpdf out.pdf --show-npages").unwrap();
                    assert!(!reopened.used_typescript_bridge);
                    assert_eq!(
                        (
                            reopened.exit_code,
                            reopened.stdout.as_str(),
                            reopened.stderr.as_str()
                        ),
                        (0, "1\n", "")
                    );
                } else {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(
                            &fs.fuse(),
                            b"/out.pdf",
                            &Default::default()
                        ))
                        .unwrap(),
                        b"KEEP"
                    );
                }
            }
        }
    }
}
