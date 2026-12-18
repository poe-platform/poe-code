use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const INPUT: &[u8] = include_bytes!("../fixtures/pdf-tiling-pattern/input.pdf");
const SETTINGS: &str =
    "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 16 16] /XStep 16 /YStep 16";
const CONTENT: &str = "/Pattern cs /P scn 0 0 32 32 re f";
const CELL: &str = "1 0 0 rg 2 2 10 10 re f";

fn pdf(content: &str, settings: &str, cell: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 32 32] /Resources << /ColorSpace << /Color [/Pattern /DeviceRGB] >> /Pattern << /P 5 0 R >> >> /Contents 4 0 R >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
        format!("<< /Type /Pattern {settings} /Resources << >> /Length {} >>\nstream\n{cell}\nendstream", cell.len()),
    ];
    let mut bytes = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = bytes.len();
    bytes.push_str(&format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()));
    for offset in &offsets[1..] {
        bytes.push_str(&format!("{offset:010} 00000 n \n"));
    }
    bytes.push_str(&format!(
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        offsets.len()
    ));
    bytes.into_bytes()
}

fn render(command: &str, input: &[u8], budget: &ExecutionBudget, success: bool) -> Vec<u8> {
    let fs = MemoryVfs::new();
    for (name, bytes) in [(b"/input.pdf".as_slice(), input), (b"/out.png", b"KEEP")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let before = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
    let result = try_run_archive_command(
        command,
        &["-png", "-r", "72", "-singlefile", "/input.pdf", "/out"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        budget,
    )
    .unwrap();
    assert_eq!(
        result.exit_code == 0,
        success,
        "{command}: {}",
        result.stderr
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &Default::default()
        ))
        .unwrap(),
        input
    );
    assert_eq!(
        read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap(),
        before
    );
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    if !success {
        assert_eq!(output, b"KEEP");
        assert!(!result.stderr.is_empty());
    }
    assert_eq!(
        budget.alloc_guard.current_bytes(),
        0,
        "working memory must be released"
    );
    output
}

#[test]
fn colored_patterns_match_both_renderers_on_pages_and_transformed_forms() {
    for (input, references) in [
        (
            INPUT,
            [
                include_bytes!("../fixtures/pdf-tiling-pattern/poppler.png").as_slice(),
                include_bytes!("../fixtures/pdf-tiling-pattern/pdfium.png").as_slice(),
            ],
        ),
        (
            include_bytes!("../fixtures/pdf-tiling-pattern/form.pdf").as_slice(),
            [
                include_bytes!("../fixtures/pdf-tiling-pattern/form-poppler.png").as_slice(),
                include_bytes!("../fixtures/pdf-tiling-pattern/form-pdfium.png").as_slice(),
            ],
        ),
    ] {
        for command in ["pdftoppm", "pdftocairo"] {
            let output = render(command, input, &ExecutionBudget::default(), true);
            let actual = terminal_png_rust::png::decode(&output, 100_000).unwrap();
            assert_eq!((actual.width, actual.height), (32, 32));
            for reference in references {
                let expected = terminal_png_rust::png::decode(reference, 2_000_000).unwrap();
                // Compare stable interiors at page-pixel centers. The attached
                // Poppler image is 400x400; its PDFium counterpart is 32x32.
                let sample = |x, y| {
                    expected.pixels[((2 * y + 1) * expected.height / 64) * expected.width
                        + (2 * x + 1) * expected.width / 64]
                };
                let mut compared = 0;
                for y in 1..31 {
                    for x in 1..31 {
                        let color = sample(x, y);
                        if (y - 1..=y + 1).all(|j| (x - 1..=x + 1).all(|i| sample(i, j) == color)) {
                            assert_eq!(actual.pixels[y * 32 + x], color, "{command} ({x},{y})");
                            compared += 1;
                        }
                    }
                }
                assert!(compared > 100);
            }
        }
    }
}

#[test]
fn transforms_bbox_steps_clipping_and_state_match_both_independent_renderers() {
    // Recorded only where Poppler 24.02 and PDFium agree on the 3x3 neighborhood.
    for case in include_str!("../fixtures/pdf-tiling-pattern/cases.txt").lines() {
        let parts: Vec<_> = case.split('|').collect();
        let input = pdf(parts[1], parts[2], parts[3]);
        for command in ["pdftoppm", "pdftocairo"] {
            let output = render(command, &input, &ExecutionBudget::default(), true);
            let actual = terminal_png_rust::png::decode(&output, 100_000).unwrap();
            for probe in parts[4].split_whitespace() {
                let p: Vec<usize> = probe.split(',').map(|n| n.parse().unwrap()).collect();
                let actual = actual.pixels[p[1] * 32 + p[0]];
                assert_eq!(
                    &actual[..3],
                    &[p[2] as u8, p[3] as u8, p[4] as u8],
                    "{} {command} {probe}",
                    parts[0]
                );
            }
        }
    }
}

