use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

#[test]
fn null_roots_recover_without_changing_other_root_selection() {
    let corpus = json::parse(
        include_bytes!("fixtures/recovered-catalogs.json"),
        Default::default(),
    )
    .unwrap();
    let Some(Value::String(pdf)) = corpus
        .get("cases")
        .and_then(|cases| cases.get("latest-trailer-empty-root"))
        .and_then(|case| case.get("pdf"))
    else {
        panic!("missing null-root fixture")
    };
    let original =
        String::from_utf8(base64_decode(&String::from_utf16(pdf).unwrap()).unwrap()).unwrap();
    // QPDF 12.4.2 qualifies both null cases and the four successful controls:
    // status 3, one page, and successful rewrites. Warning wording differs;
    // native also warns on reopening copies whose selected trailer lacks /Size.
    for (name, input, trailer) in [
        (
            "latest-null",
            original.clone(),
            Some("<< /Root 1 0 R /Size 4 >>\n"),
        ),
        (
            "only-null",
            original.replace("trailer << /Root 1 0 R /Size 4 >>\n", ""),
            Some("<< /Root 1 0 R >>\n"),
        ),
        (
            "absent",
            original.replace("/Root null", "/Info 1 0 R"),
            Some("<< /Root 1 0 R /Size 4 >>\n"),
        ),
        (
            "valid",
            original.replace("/Root null", "/Root 1 0 R"),
            Some("<< /Root 1 0 R >>\n"),
        ),
        // Preserve the existing dangling-root repair's selected trailer.
        (
            "dangling",
            original.replace("/Root null", "/Root 99 0 R"),
            Some("<< /Root 1 0 R >>\n"),
        ),
        (
            "earlier-only",
            original.replace("trailer << /Root null >>\n", ""),
            Some("<< /Root 1 0 R /Size 4 >>\n"),
        ),
        (
            "no-catalog",
            original
                .replace("trailer << /Root 1 0 R /Size 4 >>\n", "")
                .replace("/Catalog", "/Unknown"),
            None,
        ),
        (
            "strict-null",
            include_str!("fixtures/qpdf-numeric-root-strict.pdf")
                .replace("/Root 9 0 R", "/Root null"),
            None,
        ),
    ] {
        for operation in ["--show-npages", "--show-object=trailer", "out.pdf"] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, bytes) in [
                (b"/in.pdf".as_slice(), input.as_bytes()),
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
            let result = shell.exec(&format!("qpdf in.pdf {operation}")).unwrap();
            assert!(!result.used_typescript_bridge);
            assert_eq!(
                result.exit_code,
                if trailer.is_some() { 3 } else { 2 },
                "{name}/{operation}: {}",
                result.stderr
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input.as_bytes()
            );
            if let Some(trailer) = trailer {
                assert_eq!(
                    result.stdout,
                    match operation {
                        "--show-npages" => "1\n",
                        "--show-object=trailer" => trailer,
                        _ => "",
                    },
                    "{name}/{operation}"
                );
                assert!(
                    result.stderr.contains("cross-reference table"),
                    "{name}/{operation}: {}",
                    result.stderr
                );
                assert!(result.stderr.contains("operation succeeded with warnings"));
                if operation == "out.pdf" {
                    let reopened = shell.exec("qpdf out.pdf --show-npages").unwrap();
                    assert_eq!(
                        (reopened.exit_code, reopened.stdout.as_str()),
                        (0, "1\n"),
                        "{name}: {}",
                        reopened.stderr
                    );
                    continue;
                }
            } else {
                assert!(!result.stderr.contains("operation succeeded"));
                if name == "strict-null" {
                    assert!(!result.stderr.contains("reconstruct"), "{}", result.stderr);
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                    .unwrap(),
                b"KEEP",
                "{name}/{operation}"
            );
        }
    }
}
