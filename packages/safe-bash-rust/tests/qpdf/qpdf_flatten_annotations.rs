use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn annotation_appearances_start_with_initial_page_graphics_state() {
    for (name, input) in [
        (
            "ctm",
            include_bytes!("../fixtures/qpdf-state-ctm.pdf").as_slice(),
        ),
        (
            "clip",
            include_bytes!("../fixtures/qpdf-state-clip.pdf").as_slice(),
        ),
        (
            "restored",
            include_bytes!("../fixtures/qpdf-state-restored.pdf").as_slice(),
        ),
        (
            "stroke",
            include_bytes!("../fixtures/qpdf-state-stroke.pdf").as_slice(),
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            input,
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
            "qpdf input.pdf --flatten-annotations=all --stream-data=uncompress out.pdf",
            "pdftoppm -r 72 -png -singlefile out.pdf page",
            "convert page.png page.ppm",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{name}: {command}"
            );
        }
        let ppm = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/page.ppm",
            &Default::default(),
        ))
        .unwrap();
        let pixels = ppm.strip_prefix(b"P6\n220 140\n255\n").unwrap();
        for (x, y) in [(25, 40), (80, 95)] {
            assert_eq!(
                &pixels[(y * 220 + x) * 3..(y * 220 + x + 1) * 3],
                [0, 255, 0],
                "{name}: appearance at {x},{y}"
            );
        }
        if name == "stroke" {
            let stroke = &pixels[(52 * 220 + 170) * 3..(52 * 220 + 171) * 3];
            assert!(
                stroke.iter().all(|&c| c < 90),
                "initial black, opaque stroke: {stroke:?}"
            );
            assert_eq!(
                &pixels[(56 * 220 + 170) * 3..(56 * 220 + 171) * 3],
                [255, 255, 255],
                "initial stroke width"
            );
        }
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
        let output = String::from_utf8_lossy(&output);
        assert!(
            !output.contains("/Annots"),
            "{name}: flattened annotations removed"
        );
        let original = shell
            .exec("qpdf input.pdf --show-object=5 --filtered-stream-data")
            .unwrap();
        assert_eq!(original.exit_code, 0, "{}", original.stderr);
        assert!(
            output.contains(&original.stdout),
            "{name}: original page content preserved"
        );
    }
}

#[test]
fn flattening_bounded_stamp_keeps_invoice_total_visible() {
    let input = include_bytes!("../fixtures/qpdf-flatten-bounded-stamp.pdf");
    for mode in ["all", "print", "screen"] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/invoice.pdf",
            input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for command in [
            format!("qpdf invoice.pdf --flatten-annotations={mode} out.pdf"),
            "pdftoppm -r 72 -png -singlefile out.pdf page".into(),
            "convert page.png page.ppm".into(),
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
            b"/page.ppm",
            &Default::default(),
        ))
        .unwrap();
        let pixels = ppm.strip_prefix(b"P6\n200 180\n255\n").unwrap();
        let pixel = |x: usize, y: usize| &pixels[(y * 200 + x) * 3..(y * 200 + x + 1) * 3];
        assert_eq!(
            pixel(10, 10),
            [255, 255, 255],
            "{mode}: paper outside stamp"
        );
        assert_eq!(pixel(50, 100), [255, 0, 0], "{mode}: stamp remains painted");
        assert!(
            (18..45).any(|y| (130..200).any(|x| pixel(x, y).iter().all(|&c| c < 90))),
            "{mode}: total remains readable"
        );
        let result = shell.exec("qpdf out.pdf --json --json-key=qpdf").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(
            !result.stdout.contains("/Annots"),
            "stamp must be flattened"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/invoice.pdf",
                &Default::default()
            ))
            .unwrap(),
            input
        );
    }
}

fn transformed_stamps(matrix: &str) -> Vec<u8> {
    use std::fmt::Write;
    let red = "1 0 0 rg -80 -80 220 220 re f";
    let blue = "0 0 1 rg 0 0 10 10 re f";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [4 0 R 6 0 R] >>".into(),
        "<< /Type /Annot /Subtype /Stamp /Rect [20 20 80 80] /F 4 /AP << /N 5 0 R >> >>".into(),
        format!("<< /Type /XObject /Subtype /Form /BBox [10 20 30 50] {matrix} /Resources << >> /Length {} >>\nstream\n{red}\nendstream", red.len()),
        "<< /Type /Annot /Subtype /Stamp /Rect [5 5 15 15] /F 4 /AP << /N 7 0 R >> >>".into(),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 10 10] /Resources << >> /Length {} >>\nstream\n{blue}\nendstream", blue.len()),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 8\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn appearance_bbox_clip_follows_matrix_and_does_not_leak_to_next_annotation() {
    for matrix in ["", "/Matrix [0 1 -1 0 7 -3]", "/Matrix [1 0 1 1 7 -3]"] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &transformed_stamps(matrix),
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
            "qpdf input.pdf --flatten-annotations=all out.pdf",
            "pdftoppm -r 72 -png -singlefile out.pdf page",
            "convert page.png page.ppm",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{matrix}: {command}"
            );
        }
        let ppm = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/page.ppm",
            &Default::default(),
        ))
        .unwrap();
        let pixels = ppm.strip_prefix(b"P6\n100 100\n255\n").unwrap();
        let pixel = |x: usize, y: usize| &pixels[(y * 100 + x) * 3..(y * 100 + x + 1) * 3];
        assert_eq!(pixel(50, 50), [255, 0, 0], "{matrix}: stamp center");
        assert_eq!(pixel(10, 10), [255, 255, 255], "{matrix}: outside stamp");
        assert_eq!(pixel(10, 90), [0, 0, 255], "{matrix}: later annotation");
        let corner = if matrix == "/Matrix [1 0 1 1 7 -3]" {
            [255, 255, 255]
        } else {
            [255, 0, 0]
        };
        assert_eq!(pixel(25, 25), corner, "{matrix}: upper left");
        assert_eq!(pixel(75, 75), corner, "{matrix}: lower right");
    }
}
