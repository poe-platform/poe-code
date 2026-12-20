use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(height: f64, font: &str, size: f64, flags: i32, rotation: i32, border: &str) -> Vec<u8> {
    let (width, height) = if rotation % 180 == 0 {
        (200., height)
    } else {
        (height, 200.)
    };
    let objects = [
        format!(
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Selected {size} Tf) /DR << /Font << /Selected 5 0 R >> >> >> >>"
        ),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << >> /Annots [4 0 R] >>"
            .into(),
        format!(
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (sample) /Rect [20 20 {} {}] /Q 1 /Ff {flags} {} /MK << /R {rotation} >> {border} >>",
            20. + width,
            20. + height,
            if flags & (1 << 24) != 0 {
                "/MaxLen 3"
            } else {
                ""
            }
        ),
        format!("<< /Type /Font /Subtype /Type1 /Encoding /WinAnsiEncoding {font} >>"),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn fixed_form_text_centers_selected_font_ascent_in_local_widget_geometry() {
    // PDFtk Java 3.3.3: Helvetica 12pt at 10.69/30.69pt in 30/70pt widgets.
    // Other cases exercise the same metric rule, including descender clearance.
    for (height, font, size, border, expected_y) in [
        (30., "/BaseFont /Helvetica", 12., "", 10.692),
        (70., "/BaseFont /Helvetica", 12., "", 30.692),
        (30., "/BaseFont /Courier", 10., "", 11.855),
        (30., "/BaseFont /Times-Italic", 12., "", 10.902),
        (
            30.,
            "/BaseFont /Custom /FontDescriptor << /Ascent 900 /Descent -250 >>",
            12.,
            "",
            9.6,
        ),
        (12., "/BaseFont /Helvetica", 12., "", 2.384),
        (16., "/BaseFont /Helvetica", 12., "/BS << /W 2 /S /B >>", 4.),
        (16., "/BaseFont /Helvetica", 12., "/Border [0 0 3]", 4.384),
    ] {
        for comb in [false, true] {
            for rotation in [0, 90, 180, 270] {
                let flags = if comb { 1 << 24 } else { 0 };
                let value = if comb { "123" } else { "A B" };
                let source = input(height, font, size, flags, rotation, border);
                let data = format!("sample={value}");
                let (mut shell, fs) = Shell::with_memory_fs();
                for (path, bytes) in [
                    (b"/in".as_slice(), source.as_slice()),
                    (b"/fields", data.as_bytes()),
                ] {
                    run_fuse_future(write_fuse_file(
                        &fs.fuse(),
                        path,
                        bytes,
                        &Default::default(),
                    ))
                    .unwrap();
                }
                let mut filled_paint = None;
                for (command, path) in [
                    (
                        "pdftk /in fill_form /fields output /filled uncompress",
                        b"/filled".as_slice(),
                    ),
                    ("pdftk /filled output /flat flatten uncompress", b"/flat"),
                    (
                        "pdftk /in fill_form /fields output /flat flatten uncompress",
                        b"/flat",
                    ),
                ] {
                    let result = shell.exec(command).unwrap();
                    assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                    let output =
                        run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default()))
                            .unwrap();
                    let output = String::from_utf8_lossy(&output);
                    let paint = output
                        .split("/Tx BMC")
                        .nth(1)
                        .unwrap()
                        .split("EMC")
                        .next()
                        .unwrap();
                    let tokens: Vec<_> = paint.split_whitespace().collect();
                    let mut positions = vec![];
                    for (i, token) in tokens.iter().enumerate() {
                        if *token == "Td" || *token == "Tm" {
                            let x: f64 = tokens[i - 2].parse().unwrap();
                            let y: f64 = tokens[i - 1].parse().unwrap();
                            assert!(
                                (y - expected_y).abs() < 0.0001,
                                "height={height} font={font} comb={comb} rotation={rotation}: expected {expected_y}, got {y}"
                            );
                            positions.push(x);
                        }
                    }
                    assert_eq!(positions.len(), if comb { 3 } else { 1 });
                    if font == "/BaseFont /Helvetica" && height >= 30. {
                        assert_eq!(
                            positions,
                            if comb {
                                vec![30., 96.66, 163.33]
                            } else {
                                vec![90.33]
                            }
                        );
                    }
                    if let Some(previous) = &filled_paint {
                        assert_eq!(previous, paint);
                    } else {
                        filled_paint = Some(paint.to_owned());
                    }
                    if path == b"/filled" {
                        assert!(output.contains(&format!("/V ({value})")), "{output}");
                    }
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default()))
                        .unwrap(),
                    source
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/fields", &Default::default()))
                        .unwrap(),
                    data.as_bytes()
                );
            }
        }
    }
}

#[test]
fn multiline_uses_font_bounds_without_clipping_fitting_descenders() {
    for (font, size, height, first, leading) in [
        ("/BaseFont /Helvetica", 12., 70., 59.828, 13.872),
        ("/BaseFont /Helvetica", 10., 60., 51.69, 11.56),
        ("/BaseFont /Courier", 12., 70., 61.34, 12.66),
        (
            "/BaseFont /Custom /FontDescriptor << /Ascent 700 /Descent -200 /FontBBox [-100 -250 1000 900] >>",
            12.,
            70.,
            60.2,
            13.8,
        ),
    ] {
        for flags in [4096, 4096 | (1 << 23)] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let source = input(height, font, size, flags, 0, "");
            let value = "First line\r\nSecond line\r\nThird line\r\nFourth line\r\ngypqj END";
            let data = format!(
                "%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (sample) /V ({}) >>] >> >> endobj",
                value.replace('\r', "\\r").replace('\n', "\\n")
            );
            for (path, bytes) in [
                (b"/in".as_slice(), source.as_slice()),
                (b"/data", data.as_bytes()),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            let mut filled_paint = None;
            for command in [
                "pdftk /in fill_form /data output /filled uncompress",
                "pdftk /filled output /flat flatten uncompress",
                "pdftk /in fill_form /data output /flat flatten uncompress",
            ] {
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                let path = if command.contains("/filled uncompress") {
                    b"/filled".as_slice()
                } else {
                    b"/flat"
                };
                let bytes =
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap();
                let output = String::from_utf8_lossy(&bytes);
                let paint = output
                    .split("/Tx BMC")
                    .nth(1)
                    .unwrap()
                    .split("EMC")
                    .next()
                    .unwrap();
                let tokens: Vec<_> = paint.split_whitespace().collect();
                let offsets: Vec<f64> = tokens
                    .iter()
                    .enumerate()
                    .filter(|(_, token)| **token == "Td")
                    .map(|(i, _)| tokens[i - 1].parse().unwrap())
                    .collect();
                assert_eq!(offsets.len(), 5);
                assert!((offsets[0] - first).abs() < 0.0001, "{paint}");
                for offset in &offsets[1..] {
                    assert!((offset + leading).abs() < 0.0001, "{paint}");
                }
                assert!(paint.contains(&format!("/F1 {size} Tf")));
                assert!(paint.contains("(gypqj END) Tj"));
                if let Some(previous) = &filled_paint {
                    assert_eq!(previous, paint);
                } else {
                    filled_paint = Some(paint.to_owned());
                }
            }
            let fields = shell.exec("pdftk /filled dump_data_fields_utf8").unwrap();
            assert_eq!(fields.exit_code, 0);
            assert!(
                fields.stdout.contains(&format!("FieldValue: {value}")),
                "{fields:?}"
            );
        }
    }
}
