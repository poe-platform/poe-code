use crate::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};

fn pdf(parts: &[&[u8]]) -> Vec<u8> {
    let refs = (0..parts.len()).map(|i| format!("{} 0 R", i + 5)).collect::<Vec<_>>().join(" ");
    let mut bodies = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents [{refs}] >>").into_bytes(),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_vec(),
    ];
    for (index, part) in parts.iter().enumerate() {
        let encoded = crate::commands::codecs::zlib_compress(part);
        let (filter, bytes) = if index % 2 == 0 { ("", *part) } else { ("/Filter /FlateDecode", encoded.as_slice()) };
        bodies.push([format!("<< {filter} /Length {} >>\nstream\n", bytes.len()).as_bytes(), bytes, b"\nendstream"].concat());
    }
    super::pdf_copy::write_objects("1.7", &bodies, 65536).unwrap()
}

const INLINE: &[u8] = b"q 20 0 0 20 0 0 cm BI /W 2 /H 2 /CS /RGB /BPC 8 /F /AHx ID\nff0000ffffff000000ff0000>\nEI Q\n";

#[test]
fn contents_sequence_keeps_painted_occurrences_across_pages_and_nested_forms() {
    let stream = |dict: &str, bytes: &[u8]| [format!("<< {dict} /Length {} >>\nstream\n", bytes.len()).as_bytes(), bytes, b"\nendstream"].concat();
    let page = b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /XObject << /R 6 0 R /B 7 0 R /Unused 8 0 R /Form 9 0 R /Nested 10 0 R >> >> /Contents [5 0 R 11 0 R] >>";
    let image = "/Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8";
    let input = super::pdf_copy::write_objects("1.7", &[
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>".to_vec(),
        page.to_vec(), page.to_vec(),
        stream("", b"/R Do /B Do /R Do /Form Do /Form Do "),
        stream(image, &[255, 0, 0]), stream(image, &[0, 0, 255]), stream(image, &[0, 255, 0]),
        stream("/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /XObject << /R 6 0 R /B 7 0 R >> >>", b"/R Do /B Do"),
        stream("/Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << /XObject << /Inner 9 0 R >> >>", b"/Inner Do /Inner Do"),
        stream("", b"/Nested Do /Nested Do"),
    ], 65536).unwrap();
    let (mut shell, _) = crate::Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    run_fuse_future(write_fuse_file(shell.fs().as_ref(), b"/in.pdf", &input, &Default::default())).unwrap();
    let result = shell.exec("pdfimages in.pdf image").unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let colors = [0, 1, 0, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1];
    for (index, color) in colors.iter().cycle().take(30).enumerate() {
        let output = run_fuse_future(read_fuse_file(shell.fs().as_ref(), format!("/image-{index:03}.ppm").as_bytes(), &Default::default())).unwrap();
        let rgb: &[u8] = if *color == 0 { &[255, 0, 0] } else { &[0, 0, 255] };
        assert_eq!(output, [b"P6\n1 1\n255\n".as_slice(), rgb].concat());
    }
    assert!(run_fuse_future(read_fuse_file(shell.fs().as_ref(), b"/image-030.ppm", &Default::default())).is_err());
}

#[test]
fn contents_sequence_inline_image_matches_joined_at_every_byte_boundary() {
    let (mut shell, _) = crate::Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    let mut listing = None;
    for split in 0..=INLINE.len() {
        let input = pdf(&[&INLINE[..split], &INLINE[split..]]);
        run_fuse_future(write_fuse_file(shell.fs().as_ref(), b"/in.pdf", &input, &Default::default())).unwrap();
        let result = shell.exec("pdfimages -list in.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "split {split}: {}", result.stderr);
        assert_eq!(listing.get_or_insert_with(|| result.stdout.clone()), &result.stdout);
        let result = shell.exec("pdfimages in.pdf image").unwrap();
        assert_eq!(result.exit_code, 0, "split {split}: {}", result.stderr);
        let output = run_fuse_future(read_fuse_file(shell.fs().as_ref(), b"/image-000.ppm", &Default::default())).unwrap();
        assert_eq!(output, [b"P6\n2 2\n255\n".as_slice(), &[255, 0, 0, 255, 255, 255, 0, 0, 0, 255, 0, 0]].concat());
    }
}

#[test]
fn contents_sequence_text_operands_and_actualtext_cross_boundaries() {
    let content = b"BT /F1 12 Tf 10 100 Td /Span << /ActualText (replacement) >> BDC (hidden) Tj EMC ET";
    let (mut shell, _) = crate::Shell::with_memory_fs();
    shell.exec("cd /").unwrap();
    for split in 0..=content.len() {
        let input = pdf(&[&content[..split], &content[split..]]);
        run_fuse_future(write_fuse_file(shell.fs().as_ref(), b"/in.pdf", &input, &Default::default())).unwrap();
        let result = shell.exec("pdftotext in.pdf -").unwrap();
        assert_eq!(result.exit_code, 0, "split {split}: {}", result.stderr);
        assert_eq!(result.stdout.trim(), "replacement", "split {split}");
    }
}

#[test]
fn contents_sequence_repeated_images_refuse_atomically_and_release_memory() {
    let input = pdf(&[INLINE, INLINE]);
    let (shell, _) = crate::Shell::with_memory_fs();
    let fs = shell.fs().as_ref();
    run_fuse_future(write_fuse_file(fs, b"/in.pdf", &input, &Default::default())).unwrap();
    for (maximum, cancelled, succeeds) in [(0, false, false), (1024, false, false), (16 * 1024 * 1024, true, false), (16 * 1024 * 1024, false, true)] {
        for path in [b"/image-000.ppm", b"/image-001.ppm"] {
            run_fuse_future(write_fuse_file(fs, path, b"KEEP", &Default::default())).unwrap();
        }
        let budget = crate::ExecutionBudget::new(crate::ShellLimits { max_memory_bytes: maximum, ..Default::default() }, None);
        if cancelled { budget.cancel_token.cancel(); }
        let result = super::super::cmd_media_doc("pdfimages", &["in.pdf".into(), "image".into()], "", "/", fs, &budget);
        assert_eq!(result.exit_code == 0, succeeds, "{}", result.stderr);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        for path in [b"/image-000.ppm", b"/image-001.ppm"] {
            let output = run_fuse_future(read_fuse_file(fs, path, &Default::default())).unwrap();
            if succeeds { assert!(output.starts_with(b"P6\n2 2\n255\n")); }
            else { assert_eq!(output, b"KEEP"); }
        }
        assert_eq!(run_fuse_future(read_fuse_file(fs, b"/in.pdf", &Default::default())).unwrap(), input);
    }
}
