use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn index(items: &[&[u8]]) -> Vec<u8> {
    let mut bytes = (items.len() as u16).to_be_bytes().to_vec();
    if items.is_empty() {
        return bytes;
    }
    bytes.push(1);
    let mut offset = 1;
    bytes.push(offset);
    for item in items {
        offset += item.len() as u8;
        bytes.push(offset);
    }
    for item in items {
        bytes.extend_from_slice(item);
    }
    bytes
}

// CFF 1.0: .notdef, fi and fl; byte codes 2 and 3 select SIDs 109 and 110.
fn cff(charset: &[u8], encoding: &[u8], strings: &[&[u8]], glyphs: usize) -> Vec<u8> {
    let mut bytes = vec![1, 0, 4, 4];
    bytes.extend(index(&[b"Ligatures"]));
    let top_at = bytes.len();
    bytes.extend(index(&[&[
        29, 0, 0, 0, 0, 15, 29, 0, 0, 0, 0, 16, 29, 0, 0, 0, 0, 17,
    ]]));
    bytes.extend(index(strings)); // String INDEX
    bytes.extend(index(&[])); // Global Subr INDEX
    let charset_at = if charset.is_empty() {
        0
    } else {
        bytes.len() as u32
    };
    bytes.extend(charset);
    let encoding_at = if encoding.is_empty() {
        0
    } else {
        bytes.len() as u32
    };
    bytes.extend(encoding);
    let charstrings = bytes.len() as u32;
    bytes.extend(index(&vec![&[14][..]; glyphs]));
    for (i, value) in [charset_at, encoding_at, charstrings].iter().enumerate() {
        let at = top_at + 6 + i * 6;
        bytes[at..at + 4].copy_from_slice(&value.to_be_bytes());
    }
    bytes
}
fn stream(bytes: &[u8], extra: &str) -> Vec<u8> {
    [
        format!("<< /Length {} {extra} >>\nstream\n", bytes.len()).as_bytes(),
        bytes,
        b"\nendstream",
    ]
    .concat()
}
fn pdf(font: &[u8], encoding: &str, content: &str, unicode: bool) -> Vec<u8> {
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] /MediaBox [0 0 200 100] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>".to_vec(),
        stream(format!("BT /F1 24 Tf 1 0 0 1 20 50 Tm <{content}> Tj ET").as_bytes(), ""),
        format!("<< /Type /Font /Subtype /Type1 /BaseFont /Subset+Times-Roman /FirstChar 2 /LastChar 3 /Widths [500 500] /FontDescriptor 6 0 R {encoding} {} >>", if unicode { "/ToUnicode 8 0 R" } else { "" }).into_bytes(),
        b"<< /Type /FontDescriptor /FontName /Subset+Times-Roman /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 700 /Descent -200 /CapHeight 700 /StemV 80 /FontFile3 7 0 R >>".to_vec(),
        stream(font, "/Subtype /Type1C"),
        stream(b"begincmap 1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfchar <02> <0058> <03> <FB02> endbfchar endcmap", ""),
    ];
    let mut bytes = b"%PDF-1.7\n".to_vec();
    let mut offsets = vec![0];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.extend(format!("{} 0 obj\n", i + 1).bytes());
        bytes.extend(body);
        bytes.extend(b"\nendobj\n");
    }
    let xref = bytes.len();
    bytes.extend(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).bytes());
    for offset in &offsets[1..] {
        bytes.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    bytes.extend(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        )
        .bytes(),
    );
    bytes
}
fn check(bytes: &[u8], expected: &str) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        bytes,
        &Default::default(),
    ))
    .unwrap();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for command in [
        "pdftotext",
        "pdftotext -raw",
        "pdftotext -layout",
        "pdftotext -bbox",
        "pdftotext -bbox-layout",
        "pdftotext -tsv",
        "pdftohtml -stdout",
        "pdftohtml -xml -stdout",
    ] {
        let result = sh.exec(&format!("{command} /input.pdf -")).unwrap();
        assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
        assert!(
            result.stdout.contains(expected),
            "{command}: expected {expected:?}, got {:?}",
            result.stdout
        );
        if !expected.contains(['\u{2}', '\u{3}']) {
            assert!(!result.stdout.contains(['\u{2}', '\u{3}']));
        }
    }
}
#[test]
fn implicit_type1c_encoding_extracts_ligatures_in_text_spatial_and_html_modes() {
    check(
        &pdf(
            &cff(&[0, 0, 109, 0, 110], &[0, 2, 2, 3], &[], 3),
            "",
            "0203",
            false,
        ),
        "fifl",
    );
}
#[test]
fn explicit_to_unicode_takes_precedence_without_normalizing_its_ligatures() {
    check(
        &pdf(
            &cff(&[0, 0, 109, 0, 110], &[0, 2, 2, 3], &[], 3),
            "/Encoding << /Differences [2 /A /B] >>",
            "0203",
            true,
        ),
        "Xﬂ",
    );
}
#[test]
fn explicit_winansi_preserves_ordinary_control_bytes() {
    check(
        &pdf(
            &cff(&[0, 0, 109, 0, 110], &[0, 2, 2, 3], &[], 3),
            "/Encoding /WinAnsiEncoding",
            "0203",
            false,
        ),
        "\u{2}\u{3}",
    );
}
#[test]
fn encoding_differences_override_the_embedded_encoding() {
    check(
        &pdf(
            &cff(&[0, 0, 109, 0, 110], &[0, 2, 2, 3], &[], 3),
            "/Encoding << /Differences [2 /A] >>",
            "0203",
            false,
        ),
        "Afl",
    );
    check(
        &pdf(
            &cff(&[0, 0, 109, 0, 110], &[0, 2, 2, 3], &[], 3),
            "/Encoding << /BaseEncoding /WinAnsiEncoding /Differences [2 /A] >>",
            "0242",
            false,
        ),
        "AB",
    );
}

