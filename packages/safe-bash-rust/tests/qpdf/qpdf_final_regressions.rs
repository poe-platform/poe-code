use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn document(version: &str, catalog_version: &str) -> String {
    let mut text = format!("%PDF-{version}\n");
    let mut offsets = Vec::new();
    for (i, body) in [
        &format!("<< /Type /Catalog /Pages 2 0 R {catalog_version}>>"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] >>",
    ]
    .iter()
    .enumerate()
    {
        offsets.push(text.len());
        text.push_str(&format!("{} 0 obj\n{body}\nendobj\n", i + 1));
    }
    let at = text.len();
    text.push_str("xref\n0 4\n0000000000 65535 f \n");
    for offset in offsets {
        text.push_str(&format!("{offset:010} 00000 n \n"));
    }
    text.push_str(&format!(
        "trailer << /Size 4 /Root 1 0 R >>\nstartxref\n{at}\n%%EOF"
    ));
    text
}

#[test]
fn qpdf_reads_the_complete_version_when_the_header_ends_at_the_probe_boundary() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let source = document("1.4", "");
    for prefix in [1017, 1018, 1019] {
        let input = format!("{}{source}", " ".repeat(prefix));
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", input.as_bytes(), &Default::default())).unwrap();
        let result = shell.exec("qpdf /in --check").unwrap();
        assert!(matches!(result.exit_code, 0 | 3), "{}", result.stderr);
        assert!(result.stdout.contains("PDF Version: 1.4\n"), "{prefix}: {}", result.stdout);
    }
}

#[test]
fn qpdf_output_versions_apply_to_rewrites_and_split_pages() {
    let fs = Arc::new(MemoryVfs::new());
    let original = document("1.4", "");
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", original.as_bytes(), &Default::default())).unwrap();
    let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions { cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default() });
    for (flags, version) in [
        ("--force-version=1.0", "1.0"),
        ("--min-version=1.7", "1.7"),
        ("--min-version=1.0", "1.4"),
        ("--min-version=1.7 --force-version=1.2", "1.2"),
    ] {
        for split in [false, true] {
            let result = shell.exec(&format!("qpdf in {flags} {} out.pdf", if split { "--split-pages" } else { "" })).unwrap();
            assert!(matches!(result.exit_code, 0 | 3), "{}", result.stderr);
            let bytes = run_fuse_future(read_fuse_file(&fs.fuse(), if split { b"/out-1.pdf" } else { b"/out.pdf" }, &Default::default())).unwrap();
            assert_eq!(&bytes[..8], format!("%PDF-{version}").as_bytes(), "{flags}/{split}");
        }
    }
    let before = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
    for flag in ["--min-version", "--force-version=", "--min-version=10.0", "--force-version=1.x"] {
        let result = shell.exec(&format!("qpdf in {flag} out.pdf")).unwrap();
        assert_eq!(result.exit_code, 2);
        assert!(result.stderr.contains("requires a PDF version in major.minor form"));
        assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(), before);
    }
    assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(), original.as_bytes());
}

#[test]
fn qpdf_distinguishes_repaired_object_offsets_from_rebuilt_cross_references() {
    let fs = Arc::new(MemoryVfs::new());
    let original = document("1.4", "");
    let row = format!("{:010} 00000 n", original.find("3 0 obj").unwrap());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        original.replace(&row, "0000000001 00000 n").as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for option in [
        "--check",
        "--show-pages",
        "--show-xref",
        "--json --json-key=pages",
        "out",
    ] {
        let result = shell.exec(&format!("qpdf in {option}")).unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            match option {
                "--show-xref" => (0, ""),
                "out" => (3, "WARNING: in: file is damaged\nWARNING: in (object 3 0, offset 1): expected n n obj\nWARNING: in: Attempting to reconstruct cross-reference table\nqpdf: operation succeeded with warnings; resulting file may have some problems\n"),
                _ => (3, "WARNING: in: file is damaged\nWARNING: in (object 3 0, offset 1): expected n n obj\nWARNING: in: Attempting to reconstruct cross-reference table\nWARNING: in, object 3 0 at offset 125: kid 0 (from 0) Resources is missing or invalid; repairing\nqpdf: operation succeeded with warnings\n"),
            },
            "{option}"
        );
        if option == "--show-xref" {
            assert!(result.stdout.ends_with("3/0: uncompressed; offset = 1\n"));
        }
        if option == "--check" {
            assert_eq!(
                result.stdout,
                "checking in\nPDF Version: 1.4\nFile is not encrypted\nFile is not linearized\n"
            );
        }
    }
}

#[test]
fn qpdf_does_not_replace_an_explicit_invalid_catalog_with_an_unreferenced_catalog() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        document("1.4", "").replace("/Root 1 0 R", "/Root 2 0 R").as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out",
        b"preserved",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for option in [
        "--check",
        "--show-pages",
        "--show-xref",
        "--json --json-key=pages out",
        "out",
    ] {
        let result = shell.exec(&format!("qpdf in {option}")).unwrap();
        assert_eq!(
            (
                result.exit_code,
                result.stdout.as_str(),
                result.stderr.as_str()
            ),
            (2, "", "WARNING: in: Catalog: setting missing or invalid /Type entry to /Catalog\nqpdf: in: unable to find page tree\n"),
            "{option}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"preserved"
        );
    }
}

