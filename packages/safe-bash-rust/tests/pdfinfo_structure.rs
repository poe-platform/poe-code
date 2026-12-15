use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};

const INPUT: &[u8] = include_bytes!("fixtures/pdfinfo-structure.pdf");

fn report(input: &[u8], flags: &[&str], limit: usize) -> (i32, String, String) {
    let fs = MemoryVfs::new();
    let fuse = fs.fuse();
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/in.pdf",
        input,
        &Default::default(),
    ))
    .unwrap();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        },
        None,
    );
    let args = flags
        .iter()
        .copied()
        .chain(["/in.pdf"])
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let result = try_run_archive_command(
        "pdfinfo",
        &args,
        "",
        "/",
        &Default::default(),
        &fuse,
        &budget,
    )
    .unwrap();
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    (result.exit_code, result.stdout, result.stderr)
}

#[test]
fn native_structure_modes_match_recorded_poppler_reports() {
    // Recorded with Poppler 24 on the tagged two-page fixture. Only page one is tagged.
    for (flags, expected) in [
        (vec!["-struct"], "P (block)\n"),
        (vec!["-struct-text"], "P (block)\n  \"PAGE ONE\"\n"),
        (
            vec!["-struct-text", "-struct"],
            "P (block)\n  \"PAGE ONE\"\n",
        ),
    ] {
        assert_eq!(
            report(INPUT, &flags, 4096),
            (0, expected.into(), String::new()),
            "{flags:?}"
        );
    }
}

#[test]
fn metadata_precedes_structure_in_either_option_order() {
    let meta = report(INPUT, &["-meta"], 4096);
    assert_eq!(meta.0, 0);
    assert!(meta.1.contains("XMP-MARKER"));
    assert!(!meta.1.contains("INFO-MARKER"));
    assert!(meta.2.is_empty());
    for flags in [["-meta", "-struct-text"], ["-struct-text", "-meta"]] {
        assert_eq!(report(INPUT, &flags, 4096), meta);
    }
    let ordinary = report(INPUT, &[], 4096);
    assert_eq!(ordinary.0, 0);
    assert!(
        ordinary
            .1
            .starts_with("Title:           INFO-MARKER\nAuthor:          Audit\n")
    );
    assert!(ordinary.1.contains("Pages:           2\n"));
    assert!(ordinary.2.is_empty());
    let custom = report(INPUT, &["-custom"], 4096);
    assert_eq!(custom.0, 0);
    assert!(custom.1.contains("CustomKey:       CUSTOM-MARKER\n"));
    assert!(!custom.1.contains("Pages:"));
    assert!(custom.2.is_empty());
}

#[test]
fn structure_text_uses_the_selected_output_encoding() {
    let expected = "P (block)\n  \"PAGE ONE\"\n";
    let expected = expected
        .encode_utf16()
        .flat_map(u16::to_be_bytes)
        .collect::<Vec<_>>();
    let result = report(INPUT, &["-struct-text", "-enc", "UCS-2"], 4096);
    assert_eq!(result.0, 0);
    assert_eq!(
        safe_bash_rust::vfs::stream_string_to_bytes(&result.1),
        expected
    );
    assert!(result.2.is_empty());
}

#[test]
fn structure_output_limit_never_returns_a_partial_report() {
    let result = report(INPUT, &["-struct-text"], 12);
    assert_ne!(result.0, 0);
    assert!(result.1.is_empty());
    assert!(!result.2.is_empty());
}

fn tree_pdf(root: &str, element: &str) -> Vec<u8> {
    use std::fmt::Write;
    let content = "/P << /MCID 0 >> BDC BT /F 12 Tf (first) Tj ET EMC /P << /MCID 1 >> BDC BT /F 12 Tf (second) Tj ET EMC";
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R {root} >>"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>".into(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /StructTreeRoot /RoleMap << /Paragraph /P >> /K 6 0 R >>".into(),
        element.into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 7\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn structure_walks_nested_children_in_order_and_inherits_the_page() {
    let input = tree_pdf(
        "/StructTreeRoot 5 0 R",
        "<< /S /Document /Pg 3 0 R /K [<< /S /Paragraph /K [1 << /S /Span /K 0 >>] >> << /S /P /K << /Type /MCR /MCID 0 >> >>] >>",
    );
    assert_eq!(report(&input, &["-struct-text"], 4096), (0,
        "Document\n  P (block)\n    \"second\"\n    Span (inline)\n      \"first\"\n  P (block)\n    \"first\"\n".into(), String::new()));
    assert_eq!(
        report(&input, &["-struct"], 4096),
        (
            0,
            "Document\n  P (block)\n    Span (inline)\n  P (block)\n".into(),
            String::new()
        )
    );
}

#[test]
fn untagged_reports_are_empty_and_cyclic_structure_is_bounded() {
    let input = tree_pdf("", "null");
    for flag in ["-struct", "-struct-text"] {
        assert_eq!(
            report(&input, &[flag], 4096),
            (0, String::new(), String::new())
        );
    }
    let cyclic = tree_pdf("/StructTreeRoot 5 0 R", "<< /S /P /K 6 0 R >>");
    let result = report(&cyclic, &["-struct"], 4096);
    assert_ne!(result.0, 0);
    assert!(result.1.is_empty());
}
