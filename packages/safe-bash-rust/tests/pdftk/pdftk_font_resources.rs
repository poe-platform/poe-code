use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::io::Write;

fn input(key: &str, dr_owner: usize, da_owner: usize, embedded: bool) -> Vec<u8> {
    let dr = format!("/DR << /Font << /{key} 5 0 R >> >>");
    let da = format!("/DA (/{key} 12 Tf 0.2 0.3 0.4 rg)");
    let attrs = |owner| {
        format!(
            "{} {}",
            if dr_owner == owner { &dr } else { "" },
            if da_owner == owner { &da } else { "" }
        )
    };
    let font = if embedded {
        "<< /Type /Font /Subtype /TrueType /BaseFont /DejaVuSans /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [ 40 /M 77 /.notdef ] >> /FirstChar 40 /LastChar 40 /Widths [ 900 ] /FontDescriptor 10 0 R >>"
    } else {
        "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>"
    };
    let mut objects = vec![
        format!(
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] {} >> >>",
            attrs(0)
        )
        .into_bytes(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 180] /Resources << >> /Annots [9 0 R] >>"
            .to_vec(),
        format!("<< /T (root) /Kids [7 0 R] {} >>", attrs(1)).into_bytes(),
        font.as_bytes().to_vec(),
        b"null".to_vec(),
        format!("<< /T (branch) /Parent 4 0 R /Kids [8 0 R] {} >>", attrs(2)).into_bytes(),
        format!(
            "<< /FT /Tx /T (field) /Parent 7 0 R /Kids [9 0 R] /Q 2 {} >>",
            attrs(3)
        )
        .into_bytes(),
        format!(
            "<< /Type /Annot /Subtype /Widget /Parent 8 0 R /Rect [30 80 230 150] {} >>",
            attrs(4)
        )
        .into_bytes(),
    ];
    if embedded {
        let program = include_bytes!("../../../pdf-ast-rust/src/fonts/DejaVuSans.ttf");
        objects.push(b"<< /Type /FontDescriptor /FontName /DejaVuSans /Flags 32 /FontBBox [-1021 -463 1793 1232] /ItalicAngle 0 /Ascent 928 /Descent -236 /CapHeight 729 /StemV 80 /MissingWidth 200 /FontFile2 11 0 R >>".to_vec());
        let mut stream = format!(
            "<< /Length {} /Length1 {} >>\nstream\n",
            program.len(),
            program.len()
        )
        .into_bytes();
        stream.extend(program);
        stream.extend(b"\nendstream");
        objects.push(stream);
    }
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj", i + 1).unwrap();
        pdf.extend(object);
        pdf.extend(b"\nendobj\n");
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf
}

fn fill(original: &[u8]) -> Vec<u8> {
    let (mut shell, fs) = Shell::with_memory_fs();
    for (path, bytes) in [
        (b"/in".as_slice(), original),
        (b"/fields", b"root.branch.field=MMMM BBBB"),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell
        .exec("pdftk /in fill_form /fields output /filled uncompress")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
        original
    );
    run_fuse_future(read_fuse_file(&fs.fuse(), b"/filled", &Default::default())).unwrap()
}

#[test]
fn courier_resource_aliases_resolve_through_field_ancestors_and_defaults() {
    for dr_owner in 0..=4 {
        for da_owner in 0..=4 {
            for key in ["F1", "Courier"] {
                let output = fill(&input(key, dr_owner, da_owner, false));
                let output = String::from_utf8_lossy(&output);
                assert!(output.contains("/V (MMMM BBBB)"), "{output}");
                let appearance = output
                    .split("endobj")
                    .find(|object| object.contains("/BBox [ 0 0 200 70 ]"))
                    .expect("widget appearance");
                assert!(
                    appearance.contains("/F1 5 0 R"),
                    "DR={dr_owner} DA={da_owner} key={key}: {output}"
                );
                assert!(
                    appearance.contains("0.2 0.3 0.4 rg /F1 12 Tf 133.2 31.226 Td (MMMM BBBB) Tj"),
                    "DR={dr_owner} DA={da_owner} key={key}: {output}"
                );
            }
        }
    }
}

#[test]
fn inherited_embedded_font_preserves_program_encoding_and_metrics() {
    let output = fill(&input("Custom", 1, 1, true));
    let text = String::from_utf8_lossy(&output);
    for expected in [
        "/F1 5 0 R",
        "/Subtype /TrueType",
        "/BaseFont /DejaVuSans",
        "/FontDescriptor 10 0 R",
        "/FontFile2 11 0 R",
        "/Differences [ 40 /M 77 /.notdef ]",
        "/Widths [ 900 ]",
        "142.8 29.432 Td (\\(\\(\\(\\( BBBB) Tj",
    ] {
        assert!(text.contains(expected), "missing {expected}");
    }
    let program = include_bytes!("../../../pdf-ast-rust/src/fonts/DejaVuSans.ttf");
    assert!(output.windows(program.len()).any(|bytes| bytes == program));
}
