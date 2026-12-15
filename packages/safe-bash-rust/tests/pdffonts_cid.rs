use safe_bash_rust::MemoryVfs;
use safe_bash_rust::budget::ExecutionBudget;
use safe_bash_rust::commands::archive::try_run_archive_command;
use safe_bash_rust::vfs::fuse_runtime::{run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn rows(pdf: &[u8], flags: &[&str]) -> Vec<String> {
    let fs = MemoryVfs::new().fuse();
    run_fuse_future(write_fuse_file(&fs, b"/in.pdf", pdf, &Default::default())).unwrap();
    let mut args: Vec<String> = flags.iter().map(|flag| (*flag).into()).collect();
    args.push("/in.pdf".into());
    let result = try_run_archive_command(
        "pdffonts",
        &args,
        "",
        "/",
        &Default::default(),
        &fs,
        &ExecutionBudget::default(),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    assert!(result.stderr.is_empty(), "{}", result.stderr);
    result.stdout.lines().skip(2).map(str::to_owned).collect()
}

#[test]
fn embedded_cid_cff_fixtures_preserve_font_report_fields() {
    for (pdf, font, unicode) in [
        (
            include_bytes!("../../pdf-ast/src/fixtures/pdfjs-cff_bluescale_small_zones.pdf")
                .as_slice(),
            "PCJENN+SofiaPro-Regular",
            "no ",
        ),
        (
            include_bytes!("../../pdf-ast/src/fixtures/pdfjs-text_clip_cff_cid.pdf").as_slice(),
            "XTQOSZ+Reitam-Identity-H",
            "yes",
        ),
    ] {
        let expected = format!(
            "{font:<36} {:<17} {:<16} yes yes {unicode}      5  0",
            "CID Type 0C", "Identity-H"
        );
        assert_eq!(rows(pdf, &[]), [expected.as_str()]);
        assert_eq!(rows(pdf, &["-f", "1", "-l", "1"]), [expected.as_str()]);
        assert_eq!(rows(pdf, &["-loc"]), [format!("{expected} Embedded")]);
        assert!(rows(pdf, &["-subst"]).is_empty());
    }
}

#[test]
fn cid_font_types_page_selection_and_substitution_remain_distinct() {
    for (descendant, program, kind) in [
        (
            "CIDFontType0",
            "<< /Subtype /CIDFontType0C /Length 0 >>\nstream\n\nendstream",
            "CID Type 0C",
        ),
        (
            "CIDFontType0",
            "<< /Subtype 10 0 R /Length 0 >>\nstream\n\nendstream",
            "CID Type 0C",
        ),
        (
            "CIDFontType0",
            "<< /Subtype /OpenType /Length 0 >>\nstream\n\nendstream",
            "CID Type 0",
        ),
        (
            "CIDFontType0",
            "<< /Subtype /CIDFontType0C >>",
            "CID Type 0",
        ),
        (
            "CIDFontType2",
            "<< /Subtype /CIDFontType0C /Length 0 >>\nstream\n\nendstream",
            "CID TrueType",
        ),
    ] {
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".into(),
            "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 /MediaBox [0 0 40 80] >>".into(),
            "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> >>".into(),
            "<< /Type /Page /Parent 2 0 R /Resources << /Font << /F2 6 0 R >> >> >>".into(),
            "<< /Type /Font /Subtype /Type0 /BaseFont /ABCDEF+Example /Encoding /Identity-H /DescendantFonts [7 0 R] >>".into(),
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
            format!("<< /Type /Font /Subtype /{descendant} /FontDescriptor 8 0 R >>"),
            "<< /Type /FontDescriptor /FontFile3 9 0 R >>".into(),
            program.into(),
            "/CIDFontType0C".into(),
        ];
        let mut pdf = "%PDF-1.4\n".to_string();
        let mut offsets = Vec::new();
        for (index, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
        }
        let xref = pdf.len();
        writeln!(pdf, "xref\n0 11\n0000000000 65535 f ").unwrap();
        for offset in offsets {
            writeln!(pdf, "{offset:010} 00000 n ").unwrap();
        }
        writeln!(
            pdf,
            "trailer\n<< /Size 11 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
        )
        .unwrap();
        let pdf = pdf.as_bytes();
        let cid = format!(
            "{:<36} {kind:<17} {:<16} yes yes no       5  0",
            "ABCDEF+Example", "Identity-H"
        );
        let helvetica = format!(
            "{:<36} {:<17} {:<16} no  no  no       6  0",
            "Helvetica", "Type 1", "WinAnsi"
        );
        assert_eq!(rows(pdf, &[]), [cid.clone(), helvetica.clone()]);
        assert_eq!(rows(pdf, &["-l", "1"]), [cid]);
        assert_eq!(rows(pdf, &["-f", "2"]), [helvetica]);
        assert!(rows(pdf, &["-subst", "-l", "1"]).is_empty());
        let substitutes = rows(pdf, &["-subst"]);
        assert_eq!(substitutes, rows(pdf, &["-subst", "-f", "2"]));
        assert_eq!(
            substitutes,
            [format!(
                "{:<36}      6  0 {:<36} [unresolved]",
                "Helvetica", "[unresolved]"
            )]
        );
    }
}
