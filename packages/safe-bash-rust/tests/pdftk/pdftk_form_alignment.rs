use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(size: f64, align: usize, comb: bool, custom: bool, differences: bool) -> Vec<u8> {
    let objects = [
        format!(
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Selected {size} Tf) /DR << /Font << /Selected 5 0 R >> >> >> >>"
        ),
        "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 180] /Resources << >> /Annots [4 0 R] >>"
            .into(),
        format!(
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) /Rect [30 80 230 150] /Q {align} {} >>",
            if comb { "/Ff 16777216 /MaxLen 4" } else { "" }
        ),
        format!(
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding {} {} >>",
            if differences {
                "<< /BaseEncoding /WinAnsiEncoding /Differences [40 /W /i 87 /.notdef 105 /.notdef] >>"
            } else {
                "/WinAnsiEncoding"
            },
            if custom {
                "/FirstChar 87 /LastChar 87 /Widths [1000] /FontDescriptor << /MissingWidth 200 >>"
            } else {
                ""
            }
        ),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 180] /Resources << >> /Contents 7 0 R >>"
            .into(),
        "<< /Length 26 >>\nstream\n0 0 1 rg 0 0 260 180 re f\n\nendstream".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 8\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn form_alignment_uses_selected_font_metrics_for_fill_and_flatten() {
    for (text, size, units, custom, comb, differences) in [
        ("WWWW", 48., 3776, false, false, false),
        ("WWWW", 52.9, 3776, false, false, false),
        ("iiii", 48., 888, false, false, false),
        ("WiWi", 24., 2332, false, false, false),
        ("WiWi", 12., 2332, false, false, false),
        ("Wi", 24., 1200, true, false, false),
        ("Wi", 24., 1166, false, false, true),
        ("WWWW", 24., 3776, false, true, false),
        ("WiWi", 24., 2332, false, true, false),
        ("Wi", 24., 1200, true, true, false),
    ] {
        for align in 0..=2 {
            let (mut shell, fs) = Shell::with_memory_fs();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in",
                &input(size, align, comb, custom, differences),
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/fields",
                format!("field={text}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            for command in [
                "pdftk /in fill_form /fields output /filled uncompress",
                "pdftk /filled output /flat flatten uncompress",
                "pdftk /in fill_form /fields output /flat flatten uncompress",
            ] {
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                let path = if command.contains("/filled uncompress") {
                    b"/filled".as_slice()
                } else {
                    b"/flat".as_slice()
                };
                let output =
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap();
                let output = String::from_utf8_lossy(&output);
                let width = units as f64 * size / 1000.;
                let x = if comb {
                    (50. - if custom { 1000. } else { 944. } * size / 1000.) / 2.
                } else if align == 1 {
                    (200. - width) / 2.
                } else if align == 2 {
                    (198. - width).max(0.)
                } else {
                    2.
                };
                let x = format!("{x:.2}").parse::<f64>().unwrap();
                let y = ((70. - 0.718 * size) / 2. * 10000.).round() / 10000.;
                let expected = if comb {
                    format!("1 0 0 1 {x} {y} Tm (W)")
                } else {
                    format!("{x} {y} Td (")
                };
                assert!(
                    output.contains(&expected),
                    "{text} {size} Q={align} custom={custom}: {expected}\n{output}"
                );
                if comb {
                    for (index, ch) in text.chars().enumerate() {
                        let units = if ch == 'W' {
                            if custom { 1000. } else { 944. }
                        } else if custom {
                            200.
                        } else {
                            222.
                        };
                        let x = index as f64 * 50. + (50. - units * size / 1000.) / 2.;
                        let x = format!("{x:.2}").parse::<f64>().unwrap();
                        assert!(
                            output.contains(&format!("1 0 0 1 {x} {y} Tm (")),
                            "{text}: cell {index}"
                        );
                    }
                }
                assert!(output.contains("0 0 1 rg 0 0 260 180 re f"));
            }
        }
    }
}