#[test]
fn unsupported_invalid_and_dense_patterns_preserve_input_and_destination() {
    for (settings, cell, content) in [
        (
            SETTINGS.replace("/PaintType 1", "/PaintType 2"),
            CELL,
            CONTENT,
        ),
        (
            SETTINGS.replace("/PatternType 1", "/PatternType 2"),
            CELL,
            CONTENT,
        ),
        (
            SETTINGS.replace("/TilingType 1", "/TilingType 4"),
            CELL,
            CONTENT,
        ),
        (SETTINGS.replace("/XStep 16", "/XStep 0"), CELL, CONTENT),
        (
            SETTINGS.replace("/XStep 16", "/XStep 0.00000001"),
            CELL,
            CONTENT,
        ),
        (
            SETTINGS.replace("/XStep 16 /YStep 16", "/XStep 0.001 /YStep 0.001"),
            CELL,
            CONTENT,
        ),
        (
            SETTINGS.replace("/BBox [0 0 16 16]", "/BBox [0 0 0 16]"),
            CELL,
            CONTENT,
        ),
        (format!("{SETTINGS} /Matrix [0 0 0 0 0 0]"), CELL, CONTENT),
        (format!("{SETTINGS} /Matrix [1 0 0]"), CELL, CONTENT),
        (
            SETTINGS.into(),
            "/Pattern cs /P scn 0 0 16 16 re f",
            CONTENT,
        ),
        (SETTINGS.into(), "1 0 0 rg /Missing Do", CONTENT),
        (SETTINGS.into(), "BT /F 10 Tf (x) Tj ET", CONTENT),
        (SETTINGS.into(), "0 0 m 10 10 l S", CONTENT),
        (SETTINGS.into(), "q 1 0 0 rg 0 0 10 10 re f", CONTENT),
        (SETTINGS.into(), "Q", CONTENT),
        (SETTINGS.into(), "0 0 10 10 re", CONTENT),
        (SETTINGS.into(), CELL, "/Pattern CS /P SCN 0 0 32 32 re S"),
        (SETTINGS.into(), CELL, "/Pattern cs 0 0 32 32 re f"),
        (
            SETTINGS.into(),
            CELL,
            "/Pattern cs /Missing scn 0 0 32 32 re f",
        ),
        (
            SETTINGS.into(),
            CELL,
            "/Pattern cs 1 0 0 /P scn 0 0 32 32 re f",
        ),
    ] {
        let input = pdf(content, &settings, cell);
        for command in ["pdftoppm", "pdftocairo"] {
            render(command, &input, &ExecutionBudget::default(), false);
        }
    }
}

#[test]
fn caller_work_memory_parser_output_and_cancellation_limits_preserve_output() {
    for command in ["pdftoppm", "pdftocairo"] {
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_input_bytes: 10_000,
                ..Default::default()
            },
            None,
        );
        render(command, INPUT, &budget, true);
        render(
            command,
            &pdf(&(CONTENT.to_owned() + " ").repeat(100), SETTINGS, CELL),
            &budget,
            false,
        );
        for limits in [
            ShellLimits {
                max_memory_bytes: 8_000,
                ..Default::default()
            },
            ShellLimits {
                max_pdf_parser_tokens: 10,
                ..Default::default()
            },
            ShellLimits {
                max_output_bytes: 10,
                ..Default::default()
            },
        ] {
            render(command, INPUT, &ExecutionBudget::new(limits, None), false);
        }
        render(
            command,
            INPUT,
            &ExecutionBudget::new(Default::default(), Some(0)),
            false,
        );
        let budget = ExecutionBudget::default();
        budget.cancel_token.cancel();
        render(command, INPUT, &budget, false);
        render(command, INPUT, &ExecutionBudget::default(), true);
    }
}

#[test]
fn uncolored_patterns_and_nonrectangular_cells_render() {
    let settings = SETTINGS.replace("/PaintType 1", "/PaintType 2");
    for (content, settings, cell) in [
        (
            "/Color cs 1 0 0 /P scn 0 0 32 32 re f",
            settings.as_str(),
            "2 2 10 10 re f",
        ),
        (
            CONTENT,
            SETTINGS,
            "1 0 0 rg 2 2 m 12 2 l 12 12 l 2 12 l h f",
        ),
        (
            CONTENT,
            SETTINGS,
            "1 0 0 rg 2 2 m 12 2 l 12 12 l 2 12 2 12 2 2 c h f",
        ),
    ] {
        let bytes = pdf(content, settings, cell);
        for command in ["pdftoppm", "pdftocairo"] {
            let output = render(command, &bytes, &ExecutionBudget::default(), true);
            let image = terminal_png_rust::png::decode(&output, 100_000).unwrap();
            assert_eq!(image.pixels[24 * 32 + 8], [255, 0, 0, 255]);
            assert_eq!(image.pixels[16 * 32 + 16], [255; 4]);
        }
    }
}
