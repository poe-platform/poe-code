use svg_renderer_rust::{pdf, png, raster::Image};

#[test]
fn png_matches_a_recorded_compressed_rgba_artifact() {
    // Recorded using Node zlib level 6; independent PNG chunk CRCs.
    let reference = [
        137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6,
        0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 207, 192, 240,
        31, 0, 5, 0, 1, 255, 137, 153, 61, 29, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ];
    let image = Image {
        width: 1,
        height: 1,
        rgba: vec![255, 0, 0, 255],
    };
    assert_eq!(png::encode(&image, 1000, None).unwrap(), reference);
    assert!(png::encode(&image, reference.len() - 1, None).is_err());
    let image = Image {
        width: 1,
        height: 1,
        rgba: vec![],
    };
    assert!(png::encode(&image, 1000, None).is_err());
}

#[test]
fn png_ppi_metadata_and_pdf_transparency_are_retained() {
    let image = Image {
        width: 2,
        height: 1,
        rgba: vec![255, 0, 0, 255, 0, 0, 255, 128],
    };
    let png = png::encode(&image, 1000, Some(144.)).unwrap();
    let at = png.windows(4).position(|b| b == b"pHYs").unwrap();
    assert_eq!(
        u32::from_be_bytes(png[at + 4..at + 8].try_into().unwrap()),
        5669
    );
    let pdf = pdf::encode(&image, 72., 36., 10000).unwrap();
    let text = String::from_utf8_lossy(&pdf);
    assert!(text.starts_with("%PDF-1.4"));
    assert!(text.contains("/MediaBox [0 0 72 36]"));
    assert!(text.contains("/SMask 5 0 R"));
    assert!(text.contains("/ColorSpace /DeviceGray"));
    assert!(text.ends_with("%%EOF\n"));
    // Every xref offset must point to its corresponding object declaration.
    let xref = text.rfind("\nxref\n").unwrap() + 1;
    let entries: Vec<_> = text[xref..].lines().skip(3).take(6).collect();
    for (i, entry) in entries.iter().enumerate() {
        let offset: usize = entry[..10].parse().unwrap();
        assert!(pdf[offset..].starts_with(format!("{} 0 obj\n", i + 1).as_bytes()));
    }
    assert!(pdf::encode(&image, 72., 36., pdf.len() - 1).is_err());
    assert!(pdf::encode(&image, f64::NAN, 36., 10000).is_err());
}

#[test]
fn repeated_chart_pixels_use_bounded_compressed_output() {
    let image = Image {
        width: 100,
        height: 100,
        rgba: vec![255; 40_000],
    };
    let png = png::encode(&image, 2000, None).unwrap();
    assert!(png.len() < 2000);
    let pdf = pdf::encode(&image, 100., 100., 2000).unwrap();
    assert!(pdf.len() < 2000);
}
