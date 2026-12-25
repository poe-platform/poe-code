use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits,
    commands::{archive::try_run_archive_command, codecs::inflate_raw},
    vfs::fuse_runtime::*,
};

fn pdf(space: &str, backdrop: &str, kind: &str, paint: &str) -> Vec<u8> {
    let page = "/M gs 1 0 0 rg 0 0 100 100 re f";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /ExtGState << /M 5 0 R >> >> /Contents 4 0 R >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{page}\nendstream", page.len()),
        format!("<< /Type /ExtGState /SMask << /S /{kind} /G 6 0 R {backdrop} >> >>"),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /CS /{space} /I true >> /Resources << /ExtGState << /Half << /ca 0.5 >> /Multiply << /BM /Multiply >> >> >> /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
    ];
    document(&objects)
}

fn document(objects: &[String]) -> Vec<u8> {
    let mut bytes = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(bytes.len());
        bytes.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
    }
    let xref = bytes.len();
    let size = objects.len() + 1;
    bytes.extend(format!("xref\n0 {size}\n0000000000 65535 f \n").bytes());
    for offset in offsets {
        bytes.extend(format!("{offset:010} 00000 n \n").bytes());
    }
    bytes.extend(
        format!("trailer\n<< /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").bytes(),
    );
    bytes
}

#[test]
fn device_gray_luminosity_masks_and_rgb_control() {
    // Recorded original Poppler 26.12.0: (255,127,127); MuPDF 1.28.6:
    // (255,128,128), at (50,50), 72 dpi. Allow one byte of rounding.
    for space in ["DeviceRGB", "DeviceGray"] {
        for command in ["pdftoppm", "pdftocairo"] {
            let bytes = pdf(space, "", "Luminosity", "0.5 g 0 0 100 100 re f");
            assert_pixels(command, &bytes, &[(50, 50, [255, 127, 127])]);
        }
    }
}

fn assert_pixels(command: &str, pdf: &[u8], probes: &[(usize, usize, [u8; 3])]) {
    let fs = MemoryVfs::new();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in.pdf",
        pdf,
        &Default::default(),
    ))
    .unwrap();
    let args = ["-png", "-r", "72", "-singlefile", "/in.pdf", "/out"].map(str::to_owned);
    let result = try_run_archive_command(
        command,
        &args,
        "",
        "/",
        &Default::default(),
        &fs.fuse(),
        &ExecutionBudget::new(Default::default(), None),
    )
    .unwrap();
    assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
    let png =
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default())).unwrap();
    let mut compressed = Vec::new();
    let mut at = 8;
    while at < png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
        if &png[at + 4..at + 8] == b"IDAT" {
            compressed.extend_from_slice(&png[at + 8..at + 8 + len]);
        }
        at += len + 12;
    }
    let (raw, _) = inflate_raw(&compressed[2..]).unwrap();
    let channels = if png[25] == 6 { 4 } else { 3 };
    for &(x, y, expected) in probes {
        let at = y * (100 * channels + 1) + 1 + x * channels;
        for i in 0..3 {
            assert!(
                raw[at + i].abs_diff(expected[i]) <= 1,
                "{command} ({x},{y}): {:?}, expected {expected:?}",
                &raw[at..at + 3]
            );
        }
    }
}

#[test]
fn device_gray_backdrop_and_alpha() {
    // PDF luminosity: gray * alpha + BC * (1-alpha). The right half
    // is unpainted, so its mask is BC. Alpha masks ignore BC inside BBox.
    for (kind, expected) in [
        ("Luminosity", [[255, 160, 160], [255, 191, 191]]),
        ("Alpha", [[255, 127, 127], [255, 255, 255]]),
    ] {
        let bytes = pdf(
            "DeviceGray",
            "/BC [0.25]",
            kind,
            "/Half gs 0.5 g 0 0 50 100 re f",
        );
        assert_pixels(
            "pdftoppm",
            &bytes,
            &[(25, 50, expected[0]), (75, 50, expected[1])],
        );
    }
}