#[test]
fn qpdf_reconstructed_object_stream_members_report_their_recovered_value_types() {
    let values = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] >>",
        "[1 2]",
        "(text)",
        "42",
        "true",
        "/Name",
        "null",
        "1 0 R",
    ];
    let mut header = String::new();
    let mut body = String::new();
    for (i, value) in values.iter().enumerate() {
        header.push_str(&format!("{} {} ", i + 1, body.len()));
        body.push_str(value);
        body.push('\n');
    }
    let data = format!("{header}{body}");
    let source = format!(
        "%PDF-1.5\n11 0 obj\n<< /Type /ObjStm /N 10 /First {} /Length {} >>\nstream\n{data}\nendstream\nendobj\ntrailer << /Root 1 0 R /Size 12 >>",
        header.len(),
        data.len()
    );
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        source.as_bytes(),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("qpdf in --show-xref").unwrap();
    assert_eq!(
        (result.exit_code, result.stderr.as_str()),
        (
            3,
            "WARNING: in: file is damaged\nWARNING: in: can't find startxref\nWARNING: in: Attempting to reconstruct cross-reference table\nqpdf: operation succeeded with warnings\n"
        )
    );
    assert_eq!(
        result.stdout,
        "1/0: uncompressed; type = dict\n2/0: uncompressed; type = dict\n3/0: uncompressed; type = dict\n4/0: uncompressed; type = array\n5/0: uncompressed; type = string\n6/0: uncompressed; type = number\n7/0: uncompressed; type = boolean\n8/0: uncompressed; type = name\n9/0: uncompressed; type = null\n10/0: uncompressed; type = ref\n11/0: uncompressed; offset = 9\n"
    );
}

#[test]
fn qpdf_decryption_prunes_unreferenced_alias_streams() {
    let fs = Arc::new(MemoryVfs::new());
    // The incremental update contains an unreferenced stream with /F and /DP
    // aliases. A normal qpdf rewrite keeps the page and prunes that stream.
    let input = include_bytes!("../fixtures/qpdf-crypt-chain.pdf");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell
        .exec("qpdf in --password=reader --decrypt out")
        .unwrap();
    assert_eq!(
        (
            result.exit_code,
            result.stdout.as_str(),
            result.stderr.as_str()
        ),
        (0, "", "")
    );
    for (command, status, stdout) in [
        ("qpdf out --show-object=4 --filtered-stream-data", 0, ""),
        ("qpdf out --show-object=6", 0, "null\n"),
        ("qpdf out --show-npages", 0, "1\n"),
        ("qpdf out --is-encrypted", 2, ""),
    ] {
        let result = shell.exec(command).unwrap();
        assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()), (status, stdout, ""), "{command}");
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
        input
    );
}

#[test]
fn qpdf_argument_files_report_input_budget_exhaustion() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/args", b"--empty\n--check\n", &Default::default())).unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits { max_input_bytes: 4, ..Default::default() });
    assert!(shell.exec("qpdf @/args").unwrap_err().contains("maxInputBytes"));
}

#[test]
fn qpdf_flattens_copied_annotation_appearances() {
    let fixture = mcp_protocol_rust::json::parse(include_bytes!("../fixtures/qpdf-flatten-inspection.json"), Default::default()).unwrap();
    let mcp_protocol_rust::json::Value::String(pdf) = fixture.get("pdf").unwrap() else { panic!() };
    let input = safe_bash_rust::commands::archive::base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", &input, &Default::default())).unwrap();
    let result = shell.exec("qpdf /in --overlay /in -- --flatten-annotations=all --generate-appearances /out").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let result = shell.exec("pdftotext /out -").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert_eq!(result.stdout.matches("paint").count(), 2, "{}", result.stdout);
}

#[test]
fn qpdf_does_not_decode_hidden_annotation_appearances() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let input = b"%PDF-1.7\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /Resources <<>> /MediaBox [0 0 10 10] /Annots [<< /Subtype /Stamp /F 2 /AP << /N 4 0 R >> >>] >> endobj\n4 0 obj << /Filter /Unsupported /Length 1 >> stream\nx\nendstream\nendobj\ntrailer << /Root 1 0 R /Size 5 >>\n%%EOF\n";
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", input, &Default::default())).unwrap();
    let result = shell.exec("qpdf /in --flatten-annotations=all /out").unwrap();
    assert!(matches!(result.exit_code, 0 | 3), "{}", result.stderr);
    assert!(!run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap().is_empty());
}

