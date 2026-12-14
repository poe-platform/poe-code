use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};
use std::fmt::Write;

fn pdf(
    w: f64,
    h: f64,
    rotation: u16,
    origin: (f64, f64),
    user_unit: Option<f64>,
    crop: Option<[f64; 4]>,
    paint: &str,
) -> Vec<u8> {
    let unit = user_unit.map_or(String::new(), |unit| format!("/UserUnit {unit}"));
    let crop = crop.map_or(String::new(), |b| {
        format!("/CropBox [{} {} {} {}]", b[0], b[1], b[2], b[3])
    });
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [{} {} {} {}] /Rotate {rotation} {unit} {crop} /Resources << >> /Contents 4 0 R >>",
            origin.0,
            origin.1,
            origin.0 + w,
            origin.1 + h
        ),
        format!("<< /Length {} >>\nstream\n{paint}\nendstream", paint.len()),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 5\n0000000000 65535 f ").unwrap();
    for offset in &offsets[1..] {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn pdftk_and_qpdf_keep_distinct_stamp_geometry() {
    for (w, h, rotation, shifted, pdftk, qpdf) in [
        (100., 100., 0, false, "2 0 0 2 0 50", "1 0 0 1 50 100"),
        (400., 400., 0, false, "0.5 0 0 0.5 0 50", "0.5 0 0 0.5 0 50"),
        (200., 300., 0, false, "", "1 0 0 1 0 0"),
        (100., 100., 90, false, "0 2 -2 0 200 50", "0 1 -1 0 150 100"),
        (
            100.,
            100.,
            180,
            false,
            "-2 0 0 -2 200 250",
            "-1 0 0 -1 150 200",
        ),
        (100., 100., 270, false, "0 -2 2 0 0 250", "0 -1 1 0 50 200"),
        (100., 100., 0, true, "2 0 0 2 -30 30", "1 0 0 1 40 100"),
    ] {
        for command in ["pdftk", "qpdf"] {
            for underlay in [false, true] {
                let fs = MemoryVfs::new();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &pdf(
                        200.,
                        300.,
                        rotation,
                        if shifted { (10., 20.) } else { (0., 0.) },
                        None,
                        None,
                        "",
                    ),
                    &Default::default(),
                ))
                .unwrap();
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/stamp.pdf",
                    &pdf(
                        w,
                        h,
                        0,
                        if shifted { (20., 20.) } else { (0., 0.) },
                        None,
                        None,
                        "1 0 0 rg 30 40 20 30 re f",
                    ),
                    &Default::default(),
                ))
                .unwrap();
                let args = if command == "pdftk" {
                    vec![
                        "/in.pdf",
                        if underlay { "background" } else { "stamp" },
                        "/stamp.pdf",
                        "output",
                        "/out.pdf",
                        "uncompress",
                    ]
                } else {
                    vec![
                        "/in.pdf",
                        "/out.pdf",
                        if underlay { "--underlay" } else { "--overlay" },
                        "/stamp.pdf",
                        "--",
                        "--qdf",
                        "--stream-data=uncompress",
                    ]
                }
                .into_iter()
                .map(String::from)
                .collect::<Vec<_>>();
                let out = try_run_archive_command(
                    command,
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
                )
                .unwrap();
                assert_eq!(out.exit_code, 0, "{command}: {}", out.stderr);
                // Pixel bounds qualified with native PDFtk/qpdf at 72 DPI. The
                // shifted PDFtk case includes both page origins.
                let args =
                    ["-png", "-r", "72", "-singlefile", "/out.pdf", "/page"].map(String::from);
                let rendered = try_run_archive_command(
                    "pdftoppm",
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
                )
                .unwrap();
                assert_eq!(rendered.exit_code, 0, "{}", rendered.stderr);
                let args = ["/page.png", "/page.ppm"].map(String::from);
                let converted = try_run_archive_command(
                    "convert",
                    &args,
                    "",
                    "/",
                    &Default::default(),
                    &fs.fuse(),
                    &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
                )
                .unwrap();
                assert_eq!(converted.exit_code, 0, "{}", converted.stderr);
                let ppm = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.ppm",
                    &Default::default(),
                ))
                .unwrap();
                let (pw, ph) = if rotation == 90 || rotation == 270 {
                    (300, 200)
                } else {
                    (200, 300)
                };
                let header = format!("P6\n{pw} {ph}\n255\n");
                let pixels = ppm.strip_prefix(header.as_bytes()).unwrap();
                let mut bounds = (pw, ph, 0, 0);
                for (i, pixel) in pixels.as_chunks::<3>().0.iter().enumerate() {
                    if pixel[1] < 128 && pixel[0] > 200 {
                        bounds.0 = bounds.0.min(i % pw);
                        bounds.1 = bounds.1.min(i / pw);
                        bounds.2 = bounds.2.max(i % pw);
                        bounds.3 = bounds.3.max(i / pw);
                    }
                }
                let expected = if shifted {
                    if command == "pdftk" {
                        (20, 150, 59, 209)
                    } else {
                        (60, 150, 79, 179)
                    }
                } else if w == 400. {
                    (15, 215, 24, 229)
                } else if w == 200. {
                    (30, 230, 49, 259)
                } else if rotation == 90 || rotation == 270 {
                    if command == "pdftk" {
                        (110, 60, 149, 119)
                    } else {
                        (130, 80, 149, 109)
                    }
                } else if command == "pdftk" {
                    (60, 110, 99, 169)
                } else {
                    (80, 130, 99, 159)
                };
                assert_eq!(
                    bounds, expected,
                    "{command} {w}x{h} rotation {rotation} shifted {shifted}"
                );
                let bytes =
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default()))
                        .unwrap();
                let text = String::from_utf8_lossy(&bytes);
                let matrix = if command == "pdftk" { pdftk } else { qpdf };
                if matrix.is_empty() {
                    assert!(!text.contains(" cm"), "{text}");
                } else {
                    assert!(
                        text.contains(&format!("{matrix} cm")),
                        "{command} {w}x{h} rotation {rotation} shifted {shifted}: {text}"
                    );
                }
            }
        }
    }
}

