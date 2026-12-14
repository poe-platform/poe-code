use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn pdf(x: i32, y: i32, rotation: u16, inherited: bool) -> Vec<u8> {
    let geometry = format!(
        "/MediaBox [{x} {y} {} {}] /Rotate {rotation}",
        x + 200,
        y + 100
    );
    let boxes = ["CropBox", "BleedBox", "TrimBox", "ArtBox"]
        .map(|key| format!("/{key} [{x} {y} {} {}]", x + 200, y + 100))
        .join(" ");
    let paint = format!("q 1 0 0 rg {} {} 25 35 re f Q\n", x + 160, y + 20);
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".into(),
        format!(
            "<< /Type /Pages /Kids [3 0 R] /Count 1 {} >>",
            if inherited { &geometry } else { "" }
        ),
        format!(
            "<< /Type /Page /Parent 2 0 R {} {boxes} /Resources << >> /Contents 4 0 R /Annots [5 0 R] >>",
            if inherited { "" } else { &geometry }
        ),
        format!("<< /Length {} >>\nstream\n{paint}endstream", paint.len()),
        format!(
            "<< /Type /Annot /Subtype /Link /Rect [{} {} {} {}] >>",
            x + 160,
            y + 20,
            x + 185,
            y + 55
        ),
    ];
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = vec![0];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in &offsets[1..] {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn flatten_rotation_preserves_offset_sheet_and_printed_mark() {
    for (x, y) in [(30, 20), (-70, -40), (0, 0)] {
        for rotation in [90, 180, 270] {
            for inherited in [false, true] {
                let fs = Arc::new(MemoryVfs::new());
                let original = pdf(x, y, rotation, inherited);
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/original.pdf",
                    &original,
                    &Default::default(),
                ))
                .unwrap();
                let mut shell = Shell::new(
                    Arc::new(fs.fuse()),
                    ShellOptions {
                        mode: BackendMode::NativeOnly,
                        ..Default::default()
                    },
                );
                let result = shell
                    .exec(
                        "qpdf original.pdf --flatten-rotation --stream-data=uncompress result.pdf",
                    )
                    .unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                let output = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/result.pdf",
                    &Default::default(),
                ))
                .unwrap();
                let output = String::from_utf8_lossy(&output);
                let (page, note) = match rotation {
                    90 => ([y, x, y + 100, x + 200], [y + 20, x + 15, y + 55, x + 40]),
                    180 => ([x, y, x + 200, y + 100], [x + 15, y + 45, x + 40, y + 80]),
                    _ => ([y, x, y + 100, x + 200], [y + 45, x + 160, y + 80, x + 185]),
                };
                for key in [
                    "MediaBox", "CropBox", "BleedBox", "TrimBox", "ArtBox", "Rect",
                ] {
                    let [a, b, c, d] = if key == "Rect" { note } else { page };
                    assert!(
                        output.contains(&format!("/{key} [ {a} {b} {c} {d} ]")),
                        "{x},{y} rotation {rotation} inherited {inherited}: {output}"
                    );
                }
                let result = shell.exec("pdftoppm -cropbox -r 72 -singlefile -png result.pdf page && convert page.png page.ppm").unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                let ppm = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.ppm",
                    &Default::default(),
                ))
                .unwrap();
                let (w, h, expected) = match rotation {
                    90 => (100, 200, [20, 160, 55, 185]),
                    180 => (200, 100, [15, 20, 40, 55]),
                    _ => (100, 200, [45, 15, 80, 40]),
                };
                let header = format!("P6\n{w} {h}\n255\n");
                let pixels = ppm
                    .strip_prefix(header.as_bytes())
                    .expect("sheet dimensions");
                let mut bounds = [w, h, 0, 0];
                let mut area = 0;
                for (i, rgb) in pixels.as_chunks::<3>().0.iter().enumerate() {
                    if rgb[0] >= 160 && rgb[1] <= 60 && rgb[2] <= 60 {
                        area += 1;
                        bounds[0] = bounds[0].min(i % w);
                        bounds[1] = bounds[1].min(i / w);
                        bounds[2] = bounds[2].max(i % w + 1);
                        bounds[3] = bounds[3].max(i / w + 1);
                    }
                }
                assert_eq!(
                    (area, bounds),
                    (875, expected),
                    "{x},{y} rotation {rotation} inherited {inherited}"
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(
                        &fs.fuse(),
                        b"/original.pdf",
                        &Default::default()
                    ))
                    .unwrap(),
                    original
                );
            }
        }
    }
}

