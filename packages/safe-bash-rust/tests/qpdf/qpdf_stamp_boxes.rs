use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn pdf(page_boxes: &str, parent_boxes: &str, paint: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        format!("<< /Type /Pages /Kids [3 0 R] /Count 1 {parent_boxes} >>"),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] {page_boxes} /Resources << >> /Contents 4 0 R >>"
        ),
        format!("<< /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
        "[70 50 190 110]".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn qpdf_scales_centers_and_clips_the_effective_print_box() {
    // Bounds in a 200x200 rendering, in top-left raster coordinates. The asymmetric trim
    // shifts the original 15x15 mark 30 points left and 20 points up.
    // Qualified independently with native qpdf and Poppler.
    for (source_boxes, source_parent, destination_boxes, paint, expected) in [
        (
            "/TrimBox [70 50 190 110]",
            "",
            "",
            "95 95 15 15 re f",
            Some([65, 70, 80, 85]),
        ),
        (
            "/TrimBox [70 50 190 110] /Rotate 90",
            "",
            "",
            "95 95 15 15 re f",
            Some([115, 65, 130, 80]),
        ),
        (
            "/TrimBox 5 0 R",
            "",
            "",
            "95 95 15 15 re f",
            Some([65, 70, 80, 85]),
        ),
        (
            "/CropBox [70 50 190 110]",
            "",
            "",
            "95 95 15 15 re f",
            Some([65, 70, 80, 85]),
        ),
        (
            "",
            "/CropBox [70 50 190 110]",
            "",
            "95 95 15 15 re f",
            Some([65, 70, 80, 85]),
        ),
        ("", "", "", "95 95 15 15 re f", Some([95, 90, 110, 105])),
        (
            "/CropBox [0 0 100 100] /UserUnit 2",
            "",
            "",
            "10 10 20 20 re f",
            Some([20, 140, 60, 180]),
        ),
        (
            "/CropBox [0 0 100 100]",
            "",
            "/UserUnit 2",
            "10 10 20 20 re f",
            Some([80, 110, 90, 120]),
        ),
        (
            "/CropBox [0 0 100 100] /UserUnit 2",
            "",
            "/UserUnit 2",
            "10 10 20 20 re f",
            Some([60, 120, 80, 140]),
        ),
        (
            "/CropBox [0 0 100 100] /UserUnit 4",
            "",
            "",
            "10 10 20 20 re f",
            Some([20, 140, 60, 180]),
        ),
        (
            "/TrimBox [70 50 190 110] /CropBox [0 0 200 200]",
            "",
            "",
            "95 95 15 15 re f",
            Some([65, 70, 80, 85]),
        ),
        (
            "/TrimBox [70 50 190 110]",
            "",
            "/TrimBox [10 20 130 80]",
            "95 95 15 15 re f",
            Some([35, 120, 50, 135]),
        ),
        (
            "/TrimBox [70 50 190 110]",
            "",
            "/CropBox [10 20 130 80]",
            "95 95 15 15 re f",
            Some([35, 120, 50, 135]),
        ),
        ("/TrimBox [70 50 190 110]", "", "", "20 20 15 15 re f", None),
        (
            "/TrimBox [70 50 190 110]",
            "",
            "",
            "60 95 30 30 re f",
            Some([40, 70, 60, 85]),
        ),
    ] {
        for layer in ["overlay", "underlay"] {
            let fs = Arc::new(MemoryVfs::new());
            // A blue destination mark detects a source clip leaking into the
            // destination layer, especially when drawing an underlay first.
            // Keep the mark away from the stamp after QPDF centers the target
            // Form's asymmetric print box in its MediaBox.
            let mark = if destination_boxes.contains("Box") {
                "0 0 1 rg 80 25 5 5 re f"
            } else {
                "0 0 1 rg 15 25 5 5 re f"
            };
            let original = pdf(destination_boxes, "", mark);
            let stamp = pdf(
                source_boxes,
                source_parent,
                &format!("q 1 0 0 rg {paint} Q"),
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/original.pdf",
                &original,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/stamp.pdf",
                &stamp,
                &Default::default(),
            ))
            .unwrap();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            for command in [
                format!("qpdf original.pdf --{layer} stamp.pdf -- result.pdf"),
                "pdftoppm -scale-to 200 -png -singlefile result.pdf rendered".into(),
                "convert rendered.png rendered.ppm".into(),
            ] {
                let result = shell.exec(&command).unwrap();
                assert_eq!(
                    (result.exit_code, result.stderr.as_str()),
                    (0, ""),
                    "{command}"
                );
            }
            let ppm = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/rendered.ppm",
                &Default::default(),
            ))
            .unwrap();
            let pixels = ppm.strip_prefix(b"P6\n200 200\n255\n").unwrap();
            let mut bounds = [200, 200, 0, 0];
            let mut red = 0;
            let mut blue = 0;
            for (i, pixel) in pixels.as_chunks::<3>().0.iter().enumerate() {
                if pixel[0] >= 160 && pixel[1] <= 60 && pixel[2] <= 60 {
                    bounds[0] = bounds[0].min(i % 200);
                    bounds[1] = bounds[1].min(i / 200);
                    bounds[2] = bounds[2].max(i % 200 + 1);
                    bounds[3] = bounds[3].max(i / 200 + 1);
                    red += 1;
                }
                if pixel[2] >= 160 && pixel[0] <= 60 && pixel[1] <= 60 {
                    blue += 1;
                }
            }
            assert_eq!(
                if red == 0 { None } else { Some(bounds) },
                expected,
                "{layer}: source {source_boxes} parent {source_parent} destination {destination_boxes} paint {paint}"
            );
            if let Some([x0, y0, x1, y1]) = expected {
                assert_eq!(red, (x1 - x0) * (y1 - y0));
            }
            assert_eq!(
                blue, 25,
                "{layer}: source {source_boxes} destination {destination_boxes}: target mark"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/original.pdf",
                    &Default::default()
                ))
                .unwrap(),
                original
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/stamp.pdf",
                    &Default::default()
                ))
                .unwrap(),
                stamp
            );
        }
    }
}