#[test]
fn qpdf_stamp_scales_relative_page_units_and_still_fits_the_destination() {
    for (source_unit, target_unit, matrix, expected) in [
        (Some(2.), Some(1.), "2 0 0 2 100 100", (120, 240, 160, 280)),
        (
            Some(1.),
            Some(2.),
            "0.5 0 0 0.5 175 175",
            (180, 210, 190, 220),
        ),
        (Some(2.), Some(2.), "1 0 0 1 150 150", (160, 220, 180, 240)),
        (None, None, "1 0 0 1 150 150", (160, 220, 180, 240)),
        (Some(2.), None, "2 0 0 2 100 100", (120, 240, 160, 280)),
        (None, Some(2.), "0.5 0 0 0.5 175 175", (180, 210, 190, 220)),
        (Some(10.), Some(1.), "4 0 0 4 0 0", (40, 280, 120, 360)),
    ] {
        for layer in ["--overlay", "--underlay"] {
            let fs = MemoryVfs::new();
            let target = pdf(400., 400., 0, (0., 0.), target_unit, None, "");
            let source = pdf(
                100.,
                100.,
                0,
                (0., 0.),
                source_unit,
                None,
                "1 0 0 rg 10 10 20 20 re f",
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/original.pdf",
                &target,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/stamp.pdf",
                &source,
                &Default::default(),
            ))
            .unwrap();
            let args = [
                "/original.pdf",
                layer,
                "/stamp.pdf",
                "--",
                "/result.pdf",
                "--qdf",
                "--stream-data=uncompress",
            ]
            .map(String::from);
            let result = try_run_archive_command(
                "qpdf",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let output = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.pdf",
                &Default::default(),
            ))
            .unwrap();
            assert!(
                String::from_utf8_lossy(&output).contains(&format!("{matrix} cm")),
                "{layer} source {source_unit:?}, target {target_unit:?}: {}",
                String::from_utf8_lossy(&output)
            );
            let args = ["-r", "72", "-singlefile", "/result.pdf", "/rendered"].map(String::from);
            let rendered = try_run_archive_command(
                "pdftoppm",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_eq!((rendered.exit_code, rendered.stderr.as_str()), (0, ""));
            let ppm = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/rendered.ppm",
                &Default::default(),
            ))
            .unwrap();
            // Physical-DPI rendering scales both the target page and its stamped paint.
            let unit = target_unit.unwrap_or(1.) as usize;
            let size = 400 * unit;
            let expected = (expected.0 * unit, expected.1 * unit, expected.2 * unit, expected.3 * unit);
            let header = format!("P6\n{size} {size}\n255\n");
            let pixels = ppm.strip_prefix(header.as_bytes()).unwrap();
            let mut bounds = (size, size, 0, 0);
            let mut count = 0;
            for (i, pixel) in pixels.as_chunks::<3>().0.iter().enumerate() {
                if pixel[0] >= 160 && pixel[1] <= 60 && pixel[2] <= 60 {
                    count += 1;
                    bounds.0 = bounds.0.min(i % size);
                    bounds.1 = bounds.1.min(i / size);
                    bounds.2 = bounds.2.max(i % size + 1);
                    bounds.3 = bounds.3.max(i / size + 1);
                }
            }
            assert_eq!(
                bounds, expected,
                "{layer} source {source_unit:?}, target {target_unit:?}"
            );
            assert_eq!(count, (expected.2 - expected.0) * (expected.3 - expected.1));
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/original.pdf",
                    &Default::default()
                ))
                .unwrap(),
                target
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/stamp.pdf",
                    &Default::default()
                ))
                .unwrap(),
                source
            );
        }
    }
}

