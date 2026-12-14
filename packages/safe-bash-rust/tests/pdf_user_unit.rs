use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits,
    commands::{archive::try_run_archive_command, codecs::inflate_raw},
};

fn pdf(unit: &str, rotation: u16) -> Vec<u8> {
    let content = "1 0 0 rg 20 20 20 10 re f";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        // UserUnit is a page property, not an inherited page-tree attribute.
        "<< /Type /Pages /Kids [3 0 R] /Count 1 /UserUnit 9 >>".to_owned(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [-10 -20 110 60] /CropBox [0 -10 100 50] /Rotate {rotation} {unit} /Contents 4 0 R /Resources << >> >>"
        ),
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ),
        "2".to_owned(),
    ];
    let mut pdf = b"%PDF-1.7\n".to_vec();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend_from_slice(format!("{} 0 obj\n{object}\nendobj\n", i + 1).as_bytes());
    }
    let xref = pdf.len();
    pdf.extend_from_slice(b"xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets {
        pdf.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend_from_slice(
        format!("trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    pdf
}

fn render(
    command: &str,
    unit: &str,
    rotation: u16,
    flags: &[&str],
    limits: ShellLimits,
    success: bool,
) -> Vec<u8> {
    let fs = MemoryVfs::new();
    for (path, bytes) in [
        (b"/input.pdf".as_slice(), pdf(unit, rotation)),
        (b"/page.png", b"original".to_vec()),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let initial_entries = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
    let budget = ExecutionBudget::new(limits, None);
    let args: Vec<_> = ["-png", "-singlefile", "-r", "72"]
        .into_iter()
        .chain(flags.iter().copied())
        .chain(["/input.pdf", "/page"])
        .map(str::to_owned)
        .collect();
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
    assert_eq!(
        result.exit_code == 0,
        success,
        "{command} {unit} rotation={rotation} {flags:?}: {}",
        result.stderr
    );
    assert_eq!(budget.alloc_guard.current_bytes(), 0);
    let entries = read_fuse_directory(&fs.fuse(), b"/", &Default::default()).unwrap();
    assert_eq!(entries, initial_entries, "scratch files remain");
    let bytes = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/page.png",
        &Default::default(),
    ))
    .unwrap();
    if !success {
        assert_eq!(bytes, b"original");
    }
    bytes
}

fn pixels(png: &[u8]) -> ([usize; 2], Vec<u8>, [u32; 2]) {
    let word = |bytes: &[u8]| u32::from_be_bytes(bytes.try_into().unwrap());
    let size = [word(&png[16..20]) as usize, word(&png[20..24]) as usize];
    let mut compressed = Vec::new();
    let mut density = [0; 2];
    let mut at = 8;
    while at < png.len() {
        let len = word(&png[at..at + 4]) as usize;
        let data = &png[at + 8..at + 8 + len];
        match &png[at + 4..at + 8] {
            b"IDAT" => compressed.extend_from_slice(data),
            b"pHYs" => {
                density = [word(&data[..4]), word(&data[4..8])];
                assert_eq!(data[8], 1);
            }
            _ => {}
        }
        at += len + 12;
    }
    let raw = inflate_raw(&compressed[2..]).unwrap().0;
    let channels = match png[25] {
        2 => 3,
        6 => 4,
        other => panic!("unexpected PNG color {other}"),
    };
    let mut rgb = Vec::new();
    for row in raw.chunks_exact(size[0] * channels + 1) {
        assert_eq!(row[0], 0);
        for pixel in row[1..].chunks_exact(channels) {
            rgb.extend_from_slice(&pixel[..3]);
        }
    }
    (size, rgb, density)
}

#[test]
fn physical_dpi_scales_dimensions_paint_and_crop_once() {
    for command in ["pdftoppm", "pdftocairo"] {
        for (unit, factor) in [
            ("", 1.),
            ("/UserUnit 1", 1.),
            ("/UserUnit 2", 2.),
            ("/UserUnit 0.5", 0.5),
            ("/UserUnit 5 0 R", 2.),
            ("/UserUnit 0", 1.),
            ("/UserUnit -1", 1.),
        ] {
            for rotation in [0, 90, 270] {
                for crop in [false, true] {
                    let flags = if crop { &["-cropbox"][..] } else { &[] };
                    let png = render(command, unit, rotation, flags, ShellLimits::default(), true);
                    let (size, rgb, density) = pixels(&png);
                    let (w, h, x, y) = if crop {
                        (100., 60., 20., 20.)
                    } else {
                        (120., 80., 30., 30.)
                    };
                    let (dims, bounds) = match rotation {
                        90 => ([h, w], [h - y - 10., x, h - y, x + 20.]),
                        270 => ([h, w], [y, w - x - 20., y + 10., w - x]),
                        _ => ([w, h], [x, y, x + 20., y + 10.]),
                    };
                    assert_eq!(
                        size,
                        dims.map(|n| (n * factor) as usize),
                        "{command} {unit} {rotation} crop={crop}"
                    );
                    assert_eq!(density, [2834; 2], "physical DPI must stay at 72");
                    let [left, top, right, bottom] = bounds.map(|n| (n * factor) as usize);
                    for (i, pixel) in rgb.as_chunks::<3>().0.iter().enumerate() {
                        let (x, y) = (i % size[0], i / size[0]);
                        let expected = if (left..right).contains(&x) && (top..bottom).contains(&y) {
                            [255, 0, 0]
                        } else {
                            [255; 3]
                        };
                        assert_eq!(
                            pixel, &expected,
                            "{command} {unit} {rotation} crop={crop} at {x},{y}"
                        );
                    }
                }
            }
        }
    }
}

#[test]
fn explicit_pixel_targets_do_not_grow_with_user_unit() {
    for command in ["pdftoppm", "pdftocairo"] {
        for rotation in [0, 90, 270] {
            for flags in [
                &["-scale-to", "60"][..],
                &["-scale-to-x", "60", "-scale-to-y", "40"],
                &["-scale-to-x", "60", "-scale-to-y", "-1"],
            ] {
                let baseline = pixels(&render(
                    command,
                    "",
                    rotation,
                    flags,
                    ShellLimits::default(),
                    true,
                ));
                for unit in ["/UserUnit 2", "/UserUnit 0.5"] {
                    let actual = pixels(&render(
                        command,
                        unit,
                        rotation,
                        flags,
                        ShellLimits::default(),
                        true,
                    ));
                    assert_eq!(
                        actual.0, baseline.0,
                        "{command} {unit} {rotation} {flags:?}"
                    );
                    assert_eq!(
                        actual.1, baseline.1,
                        "{command} {unit} {rotation} {flags:?}"
                    );
                }
            }
        }
    }
}

#[test]
fn enlarged_rasters_obey_limits_and_release_memory() {
    for command in ["pdftoppm", "pdftocairo"] {
        for unit in ["/UserUnit 2", "/UserUnit 75000"] {
            render(
                command,
                unit,
                90,
                &[],
                ShellLimits {
                    max_input_bytes: 64 * 1024,
                    ..Default::default()
                },
                false,
            );
        }
        render(
            command,
            "/UserUnit 2",
            270,
            &[],
            ShellLimits {
                max_memory_bytes: 32,
                ..Default::default()
            },
            false,
        );
        render(
            command,
            "/UserUnit 2",
            270,
            &[],
            ShellLimits::default(),
            true,
        );
    }
}

#[test]
fn anisotropic_dpi_and_pixel_crops_keep_their_units() {
    for command in ["pdftoppm", "pdftocairo"] {
        let (size, rgb, density) = pixels(&render(
            command,
            "/UserUnit 2",
            0,
            &[
                "-cropbox", "-rx", "144", "-ry", "72", "-x", "80", "-y", "40", "-W", "80", "-H",
                "20",
            ],
            ShellLimits::default(),
            true,
        ));
        assert_eq!(size, [80, 20]);
        assert!(
            rgb.as_chunks::<3>()
                .0
                .iter()
                .all(|pixel| *pixel == [255, 0, 0])
        );
        assert_eq!(density, [5669, 2834]);
    }
}