#[test]
fn device_gray_converts_before_blending() {
    // RGB red/blue multiply is black. In DeviceGray, convert first:
    // 0.3 * 0.11 = 0.033, giving a red paint opacity of about 8/255.
    let bytes = pdf(
        "DeviceGray",
        "",
        "Luminosity",
        "1 0 0 rg 0 0 100 100 re f /Multiply gs 0 0 1 rg 0 0 100 100 re f",
    );
    assert_pixels("pdftoppm", &bytes, &[(50, 50, [255, 247, 247])]);
}

#[test]
fn device_gray_invalid_backdrops_and_limits_preserve_output() {
    for failure in [
        "components",
        "range",
        "memory",
        "parser",
        "output",
        "cancel",
        "surface",
    ] {
        for command in ["pdftoppm", "pdftocairo"] {
            let backdrop = match failure {
                "components" => "/BC [0 0 0]",
                "range" => "/BC [2]",
                _ => "/BC [0.25]",
            };
            let bytes = pdf(
                "DeviceGray",
                backdrop,
                "Luminosity",
                "0.5 g 0 0 100 100 re f",
            );
            let fs = MemoryVfs::new();
            for (path, data) in [
                (b"/in.pdf".as_slice(), bytes.as_slice()),
                (b"/out.png", b"existing"),
            ] {
                run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default()))
                    .unwrap();
            }
            let mut limits = ShellLimits::default();
            match failure {
                "memory" => limits.max_memory_bytes = 32,
                "output" => limits.max_output_bytes = 32,
                "parser" => limits.max_pdf_parser_tokens = 1,
                _ => (),
            }
            let budget = ExecutionBudget::new(limits, None);
            if failure == "cancel" {
                budget.cancel_token.cancel();
            }
            let scale = if failure == "surface" { "900" } else { "100" };
            let args =
                ["-png", "-scale-to", scale, "-singlefile", "/in.pdf", "/out"].map(str::to_owned);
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
            assert_ne!(result.exit_code, 0, "{command}: {failure}");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.png", &Default::default()))
                    .unwrap(),
                b"existing"
            );
        }
    }
}

#[test]
fn device_gray_group_paints_and_restores_parent_space() {
    let nested = "1 0 0 rg 0 0 100 100 re f /Multiply gs 0 0 1 rg 0 0 100 100 re f";
    for (paint, resource, isolated, expected) in [
        ("1 0 0 rg 0 0 100 100 re f", "null".to_owned(), true, [77,77,77]),
        ("q 100 0 0 100 0 0 cm /X Do Q", "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /ASCIIHexDecode /Length 7 >>\nstream\nff0000>\nendstream".to_owned(), true, [77,77,77]),
        ("/Shade sh", "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 100 0] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [1 0 0] /N 1 >> >>".to_owned(), true, [77,77,77]),
        ("/X Do", format!("<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true >> /Length {} >>\nstream\n{nested}\nendstream", nested.len()), true, [8,8,8]),
        ("/X Do", format!("<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true /CS /DeviceRGB >> /Length {} >>\nstream\n{nested}\nendstream", nested.len()), true, [0,0,0]),
        ("/Half gs 0.5 g 0 0 100 100 re f", "null".to_owned(), false, [191,64,64]),
    ] {
        // The right strip verifies that leaving the gray group restores RGB.
        let page = "1 0 0 rg 0 0 100 100 re f /F Do 0 0 1 rg 80 0 20 100 re f";
        let objects = [
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            "<< /Type /Pages /Count 1 /Kids [3 0 R] >>".to_owned(),
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /F 5 0 R >> >> /Contents 4 0 R >>".to_owned(),
            format!("<< /Length {} >>\nstream\n{page}\nendstream", page.len()),
            format!("<< /Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /CS /DeviceGray /I {isolated} >> /Resources << /XObject << /X 6 0 R >> /Shading << /Shade 6 0 R >> /ExtGState << /Half << /ca 0.5 >> /Multiply << /BM /Multiply >> >> >> /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
            resource,
        ];
        assert_pixels("pdftoppm", &document(&objects), &[(50,50,expected),(90,50,[0,0,255])]);
    }
}
