use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn pdf(x: i32, y: i32, rotation: u16, inherited: bool) -> Vec<u8> {
    let geometry = format!(
        "/MediaBox [{x} {y} {} {}] /Rotate {rotation}",
        x + 200,
        y + 100
    );
    let boxes = ["CropBox", "BleedBox", "TrimBox", "ArtBox"]
        .map(|key| format!("/{key} [{x} {y} {} {}]", x + 200, y + 100))
        .join(" ");
    let paint = format!("q 1 0 0 rg {} {} 25 35 re f Q\n", x + 160, y + 20);
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        format!(
            "<< /Type /Pages /Kids [3 0 R] /Count 1 {} >>",
            if inherited { &geometry } else { "" }
        ),
        format!(
            "<< /Type /Page /Parent 2 0 R {} {boxes} /Resources << >> /Contents 4 0 R /Annots [5 0 R] >>",
            if inherited { "" } else { &geometry }
        ),
        format!("<< /Length {} >>\nstream\n{paint}endstream", paint.len()),
        format!(
            "<< /Type /Annot /Subtype /Link /Rect [{} {} {} {}] >>",
            x + 160,
            y + 20,
            x + 185,
            y + 55
        ),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in &offsets[1..] {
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
fn flatten_rotation_preserves_offset_sheet_and_printed_mark() {
    for (x, y) in [(30, 20), (-70, -40), (0, 0)] {
        for rotation in [90, 180, 270] {
            for inherited in [false, true] {
                let fs = Arc::new(MemoryVfs::new());
                let original = pdf(x, y, rotation, inherited);
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/original.pdf",
                    &original,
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
                let result = shell
                    .exec(
                        "qpdf original.pdf --flatten-rotation --stream-data=uncompress result.pdf",
                    )
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                let output = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/result.pdf",
                    &Default::default(),
                ))
                .unwrap();
                let output = String::from_utf8_lossy(&output);
                let (page, note) = match rotation {
                    90 => ([y, x, y + 100, x + 200], [y + 20, x + 15, y + 55, x + 40]),
                    180 => ([x, y, x + 200, y + 100], [x + 15, y + 45, x + 40, y + 80]),
                    _ => ([y, x, y + 100, x + 200], [y + 45, x + 160, y + 80, x + 185]),
                };
                for key in [
                    "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox", "Rect",
                ] {
                    let [a, b, c, d] = if key == "Rect" { note } else { page };
                    assert!(
                        output.contains(&format!("/{key} [ {a} {b} {c} {d} ]")),
                        "{x},{y} rotation {rotation} inherited {inherited}: {output}"
                    );
                }
                let result = shell.exec("pdftoppm -cropbox -r 72 -singlefile -png result.pdf page && convert page.png page.ppm").unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                let ppm = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.ppm",
                    &Default::default(),
                ))
                .unwrap();
                let (w, h, expected) = match rotation {
                    90 => (100, 200, [20, 160, 55, 185]),
                    180 => (200, 100, [15, 20, 40, 55]),
                    _ => (100, 200, [45, 15, 80, 40]),
                };
                let header = format!("P6\n{w} {h}\n255\n");
                let pixels = ppm
                    .strip_prefix(header.as_bytes())
                    .expect("sheet dimensions");
                let mut bounds = [w, h, 0, 0];
                let mut area = 0;
                for (i, rgb) in pixels.as_chunks::<3>().0.iter().enumerate() {
                    if rgb[0] >= 160 && rgb[1] <= 60 && rgb[2] <= 60 {
                        area += 1;
                        bounds[0] = bounds[0].min(i % w);
                        bounds[1] = bounds[1].min(i / w);
                        bounds[2] = bounds[2].max(i % w + 1);
                        bounds[3] = bounds[3].max(i / w + 1);
                    }
                }
                assert_eq!(
                    (area, bounds),
                    (875, expected),
                    "{x},{y} rotation {rotation} inherited {inherited}"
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
            }
        }
    }
}