#[test]
fn cff_charset_ranges_encoding_ranges_and_supplements() {
    for charset in [
        &[0, 0, 109, 0, 110][..],
        &[1, 0, 109, 1],
        &[2, 0, 109, 0, 1],
    ] {
        for encoding in [
            &[0, 2, 2, 3][..],
            &[1, 1, 2, 1],
            &[128, 2, 3, 2, 2, 2, 0, 109, 3, 0, 110],
        ] {
            check(
                &pdf(&cff(charset, encoding, &[], 3), "", "0203", false),
                "fifl",
            );
        }
    }
}
#[test]
fn custom_glyph_names_expand_sequences_without_normalizing_other_characters() {
    let font = cff(
        &[0, 1, 135, 1, 136, 1, 137],
        &[0, 3, 2, 3, 4],
        &[b"f_f_i", b"u1F600", b"uni212B"],
        4,
    );
    check(&pdf(&font, "", "020304", false), "ffi😀Å");
}
#[test]
fn predefined_cff_charset_and_standard_encoding() {
    check(&pdf(&cff(&[], &[], &[], 111), "", "AEAF", false), "fifl");
}
#[test]
fn existing_embedded_type1c_document_keeps_semantic_ligatures() {
    check(
        include_bytes!("../../../safe-bash-command-pdftotext/src/fixtures/type1c-ligature.pdf"),
        "notification",
    );
}
#[test]
fn malformed_embedded_encoding_fails_before_replacing_output() {
    let valid = cff(&[0, 0, 109, 0, 110], &[0, 2, 2, 3], &[], 3);
    let mut malformed = (0..valid.len())
        .map(|end| valid[..end].to_vec())
        .collect::<Vec<_>>();
    malformed.push(cff(&[1, 255, 255, 1], &[0, 2, 2, 3], &[], 3));
    malformed.push(cff(&[0, 0, 109, 0, 110], &[1, 1, 255, 1], &[], 3));
    malformed.push(cff(&[0, 0, 109, 0, 110], &[128, 0, 1, 2, 0, 100], &[], 3));
    let fs = MemoryVfs::new();
    let mut sh = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for font in malformed {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &pdf(&font, "", "0203", false),
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "pdftotext",
            "pdftotext -raw",
            "pdftotext -layout",
            "pdftotext -bbox",
            "pdftotext -tsv",
            "pdftohtml -stdout",
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/keep.txt",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            let result = sh.exec(&format!("{command} /input.pdf /keep.txt")).unwrap();
            assert_ne!(result.exit_code, 0, "{command}: accepted {font:?}");
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/keep.txt",
                    &Default::default()
                ))
                .unwrap(),
                b"KEEP"
            );
        }
    }
}

#[test]
fn original_pdfbox_document_preserves_ligature_text_without_controls() {
    check(
        include_bytes!("../../../pdf-ast/src/fixtures/pdfbox-3044-ligatures.pdf"),
        "identification",
    );
}
