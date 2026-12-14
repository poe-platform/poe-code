use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

// Counterrotate the content so every fixture displays the same upright page.
fn page(rotation: i32, origin: (i32, i32), inherited: bool) -> Vec<u8> {
    let (x, y) = origin;
    let (w, h, matrix) = match rotation.rem_euclid(360) {
        90 => (200, 120, format!("0 1 -1 0 {} {y}", x + 200)),
        180 => (120, 200, format!("-1 0 0 -1 {} {}", x + 120, y + 200)),
        270 => (200, 120, format!("0 -1 1 0 {x} {}", y + 120)),
        _ => (120, 200, format!("1 0 0 1 {x} {y}")),
    };
    let bounds = match rotation.rem_euclid(360) {
        90 => [x + 48, y + 20, x + 62, y + 94],
        180 => [x + 26, y + 48, x + 100, y + 62],
        270 => [x + 138, y + 26, x + 152, y + 100],
        _ => [x + 20, y + 138, x + 94, y + 152],
    };
    let attrs = format!("/MediaBox [{x} {y} {} {}] /Rotate {rotation}", x + w, y + h);
    let stream = format!(
        "q {matrix} cm BT /F1 12 Tf 20 140 Td (LANDSCAPE) Tj ET q 30 0 0 20 30 40 cm /Im Do Q Q"
    );
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        format!("<< /Type /Pages /Count 1 /Kids [3 0 R] {} >>", if inherited { &attrs } else { "" }),
        format!("<< /Type /Page /Parent 2 0 R {} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /XObject << /Im 6 0 R >> >> /Annots [7 0 R] >>", if inherited { "" } else { &attrs }),
        format!("<< /Length {} >>\nstream\n{stream}\nendstream", stream.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
        "<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Length 12 >>\nstream\nabcdefghijkl\nendstream".to_string(),
        format!("<< /Type /Annot /Subtype /Link /Rect [{} {} {} {}] /Border [0 0 0] /A << /S /URI /URI (https://example.com/) >> >>", bounds[0], bounds[1], bounds[2], bounds[3]),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = pdf.len();
    pdf.push_str(&format!(
        "xref\n0 {}\n0000000000 65535 f \n",
        objects.len() + 1
    ));
    for offset in offsets {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    ));
    pdf.into_bytes()
}

fn export(pdf: &[u8], flags: &str) -> String {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        pdf,
        &Default::default(),
    ))
    .unwrap();
    let result = shell
        .exec(&format!("pdftohtml -stdout {flags} /in.pdf"))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    result.stdout
}

fn check_display(pdf: &[u8], pages: usize, linked: bool) {
    // Poppler 24.02 recorded geometry at zoom 1: page 120x200, text
    // (20,51,73,11), image (30,140,30,20). Scale before rounding.
    for (zoom, width, height, left, top, text_width, text_height) in [
        (1., 120, 200, 20, 51, 73, 11),
        (2., 240, 400, 40, 103, 145, 22),
        (0.5, 60, 100, 10, 26, 36, 6),
    ] {
        let xml = export(pdf, &format!("-xml -zoom {zoom}"));
        assert_eq!(
            xml.matches(&format!("height=\"{height}\" width=\"{width}\""))
                .count(),
            pages,
            "{xml}"
        );
        assert_eq!(xml.matches(&format!("<text top=\"{top}\" left=\"{left}\" width=\"{text_width}\" height=\"{text_height}\"")).count(), pages, "{xml}");
        assert_eq!(
            xml.matches(&format!(
                "<image top=\"{}\" left=\"{}\" width=\"{}\" height=\"{}\"",
                140. * zoom,
                30. * zoom,
                30. * zoom,
                20. * zoom
            ))
            .count(),
            pages,
            "{xml}"
        );
        let html = export(pdf, &format!("-s -noframes -zoom {zoom}"));
        assert_eq!(
            html.matches(&format!(
                "position:relative;width:{width}px;height:{height}px;"
            ))
            .count(),
            pages,
            "{html}"
        );
        assert_eq!(
            html.matches(&format!(
                "width=\"{width}\" height=\"{height}\" style=\"position:absolute;left:0px;top:0px;"
            ))
            .count(),
            pages,
            "{html}"
        );
        assert_eq!(
            html.matches(&format!("top:{top}px;left:{left}px;")).count(),
            pages,
            "{html}"
        );
        if linked {
            for output in [&xml, &html] {
                assert!(
                    output.contains("<a href=\"https://example.com/\">LANDSCAPE</a>"),
                    "{output}"
                );
            }
        }
    }
}

#[test]
fn landscape_pair_has_identical_displayed_geometry() {
    check_display(include_bytes!("fixtures/pdftohtml-display.pdf"), 2, false);
}

#[test]
fn quarter_turns_preserve_text_images_links_and_zoom() {
    for rotation in [0, 90, 180, 270, -90, 450] {
        check_display(&page(rotation, (0, 0), false), 1, true);
    }
}

#[test]
fn translated_media_origins_preserve_displayed_geometry() {
    for rotation in [0, 90, 180, 270] {
        check_display(&page(rotation, (20, -10), false), 1, true);
    }
}

#[test]
fn inherited_rotation_and_media_origin_preserve_displayed_geometry() {
    for rotation in [0, 90, 180, 270] {
        check_display(&page(rotation, (-20, 10), true), 1, true);
    }
}