#[test]
fn qpdf_split_qdf_accepts_the_exact_final_output_budget() {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", include_bytes!("../fixtures/qdf-split-budget.pdf"), &Default::default())).unwrap();
    assert_eq!(shell.exec("qpdf /in --object-streams=generate /packed").unwrap().exit_code, 0);
    for input in ["/in", "/packed"] {
    shell.set_limits(Default::default());
    let command = format!("qpdf {input} --split-pages=2 --qdf --normalize-content=n --flatten-rotation /split.pdf");
    let result = shell.exec(&command).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let bytes = run_fuse_future(read_fuse_file(&fs.fuse(), b"/split-1-2.pdf", &Default::default())).unwrap();
    shell.set_limits(safe_bash_rust::ShellLimits { max_output_bytes: bytes.len(), ..Default::default() });
    let result = shell.exec(&command).unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    shell.set_limits(safe_bash_rust::ShellLimits { max_output_bytes: bytes.len() - 1, ..Default::default() });
    assert_ne!(shell.exec(&command).unwrap().exit_code, 0);
    assert_eq!(run_fuse_future(read_fuse_file(&fs.fuse(), b"/split-1-2.pdf", &Default::default())).unwrap(), bytes);
    }
}

#[test]
fn qpdf_recovery_uses_the_reconstructed_trailer_for_page_selection() {
    use mcp_protocol_rust::json::{self, Value};
    let fixture = json::parse(include_bytes!("../fixtures/recovery-object-bodies.json"), Default::default()).unwrap();
    let Value::String(pdf) = fixture.get("cases").unwrap().get("partial.pdf").unwrap().get("pdf").unwrap() else { panic!() };
    let input = safe_bash_rust::commands::archive::base64_decode(&String::from_utf16(pdf).unwrap()).unwrap();
    let (mut shell, fs) = Shell::with_memory_fs();
    for &object in b"378" {
    let mut damaged = input.clone();
    let marker = b"xref\n8 1\n0000000001";
    let offset = damaged.windows(marker.len()).position(|bytes| bytes == marker).unwrap();
    damaged[offset + 5] = object;
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", &damaged, &Default::default())).unwrap();
    for flags in ["--pages . 2,1 --", ""] {
        let result = shell.exec(&format!("qpdf /in {flags} /out")).unwrap();
        assert_eq!(result.exit_code, 3, "{}", result.stderr);
        let result = shell.exec("qpdf /out --json --json-object=trailer").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.stdout.contains("\"/Info\""), "{flags}: {}", result.stdout);
    }
    }
}

#[test]
fn qpdf_assembly_preserves_effective_input_versions() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(Arc::new(fs.fuse()), ShellOptions { cwd: Some("/".into()), mode: BackendMode::NativeOnly, ..Default::default() });
    for (header, catalog, effective) in [("2.0", "", "2.0"), ("1.7", "/Version /2.0", "2.0"), ("1.4", "", "1.4")] {
        let input = document(header, catalog);
        run_fuse_future(write_fuse_file(&fs.fuse(), b"/in", input.as_bytes(), &Default::default())).unwrap();
        for (flags, expected) in [("", effective), ("--min-version=1.7", effective.max("1.7")), ("--min-version=2.0", "2.0"), ("--force-version=1.7", "1.7"), ("--object-streams=generate", effective.max("1.5")), ("--object-streams=generate --force-version=1.4", "1.4")] {
            for operation in ["", "--pages . 1 --", "--split-pages"] {
                let result = shell.exec(&format!("qpdf in {operation} {flags} out.pdf")).unwrap();
                assert!(matches!(result.exit_code, 0 | 3), "{header} {catalog} {operation} {flags}: {}", result.stderr);
                let name: &[u8] = if operation == "--split-pages" { b"/out-1.pdf" } else { b"/out.pdf" };
                let bytes = run_fuse_future(read_fuse_file(&fs.fuse(), name, &Default::default())).unwrap();
                assert_eq!(&bytes[..8], format!("%PDF-{expected}").as_bytes(), "{header} {catalog} {operation} {flags}");
                if expected == "1.4" { assert!(!String::from_utf8_lossy(&bytes).contains("/ObjStm")); }
                if expected != "2.0" { assert!(!String::from_utf8_lossy(&bytes).contains("/Version /2.0")); }
            }
        }
    }
    for (primary, secondary, override_version) in [("1.4", "2.0", ""), ("2.0", "1.4", ""), ("1.4", "1.7", "/Version /2.0")] {
        for (name, version, catalog) in [(b"/in".as_slice(), primary, ""), (b"/other".as_slice(), secondary, override_version)] {
            run_fuse_future(write_fuse_file(&fs.fuse(), name, document(version, catalog).as_bytes(), &Default::default())).unwrap();
        }
        for flags in ["--pages . 1 other 1 --", "--collate --pages . 1 other 1 --", "--pages other 1 --"] {
            let result = shell.exec(&format!("qpdf in {flags} out.pdf")).unwrap();
            assert!(matches!(result.exit_code, 0 | 3), "{}", result.stderr);
            let bytes = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
            assert_eq!(&bytes[..8], b"%PDF-2.0", "{primary} {secondary} {flags}");
        }
    }
}