#[test]
fn flatten_rotation_maps_annotation_coordinates() {
    let points = [30, 40, 65, 80, 110, 45, 100, 50];
    let rotated = [
        points,
        [40, 170, 80, 135, 45, 90, 50, 100],
        [170, 200, 135, 160, 90, 195, 100, 190],
        [200, 30, 160, 65, 195, 110, 190, 100],
    ];
    let offset_rotated = [
        points,
        [40, 230, 80, 195, 45, 150, 50, 160],
        [230, 240, 195, 200, 150, 235, 160, 230],
        [240, 30, 200, 65, 235, 110, 230, 100],
    ];
    let shifts = [[0, 0], [60, 90], [150, 70], [130, -60]];
    let offset_shifts = [[0, 0], [60, 150], [210, 110], [170, -60]];
    for (index, rotation) in [0, 90, 180, 270].into_iter().enumerate() {
        for indirect in [false, true] {
            for offset in [false, true] {
                for no_rotate in [false, true] {
                    let geometry = format!(
                        "/Rotate {rotation} /MediaBox {}",
                        if offset {
                            "[30 20 230 260]"
                        } else {
                            "[0 0 200 240]"
                        }
                    );
                    let mut objects = vec![
                        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
                        format!("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 {} >>", if offset { &geometry } else { "" }),
                        format!("<< /Type /Page /Parent 2 0 R /Resources << >> {} /Annots [5 0 R 6 0 R 7 0 R 8 0 R] >>", if offset { "" } else { &geometry }),
                        "<< /Type /Page /Parent 2 0 R /Rotate 0 /Resources << >> /MediaBox [0 0 200 240] /Annots [9 0 R 10 0 R 11 0 R 12 0 R] >>".to_owned(),
                    ];
                    for _ in 0..2 {
                        for (subtype, key, direct, reference) in [
                            (
                                "Ink",
                                "InkList",
                                "[[30 40 65 80 110 45] [110 45 100 50]]",
                                "13 0 R",
                            ),
                            (
                                "Highlight",
                                "QuadPoints",
                                "[30 40 65 80 110 45 100 50]",
                                "14 0 R",
                            ),
                            ("Line", "L", "[30 40 65 80]", "15 0 R"),
                            ("Polygon", "Vertices", "[30 40 65 80 110 45]", "16 0 R"),
                        ] {
                            objects.push(format!("<< /Type /Annot /Subtype /{subtype} /Rect [25 35 115 85] /F {} /Contents (preserved note) /C [1 0 0] /{key} {} >>", if no_rotate {20} else {4}, if indirect {reference} else {direct}));
                        }
                    }
                    objects.extend(
                        [
                            "[16 0 R [110 45 100 50]]",
                            "[17 0 R 40 65 80 110 45 100 50]",
                            "[17 0 R 40 65 80]",
                            "[17 0 R 40 65 80 110 45]",
                            "30",
                        ]
                        .map(str::to_owned),
                    );
                    let mut input = "%PDF-1.4\n".to_owned();
                    let mut offsets = vec![];
                    for (i, object) in objects.iter().enumerate() {
                        offsets.push(input.len());
                        writeln!(input, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
                    }
                    let xref = input.len();
                    writeln!(input, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
                    for offset in offsets {
                        writeln!(input, "{offset:010} 00000 n ").unwrap();
                    }
                    write!(
                        input,
                        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                        objects.len() + 1
                    )
                    .unwrap();
                    let fs = Arc::new(MemoryVfs::new());
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        b"/in.pdf",
                        input.as_bytes(),
                        &Default::default(),
                    ))
                    .unwrap();
                    let mut shell = Shell::new(
                        Arc::new(fs.fuse()),
                        ShellOptions {
                            mode: BackendMode::NativeOnly,
                            ..Default::default()
                        },
                    );
                    let result = shell
                        .exec("qpdf in.pdf --flatten-rotation out.pdf")
                        .unwrap();
                    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
                    let report = shell.exec("qpdf out.pdf --json").unwrap();
                    assert_eq!(report.exit_code, 0, "{}", report.stderr);
                    let json = mcp_protocol_rust::json::parse(
                        report.stdout.as_bytes(),
                        Default::default(),
                    )
                    .unwrap();
                    let mcp_protocol_rust::json::Value::Array(qpdf) = json.get("qpdf").unwrap()
                    else {
                        panic!("qpdf objects")
                    };
                    let objects = &qpdf[1];
                    let resolve = |v: &mcp_protocol_rust::json::Value| {
                        if let mcp_protocol_rust::json::Value::String(s) = v {
                            objects
                                .get(&format!("obj:{}", String::from_utf16_lossy(s)))
                                .and_then(|o| o.get("value"))
                                .unwrap_or(v)
                                .clone()
                        } else {
                            v.clone()
                        }
                    };
                    let shift = if offset {
                        offset_shifts[index]
                    } else {
                        shifts[index]
                    };
                    let expected = if no_rotate {
                        std::array::from_fn(|i| points[i] + shift[i % 2])
                    } else if offset {
                        offset_rotated[index]
                    } else {
                        rotated[index]
                    };
                    let mcp_protocol_rust::json::Value::Array(pages) = json.get("pages").unwrap()
                    else {
                        panic!("pages")
                    };
                    for (page_index, page) in pages.iter().enumerate() {
                        let page = resolve(page.get("object").unwrap());
                        let mcp_protocol_rust::json::Value::Array(annots) =
                            resolve(page.get("/Annots").unwrap())
                        else {
                            panic!("annotations")
                        };
                        let p = if page_index == 0 { expected } else { points };
                        for (i, key) in ["/InkList", "/QuadPoints", "/L", "/Vertices"]
                            .into_iter()
                            .enumerate()
                        {
                            let annotation = resolve(&annots[i]);
                            let value = resolve(annotation.get(key).unwrap());
                            let mcp_protocol_rust::json::Value::Array(mut values) = value else {
                                panic!("coordinates")
                            };
                            let expected = match i {
                                0 => {
                                    values = values
                                        .into_iter()
                                        .flat_map(|v| {
                                            let mcp_protocol_rust::json::Value::Array(v) =
                                                resolve(&v)
                                            else {
                                                panic!("stroke")
                                            };
                                            v
                                        })
                                        .collect();
                                    [&p[..6], &p[4..]].concat()
                                }
                                1 => p.to_vec(),
                                2 => p[..4].to_vec(),
                                _ => p[..6].to_vec(),
                            };
                            let actual: Vec<_> = values
                                .iter()
                                .map(|v| {
                                    let mcp_protocol_rust::json::Value::Number(n) = resolve(v)
                                    else {
                                        panic!("number")
                                    };
                                    n as i32
                                })
                                .collect();
                            assert_eq!(
                                actual, expected,
                                "rotation={rotation} indirect={indirect} offset={offset} NoRotate={no_rotate} page={page_index} {key}"
                            );
                            assert_eq!(
                                annotation.get("/Contents"),
                                Some(&mcp_protocol_rust::json::Value::String(
                                    "u:preserved note".encode_utf16().collect()
                                ))
                            );
                            assert!(annotation.get("/AP").is_none());
                        }
                    }
                }
            }
        }
    }
}
