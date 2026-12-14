use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

fn document(stream: &str, font: &str, extra: &[String]) -> Vec<u8> {
    let contents = format!(
        "<< /Length {} >>\nstream\n{stream}\nendstream",
        stream.len()
    );
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 150] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        &contents,
        font,
    ];
    objects.extend(extra.iter().map(String::as_str));
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in &offsets[1..] {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    out.into_bytes()
}

fn extract(bytes: &[u8], mode: &str) -> String {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let args: Vec<_> = mode
        .split_whitespace()
        .chain(["/input.pdf", "-"])
        .map(str::to_owned)
        .collect();
    let result = try_run_archive_command(
        "pdftotext",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{mode}: {}", result.stderr);
    result.stdout
}

const WINANSI: &str =
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";

#[test]
fn overlaid_acute_matches_ts_poppler_in_all_text_modes_and_rotations() {
    // TS/Poppler semantics: PDFium retains the spacing acute even when overlaid.
    for matrix in ["1 0 0 1", "0 1 -1 0", "-1 0 0 -1", "0 -1 1 0"] {
        for (offset, expected) in [(0, "e\u{301}"), (1, "e\u{301}"), (4, "e´"), (10, "e´")] {
            let bytes = document(
                &format!("BT /F1 12 Tf {matrix} 100 75 Tm (e) Tj {offset} 0 Td <B4> Tj ET"),
                WINANSI,
                &[],
            );
            for mode in ["", "-layout", "-raw"] {
                assert_eq!(
                    extract(&bytes, mode).replace(char::is_whitespace, ""),
                    expected,
                    "{matrix}, {offset}, {mode}"
                );
            }
        }
    }
}

#[test]
fn overlaid_acute_real_world_fixture_matches_existing_ts_behavior() {
    let bytes = include_bytes!("../../pdf-ast/src/fixtures/overlaid-acute.pdf");
    for mode in ["", "-layout", "-raw"] {
        assert_eq!(
            extract(bytes, mode).trim_end_matches(['\n', '\x0c']),
            "Mede\u{301}cins",
            "{mode}"
        );
    }
}

#[test]
fn overlaid_acute_preserves_actualtext_unrelated_marks_and_nonletters() {
    for (content, expected) in [
        (
            "(e) Tj 1 0 Td /Span << /ActualText <FEFF00B4> >> BDC <B4> Tj EMC",
            "e´",
        ),
        (
            "/Span << /ActualText (e) >> BDC (e) Tj EMC 1 0 Td <B4> Tj",
            "e´",
        ),
        (
            "/Span << /ActualText <FEFF006500B4> >> BDC (e) Tj 1 0 Td <B4> Tj EMC",
            "e´",
        ),
        ("(1) Tj 1 0 Td <B4> Tj", "1´"),
        ("(e) Tj 1 0 Td (x) Tj", "ex"),
        ("(e) Tj 1 0 Td <A8> Tj", "e¨"),
        ("(e) Tj 1 2 Td <B4> Tj", "e´"),
        ("(e) Tj 0 -1 1 0 101 75 Tm <B4> Tj", "e´"),
    ] {
        let bytes = document(
            &format!("BT /F1 12 Tf 100 75 Td {content} ET"),
            WINANSI,
            &[],
        );
        for mode in ["", "-layout", "-raw"] {
            let text = extract(&bytes, mode);
            // Reading order for unrelated rotated/raised glyphs is independent.
            let mut actual: Vec<_> = text.chars().filter(|c| !c.is_whitespace()).collect();
            let mut expected: Vec<_> = expected.chars().collect();
            actual.sort_unstable();
            expected.sort_unstable();
            assert_eq!(actual, expected, "{content}, {mode}");
        }
    }
}

#[test]
fn overlaid_acute_keeps_tounicode_mapping_and_base_selection_bounds() {
    for mapping in ["00B4", "0301", "0078", "00660069"] {
        let cmap = format!(
            "begincmap 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <65> <0065> <B4> <{mapping}> endbfchar endcmap"
        );
        let extra = [format!(
            "<< /Length {} >>\nstream\n{cmap}\nendstream",
            cmap.len()
        )];
        let font = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 6 0 R >>";
        let bytes = document(
            "BT /F1 12 Tf 100 75 Td (e) Tj 1 0 Td <B4> Tj ET",
            font,
            &extra,
        );
        for mode in ["", "-layout", "-raw"] {
            let expected = match mapping {
                "00B4" | "0301" => "e\u{301}",
                "0078" => "ex",
                _ => "efi",
            };
            assert_eq!(
                extract(&bytes, mode).trim_end_matches(['\n', '\x0c']),
                expected,
                "{mapping}, {mode}"
            );
        }
    }
    let base = document("BT /F1 12 Tf 100 75 Td (e) Tj ET", WINANSI, &[]);
    let overlay = document(
        "BT /F1 12 Tf 100 75 Td (e) Tj 1 0.5 Td <B4> Tj ET",
        WINANSI,
        &[],
    );
    for mode in ["-bbox", "-bbox-layout", "-tsv"] {
        assert_eq!(
            extract(&overlay, mode),
            extract(&base, mode)
                .replace("e</word>", "e\u{301}</word>")
                .replace("\te\n", "\te\u{301}\n"),
            "{mode}"
        );
    }
}
