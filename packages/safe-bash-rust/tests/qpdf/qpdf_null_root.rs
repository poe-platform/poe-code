use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    BackendMode, MemoryVfs, Shell, ShellOptions, commands::archive::base64_decode,
};
use std::sync::Arc;

#[test]
fn rootless_recovered_trailers_do_not_supply_encryption_settings() {
    // Native QPDF 12.4.2 discards the whole rootless trailer, including Encrypt.
    let prefix = "%PDF-1.7\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Resources <<>> >>\nendobj\n9 0 obj\n<< /Filter /Bogus >>\nendobj\n";
    let reconstruction = "WARNING: in.pdf: file is damaged\nWARNING: in.pdf: can't find startxref\nWARNING: in.pdf: Attempting to reconstruct cross-reference table\n";
    for (root, recovered) in [("", true), ("/Root null ", true), ("/Root 1 0 R ", false)] {
        let input = format!("{prefix}trailer << /Size 10 {root}/Encrypt 9 0 R >>\n%%EOF\n");
        for operation in ["--show-npages", "--show-object=trailer", "out.pdf"] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, bytes) in [(b"/in.pdf".as_slice(), input.as_bytes()), (b"/out.pdf", b"KEEP")] {
                run_fuse_future(write_fuse_file(&fs.fuse(), path, bytes, &Default::default())).unwrap();
            }
            let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
                cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
            });
            let result = shell.exec(&format!("qpdf in.pdf {operation}")).unwrap();
            assert!(!result.used_typescript_bridge);
            let mut warning = reconstruction.to_owned();
            if recovered {
                warning.push_str("WARNING: in.pdf (trailer, offset 243): recovered trailer has no /Root entry\nWARNING: in.pdf: unable to find trailer dictionary while recovering damaged file\n");
                warning.push_str(if operation == "out.pdf" {
                    "qpdf: operation succeeded with warnings; resulting file may have some problems\n"
                } else { "qpdf: operation succeeded with warnings\n" });
                let stdout = match operation {
                    "--show-npages" => "1\n", "--show-object=trailer" => "<< /Root 1 0 R >>\n", _ => ""
                };
                assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (3, stdout, warning.as_str()), "{root}/{operation}");
            } else {
                // Preserve Rust's existing error for the retained encryption handler.
                warning.push_str("qpdf: in.pdf: unsupported PDF encryption\n");
                assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (2, "", warning.as_str()), "{operation}");
            }
            assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), input.as_bytes());
            if recovered && operation == "out.pdf" {
                let pages = shell.exec("qpdf out.pdf --show-npages").unwrap();
                assert_eq!((pages.exit_code, pages.stdout.as_str(), pages.stderr.as_str()), (0, "1\n", ""));
            } else {
                assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(), b"KEEP");
            }
        }
    }
    // Native trailer search runs backward and stops at the first usable trailer.
    for (trailers, stdout, discarded) in [
        (&["<< /Encrypt 9 0 R >>", "<< /Root 1 0 R /Size 10 >>"][..], "<< /Root 1 0 R /Size 10 >>\n", ""),
        (&["<< /Root 1 0 R /Size 10 >>", "<< /Encrypt 9 0 R >>"][..], "<< /Root 1 0 R /Size 10 >>\n", "WARNING: in.pdf (trailer, offset 278): recovered trailer has no /Root entry\n"),
        (&["<< /Encrypt 9 0 R >>", "<< /Info 9 0 R >>"][..], "<< /Root 1 0 R >>\n", "WARNING: in.pdf (trailer, offset 272): recovered trailer has no /Root entry\nWARNING: in.pdf (trailer, offset 243): recovered trailer has no /Root entry\nWARNING: in.pdf: unable to find trailer dictionary while recovering damaged file\n"),
        (&["<< /Encrypt 9 0 R >>", "<< /Root 1 0 R /Size 10 >>", "<< /Info 9 0 R >>"][..], "<< /Root 1 0 R /Size 10 >>\n", "WARNING: in.pdf (trailer, offset 307): recovered trailer has no /Root entry\n"),
    ] {
        let input = format!("{prefix}trailer {}\n%%EOF\n", trailers.join("\ntrailer "));
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", input.as_bytes(), &Default::default())).unwrap();
        let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions {
            cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default()
        });
        let result = shell.exec("qpdf in.pdf --show-object=trailer").unwrap();
        let warning = format!("{reconstruction}{discarded}qpdf: operation succeeded with warnings\n");
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (3, stdout, warning.as_str()), "{trailers:?}");
        assert!(!result.used_typescript_bridge);
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(), input.as_bytes());
    }
}

#[test]
fn null_roots_recover_without_changing_other_root_selection() {
    let corpus = json::parse(
        include_bytes!("../fixtures/recovered-catalogs.json"),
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
            include_str!("../fixtures/qpdf-numeric-root-strict.pdf")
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
