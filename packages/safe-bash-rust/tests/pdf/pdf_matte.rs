use safe_bash_rust::{Shell, vfs::fuse_runtime::*};

#[test]
fn image_matte_colors_and_raw_extraction() {
    for (name, pdf, expected) in [
        (
            "white",
            include_bytes!("../fixtures/matte/white.pdf").as_slice(),
            [[255, 255, 255], [170, 255, 170], [255, 85, 85], [0, 0, 255]],
        ),
        (
            "black",
            include_bytes!("../fixtures/matte/black.pdf").as_slice(),
            [[255, 255, 255], [170, 255, 170], [255, 85, 85], [0, 0, 255]],
        ),
        (
            "absent",
            include_bytes!("../fixtures/matte/absent.pdf").as_slice(),
            [
                [255, 255, 255],
                [227, 255, 227],
                [255, 142, 142],
                [0, 0, 255],
            ],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            pdf,
            &Default::default(),
        ))
        .unwrap();
        let result = shell.exec("pdfimages /input.pdf /raw").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        let raw = run_fuse_future(read_fuse_file(
            &fs.fuse(),
            b"/raw-000.ppm",
            &Default::default(),
        ))
        .unwrap();
        let expected_raw = if name == "black" {
            [0, 0, 0, 0, 85, 0, 170, 0, 0, 0, 0, 255]
        } else {
            [255, 255, 255, 170, 255, 170, 255, 85, 85, 0, 0, 255]
        };
        assert_eq!(&raw[raw.len() - 12..], &expected_raw, "raw {name}");
        for (command, format) in [
            ("pdftoppm", "png"),
            ("pdftocairo", "png"),
            ("pdftocairo", "ps"),
            ("pdftocairo", "eps"),
        ] {
            let script = if format == "png" {
                format!(
                    "{command} -png -r 72 -singlefile /input.pdf /page && convert /page.png /page.ppm"
                )
            } else {
                format!("{command} -{format} -r 72 /input.pdf /page.{format}")
            };
            let result = shell.exec(&script).unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let path = if format == "png" {
                "/page.ppm".to_owned()
            } else {
                format!("/page.{format}")
            };
            let bytes = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                path.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let pixels = if format == "png" {
                bytes[bytes.len() - 100 * 100 * 3..].to_vec()
            } else {
                let ps = std::str::from_utf8(&bytes).unwrap();
                let hex = ps
                    .split("colorimage\n")
                    .nth(1)
                    .unwrap()
                    .lines()
                    .next()
                    .unwrap();
                hex.as_bytes()
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| u8::from_str_radix(std::str::from_utf8(pair).unwrap(), 16).unwrap())
                    .collect()
            };
            for ((x, y), rgb) in [(25, 25), (75, 25), (25, 75), (75, 75)]
                .into_iter()
                .zip(expected)
            {
                let at = (y * 100 + x) * 3;
                assert_eq!(
                    &pixels[at..at + 3],
                    &rgb,
                    "{name} {command} {format} ({x},{y})"
                );
            }
        }
    }
}

fn image_pdf(space: &str, samples: &[u8], matte: &str, decode: &str) -> Vec<u8> {
    let stream = |dict: &str, data: &[u8]| {
        let mut bytes = format!("<< {dict} /Length {} >>\nstream\n", data.len()).into_bytes();
        bytes.extend_from_slice(data);
        bytes.extend_from_slice(b"\nendstream");
        bytes
    };
    let objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Im 4 0 R >> >> /Contents 6 0 R >>".to_vec(),
        stream(&format!("/Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /{space} /SMask 5 0 R {decode}"), samples),
        stream(&format!("/Type /XObject /Subtype /Image /Width 2 /Height 2 /BitsPerComponent 8 /ColorSpace /DeviceGray {matte}"), &[0,85,170,255]),
        stream("", b"q 100 0 0 100 0 0 cm /Im Do Q"),
    ];
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        pdf.extend_from_slice(object);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 7\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer << /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    pdf
}

#[test]
fn image_matte_recovers_components_before_color_conversion() {
    for (space, plain, blended, matte) in [
        (
            "DeviceGray",
            vec![0, 255, 0, 255],
            vec![0, 85, 0, 255],
            "/Matte [0]",
        ),
        (
            "DeviceCMYK",
            vec![0, 0, 0, 0, 0, 255, 255, 0, 255, 0, 255, 0, 0, 0, 0, 255],
            vec![0, 0, 0, 0, 0, 85, 85, 0, 170, 0, 170, 0, 0, 0, 0, 255],
            "/Matte [0 0 0 0]",
        ),
    ] {
        for inverted in [false, true] {
            let decode = if inverted {
                if space == "DeviceGray" {
                    "/Decode [1 0]"
                } else {
                    "/Decode [1 0 1 0 1 0 1 0]"
                }
            } else {
                ""
            };
            let samples: Vec<_> = blended
                .iter()
                .map(|v| if inverted { 255 - v } else { *v })
                .collect();
            let (mut shell, fs) = Shell::with_memory_fs();
            for (path, pdf) in [
                (b"/plain.pdf".as_slice(), image_pdf(space, &plain, "", "")),
                (b"/matte.pdf", image_pdf(space, &samples, matte, decode)),
            ] {
                run_fuse_future(write_fuse_file(&fs.fuse(), path, &pdf, &Default::default()))
                    .unwrap();
            }
            for command in ["pdftoppm", "pdftocairo"] {
                let result = shell.exec(&format!("{command} -png -r 72 -singlefile /plain.pdf /plain && {command} -png -r 72 -singlefile /matte.pdf /matte")).unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                let read = |path| {
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap()
                };
                assert_eq!(
                    read(b"/plain.png"),
                    read(b"/matte.png"),
                    "{space} inverted={inverted} {command}"
                );
            }
        }
    }
}

#[test]
fn image_matte_failures_preserve_destinations_and_release_memory() {
    use safe_bash_rust::{
        ExecutionBudget, ShellLimits, commands::archive::try_run_archive_command,
    };
    for failure in ["memory", "output", "cancel", "malformed"] {
        for (command, format, destination, prefix) in [
            ("pdftoppm", "-png", "/page.png", "/page"),
            ("pdftocairo", "-ps", "/page.ps", "/page.ps"),
            ("pdftocairo", "-eps", "/page.eps", "/page.eps"),
        ] {
            let (_, fs) = Shell::with_memory_fs();
            let pdf = if failure == "malformed" {
                image_pdf("DeviceRGB", &[0; 12], "/Matte [0]", "")
            } else {
                include_bytes!("../fixtures/matte/white.pdf").to_vec()
            };
            for (path, data) in [
                (b"/input.pdf".as_slice(), pdf.as_slice()),
                (destination.as_bytes(), b"original"),
            ] {
                run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default()))
                    .unwrap();
            }
            let mut limits = ShellLimits::default();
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
            let mut args = vec![format, "-r", "72"];
            if format == "-png" {
                args.push("-singlefile");
            }
            args.extend(["/input.pdf", prefix]);
            let args: Vec<_> = args.into_iter().map(str::to_owned).collect();
            let result = try_run_archive_command(
                command,
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &budget,
            )
            .unwrap();
            assert_ne!(result.exit_code, 0, "{failure} {format}");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    destination.as_bytes(),
                    &Default::default()
                ))
                .unwrap(),
                b"original"
            );
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
        }
    }
}
