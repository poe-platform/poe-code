use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

fn pdf(media: &str, rotation: u16) -> Vec<u8> {
    let content = "1 0 0 rg 10 20 30 40 re f 0 1 0 rg 20 100 40 30 re f";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [{media}] /Rotate {rotation} /Resources << >> /Contents 4 0 R >>"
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

fn convert(input: &[u8], flags: &[&str], limit: usize) -> (i32, Vec<u8>, MemoryVfs) {
    let fs = MemoryVfs::new();
    for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/out.pdf", b"KEEP")] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let args = ["-pdf"]
        .into_iter()
        .chain(flags.iter().copied())
        .chain(["/in.pdf", "/out.pdf"])
        .map(str::to_owned)
        .collect::<Vec<_>>();
    let budget = ExecutionBudget::new(
        ShellLimits {
            max_output_bytes: limit,
            ..Default::default()
        },
        None,
    );
    let result = try_run_archive_command(
        "pdftocairo",
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &budget,
    )
    .unwrap();
    assert_eq!(result.stdout, "");
    if result.exit_code == 0 {
        assert_eq!(result.stderr, "");
    } else {
        assert!(
            result.stderr.contains("output byte limit"),
            "{}",
            result.stderr
        );
    }
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
        input
    );
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
    (result.exit_code, output, fs)
}

#[test]
fn pdf_nocenter_places_artwork_at_the_origin_without_changing_scale_or_paper() {
    let input = pdf("0 0 100 160", 0);
    // Poppler 24.02.0 / PDFium at 72 DPI: exclusive top-left raster bounds.
    for (paper, size, centered, uncentered) in [
        (
            ["300", "400"],
            [300, 400],
            [[110, 220, 140, 260], [120, 150, 160, 180]],
            [[10, 340, 40, 380], [20, 270, 60, 300]],
        ),
        // Smaller paper retains the existing shrink-to-fit scale of 0.5.
        (
            ["50", "100"],
            [50, 100],
            [[5, 60, 20, 80], [10, 25, 30, 40]],
            [[5, 70, 20, 90], [10, 35, 30, 50]],
        ),
    ] {
        for (nocenter, bounds) in [(false, centered), (true, uncentered)] {
            let mut flags = vec!["-paperw", paper[0], "-paperh", paper[1]];
            if nocenter {
                flags.push("-nocenter");
            }
            let (code, output, fs) = convert(&input, &flags, 4 * 1024 * 1024);
            assert_eq!(code, 0);
            let text = String::from_utf8_lossy(&output);
            assert!(text.contains(&format!("/MediaBox [ 0 0 {} {} ]", size[0], size[1])));
            let raster = try_run_archive_command(
                "pdftoppm",
                &["-r", "72", "-singlefile", "/out.pdf", "/page"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &ExecutionBudget::default(),
            )
            .unwrap();
            assert_eq!(raster.exit_code, 0, "{}", raster.stderr);
            assert_eq!(raster.stderr, "");
            let ppm = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.ppm",
                &Default::default(),
            ))
            .unwrap();
            let header = format!("P6\n{} {}\n255\n", size[0], size[1]);
            assert!(ppm.starts_with(header.as_bytes()));
            let mut expected = vec![255; size[0] * size[1] * 3];
            for ([left, top, right, bottom], color) in
                bounds.into_iter().zip([[255, 0, 0], [0, 255, 0]])
            {
                for y in top..bottom {
                    for x in left..right {
                        let offset = (y * size[0] + x) * 3;
                        expected[offset..offset + 3].copy_from_slice(&color);
                    }
                }
            }
            let actual = &ppm[header.len()..];
            assert_eq!(actual.len(), expected.len());
            assert_eq!(
                actual
                    .iter()
                    .zip(&expected)
                    .enumerate()
                    .find(|(_, (a, b))| a != b),
                None,
                "paper={paper:?}, nocenter={nocenter}"
            );
            let (code, exact, _) = convert(&input, &flags, output.len());
            assert_eq!(code, 0);
            assert_eq!(exact, output);
            let (code, unchanged, _) = convert(&input, &flags, output.len() - 1);
            assert_eq!(code, 1);
            assert_eq!(unchanged, b"KEEP");
        }
    }
}

#[test]
fn pdf_placement_keeps_rotated_crop_geometry_and_nonzero_media_origin() {
    let input = pdf("30 40 130 200", 90);
    for (nocenter, translation) in [(false, "70 110"), (true, "-50 -50")] {
        let mut flags = vec![
            "-paperw", "300", "-paperh", "400", "-x", "10", "-y", "20", "-W", "80", "-H", "60",
        ];
        if nocenter {
            flags.push("-nocenter");
        }
        let (code, output, _) = convert(&input, &flags, 4 * 1024 * 1024);
        assert_eq!(code, 0);
        let text = String::from_utf8_lossy(&output);
        assert!(text.contains("/Rotate 90"));
        assert!(text.contains("/MediaBox [ 0 0 300 400 ]"));
        assert!(text.contains("/CropBox [ 0 0 300 400 ]"));
        assert!(text.contains(&format!("1 0 0 1 {translation} cm\n50 50 60 80 re W n\n")));
        assert!(text.contains("1 0 0 rg 10 20 30 40 re f 0 1 0 rg 20 100 40 30 re f"));
    }
}
