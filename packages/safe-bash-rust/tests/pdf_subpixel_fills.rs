use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn pdf(content: &str, width: usize, height: usize) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {width} {height}] /Contents 4 0 R /Resources << >> >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
    ];
    let mut data = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(data.len());
        data.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = data.len();
    data.push_str("xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        data.push_str(&format!("{offset:010} 00000 n \n"));
    }
    data.push_str(&format!(
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    data.into_bytes()
}

#[test]
fn subpixel_rectangles_match_recorded_splash_pixels() {
    for line in include_str!("../../pdf-ast/src/render/subpixel-rectangles.txt").lines() {
        let parts: Vec<_> = line.split('|').collect();
        let width: usize = parts[4].parse().unwrap();
        let height: usize = parts[5].parse().unwrap();
        let bounds: Vec<usize> = parts[6].split(',').map(|v| v.parse().unwrap()).collect();
        let fs = MemoryVfs::new();
        let input = pdf(
            parts[7],
            parts[1].parse().unwrap(),
            parts[2].parse().unwrap(),
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            &input,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out.png",
            b"KEEP",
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
        let result = shell.exec(&format!("pdftoppm -png -scale-to {} -singlefile /input.pdf /out && convert /out.png /out.ppm", parts[3])).unwrap();
        assert_eq!(result.exit_code, 0, "{}: {}", parts[0], result.stderr);
        let ppm =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default())).unwrap();
        let header = format!("P6\n{width} {height}\n255\n");
        assert!(ppm.starts_with(header.as_bytes()), "{}", parts[0]);
        let mut expected = vec![255; width * height * 3];
        for y in bounds[1]..=bounds[3] {
            for x in bounds[0]..=bounds[2] {
                expected[(y * width + x) * 3 + 1] = 0;
                expected[(y * width + x) * 3 + 2] = 0;
            }
        }
        assert_eq!(&ppm[header.len()..], expected, "{}", parts[0]);
    }
}

#[test]
fn cairo_keeps_area_coverage_for_the_same_rectangle() {
    let fs = MemoryVfs::new();
    let input = pdf("1 0 0 rg 10 10 64 .08 re f", 128, 128);
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/input.pdf",
        &input,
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
    let result = shell
        .exec("pdftocairo -png -r 72 -singlefile /input.pdf /out && convert /out.png /out.ppm")
        .unwrap();
    assert_eq!(result.exit_code, 0, "{}", result.stderr);
    let ppm =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.ppm", &Default::default())).unwrap();
    let pixels = &ppm[ppm.len() - 128 * 128 * 3..];
    let mut expected = vec![255; pixels.len()];
    // Poppler 24.02 Cairo: 64 pale pixels, one row above Splash's snapped fill.
    for x in 10..74 {
        expected[(117 * 128 + x) * 3 + 1] = 235;
        expected[(117 * 128 + x) * 3 + 2] = 235;
    }
    assert_eq!(pixels, expected);
}
