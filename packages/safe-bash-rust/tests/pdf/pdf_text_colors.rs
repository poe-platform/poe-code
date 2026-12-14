use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::*;

fn pdf(stream: &str) -> Vec<u8> {
    let contents = format!(
        "<< /Length {} >>\nstream\n{stream}\nendstream",
        stream.len()
    );
    let form = "1 0 0 rg BT /F1 12 Tf 10 80 Td (Form) Tj ET";
    let form = format!(
        "<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Resources << /Font << /F1 5 0 R >> >> /Length {} >>\nstream\n{form}\nendstream",
        form.len()
    );
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /ColorSpace << /CS0 /DeviceRGB /CS1 /DeviceGray /Cycle /Cycle >> /XObject << /Fm 6 0 R >> >> >>",
        &contents,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        &form,
    ];
    let mut out = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = out.len();
    out.push_str("xref\n0 7\n0000000000 65535 f \n");
    for offset in &offsets[1..] {
        out.push_str(&format!("{offset:010} 00000 n \n"));
    }
    out.push_str(&format!(
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    out.into_bytes()
}

fn html(stream: &str) -> String {
    let (mut shell, fs) = Shell::with_memory_fs();
    run_fuse_future(write_fuse_file(&fs.fuse(), b"/in.pdf", &pdf(stream), &Default::default())).unwrap();
    let result = shell.exec("pdftohtml -xml -i -zoom 1 -stdout /in.pdf").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    result.stdout
}

#[test]
fn unsupported_fill_colors_preserve_text_geometry() {
    for color in ["/Pattern cs /P1 scn", "1 0 0 rg /Cycle cs 0.5 scn", "1 rg", "cs"] {
        let xml = html(&format!("{color} BT /F1 12 Tf 20 40 Td (Visible) Tj ET"));
        assert!(xml.contains("left=\"20\""), "{color}: {xml}");
        assert!(xml.contains(">Visible</text>"), "{color}: {xml}");
    }
}

#[test]
fn named_device_fill_colors_use_resource_aliases() {
    let xml = html("/CS0 cs 1 0 0 scn BT /F1 12 Tf 20 40 Td (Red) Tj ET");
    assert!(xml.contains("color=\"#ff0000\""), "{xml}");
    let xml = html("1 0 0 rg /CS1 cs 0.5 scn BT /F1 12 Tf 20 40 Td (Gray) Tj ET");
    assert!(xml.contains("color=\"#7f7f7f\""), "{xml}");
}

#[test]
fn form_fill_color_does_not_leak_into_page_text() {
    let xml = html("/Fm Do BT /F1 12 Tf 20 40 Td (Page) Tj ET");
    assert!(xml.contains("id=\"0\" size=\"12\" family=\"Helvetica\" color=\"#ff0000\""), "{xml}");
    assert!(xml.contains("color=\"#000000\""), "{xml}");
    assert!(xml.contains("font=\"1\">Page</text>"), "{xml}");
}

#[test]
fn adjacent_text_preserves_each_fill_color() {
    let xml = html("BT /F1 12 Tf 20 40 Td (Black) Tj 1 0 0 rg (Red) Tj ET");
    assert!(xml.contains("color=\"#000000\""), "{xml}");
    assert!(xml.contains("color=\"#ff0000\""), "{xml}");
    assert!(xml.contains("font=\"0\">Black</text>"), "{xml}");
    assert!(xml.contains("font=\"1\">Red</text>"), "{xml}");
}

#[test]
fn malformed_fill_operators_preserve_the_previous_color_space() {
    for invalid in ["1 rg", "cs", "/Missing cs"] {
        let xml = html(&format!("0 g {invalid} 0.5 scn BT /F1 12 Tf 20 40 Td (Gray) Tj ET"));
        assert!(xml.contains("color=\"#7f7f7f\""), "{invalid}: {xml}");
    }
}
