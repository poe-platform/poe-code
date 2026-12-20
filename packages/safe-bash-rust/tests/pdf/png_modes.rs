use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{ExecutionBudget, MemoryVfs, commands::archive::try_run_archive_command};

fn fixture() -> Vec<u8> {
    let content = "1 0 0 rg 0 0 2 2 re f 0 1 0 rg 2 0 2 2 re f
        0.4980392156862745 g 4 0 1 2 re f
        0.5019607843137255 g 5 0 1 2 re f
        0.5058823529411764 g 6 0 1 2 re f
        1 0.3450980392156863 0 rg 7 0 1 2 re f";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 2] /Contents 4 0 R >>".to_owned(),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
    ];
    let mut pdf = String::from("%PDF-1.4\n");
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.push_str(&format!("{} 0 obj\n{object}\nendobj\n", i + 1));
    }
    let xref = pdf.len();
    pdf.push_str("xref\n0 5\n0000000000 65535 f \n");
    for offset in &offsets[1..] {
        pdf.push_str(&format!("{offset:010} 00000 n \n"));
    }
    pdf.push_str(&format!(
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    pdf.into_bytes()
}

#[test]
fn cairo_png_modes_round_trip_with_odd_rows_and_alpha() {
    for command in ["pdftocairo", "pdftoppm"] {
        for mode in ["", "-gray", "-mono"] {
            for transparent in [false, true] {
                // Splash monochrome patterns have their own recorded-pixel
                // coverage in pdf_monochrome_png; only Cairo uses a threshold.
                if command == "pdftoppm" && (transparent || mode == "-mono") {
                    continue;
                }
                let fs = MemoryVfs::new();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/input.pdf",
                    &fixture(),
                    &Default::default(),
                ))
                .unwrap();
                let mut args = vec!["-png", "-r", "72", "-singlefile"];
                if !mode.is_empty() {
                    args.push(mode);
                }
                if transparent {
                    args.push("-transp");
                }
                args.extend(["/input.pdf", "/page"]);
                let result = try_run_archive_command(
                    command,
                    &args.into_iter().map(str::to_owned).collect::<Vec<_>>(),
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &ExecutionBudget::default(),
                )
                .unwrap();
                assert_eq!(result.exit_code, 0, "{command} {mode}: {}", result.stderr);
                let png = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default(),
                ))
                .unwrap();
                let expected = if transparent {
                    [8, 6]
                } else if command == "pdftocairo" && mode == "-gray" {
                    [8, 0]
                } else if command == "pdftocairo" && mode == "-mono" {
                    [1, 0]
                } else {
                    [8, 2]
                };
                assert_eq!(
                    &png[24..26],
                    &expected,
                    "{command} {mode} transparent={transparent}"
                );
                let image = terminal_png_rust::png::decode(&png, 1000).unwrap();
                assert_eq!((image.width, image.height), (9, 2));
                for y in 0..2 {
                    for x in 0..9 {
                        let rgb = if x < 2 {
                            [255, 0, 0]
                        } else if x < 4 {
                            [0, 255, 0]
                        } else if x < 7 {
                            [127 + (x - 4) as u8; 3]
                        } else if x == 7 {
                            [255, 88, 0]
                        } else if transparent {
                            [0, 0, 0]
                        } else {
                            [255, 255, 255]
                        };
                        // Rounded luminance: the colored sample is 127.901.
                        let lum = if x < 8 {
                            [76, 76, 150, 150, 127, 128, 129, 128][x]
                        } else if transparent {
                            0
                        } else {
                            255
                        };
                        let rgb = match mode {
                            "-gray" => [lum; 3],
                            "-mono" => [if lum < 128 { 0 } else { 255 }; 3],
                            _ => rgb,
                        };
                        let at = y * 9 + x;
                        assert_eq!(
                            &image.pixels[at],
                            &[
                                rgb[0],
                                rgb[1],
                                rgb[2],
                                if transparent && x == 8 { 0 } else { 255 }
                            ],
                            "{command} {mode} transparent={transparent} at ({x}, {y})"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn cairo_png_modes_fail_without_replacing_output_or_retaining_memory() {
    for mode in ["-gray", "-mono"] {
        for failure in ["memory", "output", "cancel"] {
            let fs = MemoryVfs::new();
            for (path, bytes) in [
                (b"/input.pdf".as_slice(), fixture()),
                (b"/page.png".as_slice(), b"original".to_vec()),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    &bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut limits = safe_bash_rust::ShellLimits::default();
            if failure == "memory" {
                limits.max_memory_bytes = 32;
            }
            if failure == "output" {
                limits.max_output_bytes = 32;
            }
            let budget = ExecutionBudget::new(limits, None);
            if failure == "cancel" {
                budget.cancel_token.cancel();
            }
            let args = [
                "-png",
                mode,
                "-r",
                "72",
                "-singlefile",
                "/input.pdf",
                "/page",
            ]
            .map(str::to_owned);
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
            assert_ne!(result.exit_code, 0, "{mode} {failure}");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                b"original"
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0, "{mode} {failure}");
        }
    }
}