#[test]
fn pdftk_stamp_origins_match_native_pdftk() {
    use mcp_protocol_rust::json::{self, Value};
    let Value::Array(cases) = json::parse(
        include_bytes!("../../../../tests/fixtures/media/pdftk-stamp-origins.json"),
        Default::default(),
    )
    .unwrap() else {
        panic!("cases")
    };
    let number = |value: &Value| {
        let Value::Number(n) = value else {
            panic!("number")
        };
        n.to_string().parse::<f64>().unwrap()
    };
    let numbers = |value: &Value| {
        let Value::Array(values) = value else {
            panic!("array")
        };
        values.iter().map(number).collect::<Vec<_>>()
    };
    for case in cases {
        for operation in ["stamp", "multistamp", "background", "multibackground"] {
            let fs = MemoryVfs::new();
            for (name, path) in [
                ("target", b"/in".as_slice()),
                ("source", b"/source".as_slice()),
            ] {
                let bounds: [f64; 4] = numbers(case.get(name).unwrap()).try_into().unwrap();
                let crop = numbers(case.get(&format!("{name}Crop")).unwrap())
                    .try_into()
                    .unwrap();
                let rotation = number(case.get(&format!("{name}Rotation")).unwrap()) as u16;
                let bytes = pdf(
                    bounds[2] - bounds[0],
                    bounds[3] - bounds[1],
                    rotation,
                    (bounds[0], bounds[1]),
                    None,
                    Some(crop),
                    "1 0 0 rg 30 40 20 30 re f",
                );
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    &bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let args =
                ["/in", operation, "/source", "output", "/out", "uncompress"].map(String::from);
            let result = try_run_archive_command(
                "pdftk",
                &args,
                "",
                "/",
                &Default::default(),
                &fs.fuse(),
                &safe_bash_rust::ExecutionBudget::new(Default::default(), None),
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            let text = String::from_utf8_lossy(&bytes);
            let matrix = text
                .lines()
                .find_map(|line| line.strip_suffix(" cm"))
                .map(|line| {
                    line.split_whitespace()
                        .map(|n| n.parse::<f64>().unwrap())
                        .collect::<Vec<_>>()
                })
                .unwrap_or(vec![1., 0., 0., 1., 0., 0.]);
            let expected: Vec<f64> = numbers(case.get("matrix").unwrap());
            for (actual, expected) in matrix.iter().zip(expected) {
                assert!(
                    (actual - expected).abs() < 0.011,
                    "{:?} {operation}: {matrix:?}",
                    case.get("name")
                );
            }
        }
    }
}
