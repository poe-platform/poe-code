use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{ExecutionBudget, MemoryVfs, ShellLimits};

#[path = "pdfinfo_structure/form_mcr.rs"]
mod form_mcr;

const INPUT: &[u8] = include_bytes!("fixtures/pdfinfo-structure.pdf");
const REVISION_INPUT: &[u8] =
    include_bytes!("../../safe-bash-command-pdfinfo/src/fixtures/structure-role-attributes.pdf");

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
    run_fuse_future(write_fuse_file(
        &fuse,
        b"/sentinel",
        b"KEEP",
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
    assert_eq!(
        run_fuse_future(read_fuse_file(&fuse, b"/sentinel", &Default::default())).unwrap(),
        b"KEEP"
    );
    (result.exit_code, result.stdout, result.stderr)
}

#[test]
fn structure_revision_matches_recorded_poppler_report() {
    // Positive report recorded from Poppler 26.12. Equal-length edits retain xref offsets.
    for (revision, suffix) in [("/R 2", " r2"), ("/R 0", ""), ("    ", "")] {
        let input = std::str::from_utf8(REVISION_INPUT)
            .unwrap()
            .replace("/R 2", revision);
        let expected = format!(
            "Document\n  P{suffix} (block):\n     /Placement /Block\n     /WritingMode /LrTb\n     /SpaceBefore 3\n"
        );
        assert_eq!(
            report(input.as_bytes(), &["-struct"], expected.len()),
            (0, expected.clone(), String::new())
        );
        let limited = report(input.as_bytes(), &["-struct"], expected.len() - 1);
        assert_ne!(limited.0, 0);
        assert!(limited.1.is_empty());
        assert!(!limited.2.is_empty());
    }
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

fn tree_pdf(root: &str, element: &str, extra: &[&str]) -> Vec<u8> {
    use std::fmt::Write;
    let content = "/P << /MCID 0 >> BDC BT /F 12 Tf (first) Tj ET EMC /P << /MCID 1 >> BDC BT /F 12 Tf (second) Tj ET EMC";
    let mut objects = vec![
        format!("<< /Type /Catalog /Pages 2 0 R {root} >>"),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >> >>".into(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        "<< /Type /StructTreeRoot /RoleMap << /Paragraph /P >> /K 6 0 R >>".into(),
        element.into(),
    ];
    objects.extend(extra.iter().map(|s| s.to_string()));
    let size = objects.len() + 1;
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {size}\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn structure_walks_nested_children_in_order_and_inherits_the_page() {
    let input = tree_pdf(
        "/StructTreeRoot 5 0 R",
        "<< /S /Document /Pg 3 0 R /K [<< /S /Paragraph /K [1 << /S /Span /K 0 >>] >> << /S /P /K << /Type /MCR /MCID 0 >> >>] >>",
        &[],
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
    let input = tree_pdf("", "null", &[]);
    for flag in ["-struct", "-struct-text"] {
        assert_eq!(
            report(&input, &[flag], 4096),
            (0, String::new(), String::new())
        );
    }
    let cyclic = tree_pdf("/StructTreeRoot 5 0 R", "<< /S /P /K 6 0 R >>", &[]);
    let result = report(&cyclic, &["-struct"], 4096);
    assert_ne!(result.0, 0);
    assert!(result.1.is_empty());
}

#[test]
fn structure_details_preserve_dictionary_array_and_text_order() {
    let input = tree_pdf(
        "/StructTreeRoot 5 0 R",
        "<< /S /Document /ID (ID.0002) /R 1 /Pg 3 0 R /K << /S /Table /ID 10 0 R /T 9 0 R /R 11 0 R /A 7 0 R /K [<< /S /THead /T () /K << /S /TR /A << /O /Layout /Placement /Block >> /K << /S /TH /A << /O /Table /Scope /Column >> /K 0 >> >> >> << /Type /OBJR /Obj 3 0 R >>] >> >>",
        &[
            "[8 0 R 0 << /O /Table /Summary (Table summary) >>]",
            "<< /O /Layout /BBox [56.700000 668.650000 555.300000 735.300000] /Placement /Block >>",
            "<FEFF005400610062006C0065002003A9>",
            "(table-1)",
            "2",
        ],
    );
    // Layout follows recorded Poppler 24 table reports; Unicode titles are decoded
    // as PDF text strings, matching the public formatter rather than raw BOM bytes.
    let prefix = concat!(
        "Document <ID.0002> r1\n",
        "  Table <table-1> \"Table Ω\" r2 (block):\n",
        "     /BBox [56.7 668.65 555.3 735.3]\n",
        "     /Placement /Block\n",
        "     /Summary (Table summary)\n",
        "    THead \"\"\n",
        "      TR:\n",
        "         /Placement /Block\n",
        "        TH:\n",
        "           /Scope /Column\n",
    );
    for flag in ["-struct", "-struct-text"] {
        let text = if flag == "-struct-text" {
            "          \"first\"\n"
        } else {
            ""
        };
        let expected = format!("{prefix}{text}    Object 3 0\n");
        assert_eq!(
            report(&input, &[flag], expected.len()),
            (0, expected.clone(), String::new())
        );
        let limited = report(&input, &[flag], expected.len() - 1);
        assert_ne!(limited.0, 0);
        assert!(limited.1.is_empty());
        assert!(!limited.2.is_empty());
    }
}

#[test]
fn structure_details_ignore_invalid_types_and_keep_empty_strings() {
    let input = tree_pdf(
        "/StructTreeRoot 5 0 R",
        "<< /S /Document /K [<< /S /Span /ID () /T () /A << /O /Layout >> >> << /S /Paragraph /ID 1 /T /Invalid /A [0 null /Invalid] >>] >>",
        &[],
    );
    for flag in ["-struct", "-struct-text"] {
        assert_eq!(
            report(&input, &[flag], 4096),
            (
                0,
                "Document\n  Span <> \"\" (inline)\n  P (block)\n".into(),
                String::new()
            )
        );
    }
}

#[test]
fn structure_attribute_values_use_pdf_text_and_six_significant_digits() {
    let input = tree_pdf(
        "/StructTreeRoot 5 0 R",
        "<< /S /Table /A << /O /Layout /BBox [1.23456789 -0.00001 1000000.0 0] /Summary <FEFF03A9> /Placement 7 0 R >> >>",
        &["/Bl#6fck"],
    );
    assert_eq!(
        report(&input, &["-struct"], 4096),
        (
            0,
            concat!(
                "Table (block):\n",
                "   /BBox [1.23457 -1e-05 1e+06 0]\n",
                "   /Summary (Ω)\n",
                "   /Placement /Block\n",
            )
            .into(),
            String::new()
        )
    );
}

#[test]
fn cyclic_attribute_references_refuse_without_partial_output() {
    let input = tree_pdf(
        "/StructTreeRoot 5 0 R",
        "<< /S /Table /A 7 0 R >>",
        &["7 0 R"],
    );
    for flag in ["-struct", "-struct-text"] {
        let result = report(&input, &[flag], 4096);
        assert_ne!(result.0, 0);
        assert!(result.1.is_empty());
        assert!(!result.2.is_empty());
    }
}

#[test]
fn structure_text_decodes_identity_h_cff_corpus() {
    // Recorded Poppler title; these PDFs embed CIDFontType0 CFF programs.
    for input in [
        include_bytes!("../../pdf-ast/src/fixtures/pdfjs-tagged-toc.pdf").as_slice(),
        include_bytes!("../../pdf-ast/src/fixtures/pdfjs-tagged-toc-small-a.pdf").as_slice(),
    ] {
        let result = report(input, &["-struct-text"], 1_000_000);
        assert_eq!(result.0, 0, "{}", result.2);
        assert!(
            result.1.contains("\"A Two Column Example\""),
            "{}",
            result.1.chars().take(300).collect::<String>()
        );
        assert!(!result.1.contains('\0'));
        assert!(result.2.is_empty());
    }
}

#[test]
fn structure_text_preserves_centered_table_simple_fonts() {
    let input = include_bytes!("../../pdf-ast/src/fixtures/verapdf-centered-table.pdf");
    let result = report(input, &["-struct-text"], 65536);
    assert_eq!(result.0, 0, "{}", result.2);
    assert!(result.1.contains("\"THead-TR-TH\""), "{}", result.1);
    assert!(result.1.contains("\"TBody-TR-TD\""));
    assert!(result.1.contains("\"TFoot-TR-TD\""));
    assert!(
        result
            .1
            .contains("\"Table 1: Example of Table structure types\"")
    );
    assert!(!result.1.contains('\0'));
    assert!(result.2.is_empty());
}

fn cid_structure_pdf(encoding: &str, unicode: &str, codes: &str) -> Vec<u8> {
    use std::fmt::Write;
    let content = format!("/P << /MCID 0 >> BDC BT /F 12 Tf <{codes}> Tj ET EMC");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /StructTreeRoot << /K << /S /P /Pg 3 0 R /K 0 >> >> >>".to_string(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Contents 4 0 R /Resources << /Font << /F 5 0 R >> >> >>".into(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        format!("<< /Type /Font /Subtype /Type0 /BaseFont /Helvetica /Encoding /{encoding} /DescendantFonts [6 0 R] {} >>", if unicode.is_empty() { "" } else { "/ToUnicode 8 0 R" }),
        "<< /Type /Font /Subtype /CIDFontType0 /FontDescriptor 7 0 R /DW 600 >>".into(),
        "<< /Type /FontDescriptor /FontName /Helvetica /Ascent 700 /Descent -200 >>".into(),
        format!("<< /Length {} >>\nstream\n{unicode}\nendstream", unicode.len()),
    ];
    let mut pdf = "%PDF-1.7\n".to_string();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 9\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 9 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn structure_text_uses_full_cid_codes_without_a_raster_program() {
    let unicode = "begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 3 beginbfchar <001B> <0041> <011B> <00660069> <FFFF> <D83DDE00> endbfchar endcmap";
    let input = cid_structure_pdf("Identity-H", unicode, "001B011BFFFF");
    assert_eq!(
        report(&input, &["-struct-text"], 4096),
        (0, "P (block)\n  \"Afi😀\"\n".into(), String::new())
    );
    let result = report(&input, &["-struct-text"], 12);
    assert_ne!(result.0, 0);
    assert!(result.1.is_empty());
    assert!(!result.2.is_empty());
}

#[test]
fn structure_text_refuses_unsupported_or_incomplete_cid_text_without_stdout() {
    let unicode = "begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfchar <001B> <0041> endbfchar endcmap";
    for (encoding, map, codes) in [
        ("Identity-H", "", "001B"),
        ("Identity-H", "invalid CMap", "001B"),
        ("Identity-H", unicode, "001B001C"),
        ("Identity-H", unicode, "001B00"),
        ("Unsupported", unicode, "001B"),
    ] {
        let input = cid_structure_pdf(encoding, map, codes);
        let result = report(&input, &["-struct-text"], 4096);
        assert_ne!(result.0, 0, "{encoding} {map} {codes}: {result:?}");
        assert!(result.1.is_empty(), "{result:?}");
        assert!(!result.2.is_empty());
        assert_eq!(
            report(&input, &["-struct"], 4096),
            (0, "P (block)\n".into(), String::new())
        );
    }
}

#[test]
fn structure_text_preserves_empty_marked_content_without_inventing_unknown_mcids() {
    let input =
        include_bytes!("../../safe-bash-command-pdfinfo/src/fixtures/structure-actual-alt.pdf");
    // Poppler 26.12 records these content rows in this order. Alt header formatting
    // is independent; the current formatter uses the Poppler 24 element header.
    let expected = "Document\n  P (block)\n    \"Visible\"\n  Figure\n    \"\"\n";
    assert_eq!(
        report(input, &["-struct-text"], expected.len()),
        (0, expected.into(), String::new())
    );
    let limited = report(input, &["-struct-text"], expected.len() - 1);
    assert_ne!(limited.0, 0);
    assert!(limited.1.is_empty());
    assert!(!limited.2.is_empty());
    // Equal-length edits preserve the literal fixture's xref offsets.
    for child in ["2", "/"] {
        let unknown = std::str::from_utf8(input)
            .unwrap()
            .replace("/K 1 >>", &format!("/K {child} >>"));
        assert_eq!(
            report(unknown.as_bytes(), &["-struct-text"], 4096),
            (
                0,
                "Document\n  P (block)\n    \"Visible\"\n  Figure\n".into(),
                String::new()
            )
        );
    }
}
