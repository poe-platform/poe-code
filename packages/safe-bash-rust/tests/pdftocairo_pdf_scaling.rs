use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

fn pdf(media: &str, content: &str, unit: f64) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [{media}] /UserUnit {unit} /Resources << >> /Contents 4 0 R >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
    ];
    let mut data = String::from("%PDF-1.7\n");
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
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), input),
        (b"/out.pdf", b"KEEP"),
        (b"/keep", b"KEEP"),
    ] {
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
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/keep", &Default::default())).unwrap(),
        b"KEEP"
    );
    let output =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap();
    (result.exit_code, output, fs)
}

#[test]
fn pdf_scaling_preserves_defaults_and_honors_expand_and_noshrink() {
    // Recorded Poppler 24.02.0 geometry, independently rendered by PDFium at 72 DPI.
    // Bounds below use exclusive top-left raster coordinates, including paper clipping.
    for (media, content, transforms, bounds) in [
        (
            "0 0 100 160",
            "1 0 0 rg 10 20 30 40 re f 0 1 0 rg 20 100 40 30 re f",
            ["1 0 0 1 100 120", "2.5 0 0 2.5 25 0"],
            [
                [[110, 220, 140, 260], [120, 150, 160, 180]],
                [[50, 250, 125, 350], [75, 75, 175, 150]],
            ],
        ),
        (
            "0 0 600 800",
            "1 0 0 rg 200 280 80 100 re f 0 1 0 rg 360 520 100 120 re f",
            ["0.5 0 0 0.5 0 0", "1 0 0 1 -150 -200"],
            [
                [[100, 210, 140, 260], [180, 80, 230, 140]],
                [[50, 220, 130, 320], [210, 0, 300, 80]],
            ],
        ),
    ] {
        let input = pdf(media, content, 1.);
        for switches in [
            vec![],
            vec!["-expand"],
            vec!["-noshrink"],
            vec!["-expand", "-noshrink"],
        ] {
            let changed = switches.contains(&if media == "0 0 100 160" {
                "-expand"
            } else {
                "-noshrink"
            });
            let flags = [&["-paperw", "300", "-paperh", "400"][..], &switches].concat();
            let (code, output, fs) = convert(&input, &flags, 4 * 1024 * 1024);
            assert_eq!(code, 0);
            let text = String::from_utf8_lossy(&output);
            assert!(text.contains("/MediaBox [ 0 0 300 400 ]"));
            assert!(text.contains("/CropBox [ 0 0 300 400 ]"));
            assert!(text.contains(content));
            assert!(
                text.contains(&format!("{} cm\n", transforms[usize::from(changed)])),
                "{media}, {switches:?}: {text}"
            );
            let budget = ExecutionBudget::default();
            let raster = try_run_archive_command(
                "pdftoppm",
                &["-r", "72", "-singlefile", "/out.pdf", "/page"].map(str::to_owned),
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_eq!(raster.exit_code, 0, "{}", raster.stderr);
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let ppm = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.ppm",
                &Default::default(),
            ))
            .unwrap();
            let header = b"P6\n300 400\n255\n";
            assert!(ppm.starts_with(header));
            let mut expected = vec![255; 300 * 400 * 3];
            for ([left, top, right, bottom], color) in bounds[usize::from(changed)]
                .into_iter()
                .zip([[255, 0, 0], [0, 255, 0]])
            {
                for y in top..bottom {
                    for x in left..right {
                        let offset = (y * 300 + x) * 3;
                        expected[offset..offset + 3].copy_from_slice(&color);
                    }
                }
            }
            let actual = &ppm[header.len()..];
            assert_eq!(actual.len(), expected.len());
            assert_eq!(
                actual.iter().zip(&expected).position(|(a, b)| a != b),
                None,
                "{media}, {switches:?}"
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
fn pdf_scale_policy_uses_both_fit_ratios_and_preserves_original_page_sizes() {
    let input = pdf("10 20 170 220", "1 0 0 rg 20 40 30 40 re f", 1.);
    for (paper, switches, transform) in [
        (["320", "600"], vec!["-expand"], "2 0 0 2 -20 60"),
        (["480", "300"], vec!["-expand"], "1.5 0 0 1.5 105 -30"),
        (["80", "600"], vec!["-expand"], "0.5 0 0 0.5 -5 240"),
        (["80", "600"], vec!["-noshrink"], "1 0 0 1 -50 180"),
        (["320", "600"], vec!["-noshrink"], "1 0 0 1 70 180"),
    ] {
        let flags = [&["-paperw", paper[0], "-paperh", paper[1]][..], &switches].concat();
        let (code, output, _) = convert(&input, &flags, 4 * 1024 * 1024);
        assert_eq!(code, 0);
        let text = String::from_utf8_lossy(&output);
        assert!(
            text.contains(&format!("{transform} cm\n10 20 160 200 re W n\n")),
            "{flags:?}: {text}"
        );
    }
    let (code, original, _) = convert(&input, &[], 4 * 1024 * 1024);
    assert_eq!(code, 0);
    for flags in [
        vec!["-expand", "-noshrink"],
        vec![
            "-paperw",
            "300",
            "-paperh",
            "400",
            "-origpagesizes",
            "-expand",
            "-noshrink",
        ],
    ] {
        let (code, output, _) = convert(&input, &flags, 4 * 1024 * 1024);
        assert_eq!(code, 0);
        assert_eq!(output, original);
    }
}

#[test]
fn pdf_paper_points_preserve_user_unit_artwork_and_centering() {
    for unit in [1., 2., 0.5] {
        let media = format!("0 0 {} {}", 200. / unit, 320. / unit);
        let content = format!(
            "1 0 0 rg {} {} {} {} re f 0 1 0 rg {} {} {} {} re f",
            20. / unit,
            40. / unit,
            60. / unit,
            80. / unit,
            40. / unit,
            200. / unit,
            80. / unit,
            60. / unit,
        );
        let input = pdf(&media, &content, unit);
        let (code, output, fs) = convert(
            &input,
            &["-paperw", "300", "-paperh", "400"],
            4 * 1024 * 1024,
        );
        assert_eq!(code, 0);
        let text = String::from_utf8_lossy(&output);
        for name in ["MediaBox", "CropBox"] {
            assert!(
                text.contains(&format!("/{name} [ 0 0 {} {} ]", 300. / unit, 400. / unit)),
                "{text}"
            );
        }
        assert!(text.contains(&format!("/UserUnit {unit}")));
        assert!(text.contains(&content));
        let budget = ExecutionBudget::default();
        let raster = try_run_archive_command(
            "pdftoppm",
            &["-r", "72", "-singlefile", "/out.pdf", "/page"].map(str::to_owned),
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(raster.exit_code, 0, "{}", raster.stderr);
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
        let ppm = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/page.ppm",
            &Default::default(),
        ))
        .unwrap();
        let header = b"P6\n300 400\n255\n";
        assert!(ppm.starts_with(header));
        // Physical bounds derived from 200x320 artwork centered on 300x400 paper.
        let mut expected = vec![255; 300 * 400 * 3];
        for ([left, top, right, bottom], color) in [
            ([70, 240, 130, 320], [255, 0, 0]),
            ([90, 100, 170, 160], [0, 255, 0]),
        ] {
            for y in top..bottom {
                for x in left..right {
                    expected[(y * 300 + x) * 3..(y * 300 + x) * 3 + 3].copy_from_slice(&color);
                }
            }
        }
        let actual = &ppm[header.len()..];
        assert_eq!(actual.len(), expected.len());
        assert_eq!(
            actual.iter().zip(&expected).position(|(a, b)| a != b),
            None,
            "UserUnit={unit}"
        );
    }
}
