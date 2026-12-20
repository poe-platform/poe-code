use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

const HATCH: &[u8] = include_bytes!("../../pdf-ast/src/fixtures/matplotlib-hatch-dots.pdf");
const SIMPLE: &[u8] = include_bytes!("fixtures/pdf-tiling-pattern/input.pdf");

fn export(input: &[u8], budget: &ExecutionBudget, success: bool) -> String {
    let fs = MemoryVfs::new().fuse();
    for (name, data) in [
        (b"/in.pdf".as_slice(), input),
        (b"/out.svg", b"KEEP"),
        (b"/other", b"KEEP"),
    ] {
        run_fuse_future(write_fuse_file(&fs, name, data, &Default::default())).unwrap();
    }
    let before = read_fuse_directory(&fs, b"/", &Default::default()).unwrap();
    let result = try_run_archive_command(
        "pdftocairo",
        &["-svg", "/in.pdf", "/out.svg"].map(str::to_owned),
        "",
        "/",
        &Default::default(),
        &fs,
        budget,
    )
    .unwrap();
    assert_eq!(result.exit_code == 0, success, "{}", result.stderr);
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs, b"/other", &Default::default())).unwrap(),
        b"KEEP"
    );
    assert_eq!(
        read_fuse_directory(&fs, b"/", &Default::default()).unwrap(),
        before
    );
    let output = run_fuse_future(read_fuse_file(&fs, b"/out.svg", &Default::default())).unwrap();
    if !success {
        assert_eq!(output, b"KEEP");
    }
    String::from_utf8(output).unwrap()
}

#[test]
fn colored_hatch_exports_clipped_vectors_at_the_original_budget() {
    let svg = export(
        HATCH,
        &ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: 128 * 1024 * 1024,
                max_input_bytes: 1024 * 1024,
                max_output_bytes: 4 * 1024 * 1024,
                ..Default::default()
            },
            Some(10_000),
        ),
        true,
    );
    assert!(svg.contains("viewBox=\"0 0 216 144\""));
    assert!(svg.contains("<pattern"));
    assert!(svg.contains("width=\"72\" height=\"72\""));
    assert!(svg.contains("patternTransform=\"matrix(1 0 0 1 0 288)\""));
    assert!(svg.contains("rgb(8,81,156)"));
    assert!(svg.contains("rgb(0,0,0)"));
    assert!(svg.contains("M20 20 L196 20 L196 124 L20 124 Z "));
    assert!(svg.contains("clip-path="));
    assert!(!svg.contains("<image"));
}

#[test]
fn pattern_selection_and_form_matrix_survive_svg_export() {
    for (input, transform) in [
        (SIMPLE, "1 0 0 1 0 0"),
        (
            include_bytes!("fixtures/pdf-tiling-pattern/form.pdf").as_slice(),
            "1 0 0 1 3 5",
        ),
    ] {
        let svg = export(input, &ExecutionBudget::default(), true);
        assert!(svg.contains(&format!("patternTransform=\"matrix({transform})\"")));
        assert!(svg.contains("<pattern"));
        assert!(svg.contains("fill=\"url(#p"));
        assert!(svg.contains("rgb(255,0,0)"));
        assert!(!svg.contains("<image"));
    }
}

#[test]
fn svg_pattern_limits_preserve_destination_and_retire_charges() {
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
            max_output_bytes: 256,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 8_000,
            ..Default::default()
        },
    ] {
        export(HATCH, &ExecutionBudget::new(limits, None), false);
    }
    let cancelled = ExecutionBudget::default();
    cancelled.cancel_token.cancel();
    export(HATCH, &cancelled, false);
}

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

#[test]
fn svg_pattern_geometry_matches_recorded_poppler_and_pdfium_samples() {
    // Stable interior colors recorded from Poppler 24.02 and PDFium.
    let stroke = "stroke|/Pattern cs /P scn 0 0 32 32 re f|/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 16 16] /XStep 16 /YStep 16|1 0 0 rg 0 0 1 RG 2 w q 0 1 0 RG 4 w Q 2 2 10 10 re B|0,26,255,255,255 1,26,0,0,255 2,26,0,0,255 3,26,255,0,0 12,26,0,0,255 13,26,255,255,255";
    for case in include_str!("fixtures/pdf-tiling-pattern/cases.txt")
        .lines()
        .chain([stroke])
    {
        let parts: Vec<_> = case.split('|').collect();
        let input = pdf(parts[1], parts[2], parts[3]);
        let svg = export(&input, &ExecutionBudget::default(), true).replace(
            "width=\"32pt\" height=\"32pt\"",
            "width=\"32\" height=\"32\"",
        );
        let fs = MemoryVfs::new().fuse();
        run_fuse_future(write_fuse_file(
            &fs,
            b"/in.svg",
            svg.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::default();
        let result = try_run_archive_command(
            "rsvg-convert",
            &["-o", "/out.png", "/in.svg"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs,
            &budget,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0, "{}: {}", parts[0], result.stderr);
        let png = run_fuse_future(read_fuse_file(&fs, b"/out.png", &Default::default())).unwrap();
        let image = terminal_png_rust::png::decode(&png, 100_000).unwrap();
        for probe in parts[4].split_whitespace() {
            let p: Vec<usize> = probe.split(',').map(|v| v.parse().unwrap()).collect();
            assert_eq!(
                &image.pixels[p[1] * image.width + p[0]][..3],
                &[p[2] as u8, p[3] as u8, p[4] as u8],
                "{} {probe}",
                parts[0]
            );
        }
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}

#[test]
fn invalid_or_unsupported_svg_patterns_fail_atomically() {
    let settings =
        "/PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 16 16] /XStep 16 /YStep 16";
    let content = "/Pattern cs /P scn 0 0 32 32 re f";
    let cell = "1 0 0 rg 2 2 10 10 re f";
    for (settings, content, cell) in [
        (
            settings.replace("/PaintType 1", "/PaintType 2"),
            content,
            cell,
        ),
        (
            settings.replace("/PatternType 1", "/PatternType 2"),
            content,
            cell,
        ),
        (settings.replace("/XStep 16", "/XStep 0"), content, cell),
        (
            settings.replace("/XStep 16 /YStep 16", "/XStep 0.001 /YStep 0.001"),
            content,
            cell,
        ),
        (format!("{settings} /Matrix [0 0 0 0 0 0]"), content, cell),
        (settings.to_owned(), "/Pattern cs 0 0 32 32 re f", cell),
        (
            settings.to_owned(),
            "/Pattern cs /Missing scn 0 0 32 32 re f",
            cell,
        ),
        (
            settings.to_owned(),
            "/Pattern cs 1 0 0 /P scn 0 0 32 32 re f",
            cell,
        ),
        (
            settings.to_owned(),
            "/Pattern CS /P SCN 0 0 32 32 re S",
            cell,
        ),
        (settings.to_owned(), content, "/Missing sh"),
        (settings.to_owned(), content, "0 w 0 0 m 16 16 l S"),
    ] {
        export(
            &pdf(content, &settings, cell),
            &ExecutionBudget::default(),
            false,
        );
    }
}
