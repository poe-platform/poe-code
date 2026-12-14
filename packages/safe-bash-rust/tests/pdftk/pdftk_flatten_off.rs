use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn button_pdf(radio: bool, normal: &str, flags: u32, transformed: bool) -> Vec<u8> {
    let off = "0 0 1 rg -10 -10 40 40 re f 1 1 1 rg 0 0 20 20 re f 0 0 0 RG 2 w 1 1 18 18 re S";
    let on = "0 0 0 rg 0 0 20 20 re f";
    let background = "0 0 1 rg 0 0 100 100 re f";
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R 10 0 R] /Count 2 >>".into(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [{}] >>", if radio { "5 0 R 6 0 R" } else { "5 0 R" }),
        format!("<< /FT /Btn /T (button) /V /{} /Ff {} /Kids [{}] >>", if radio { "Yes" } else { "Off" }, if radio { 32768 } else { 0 }, if radio { "5 0 R 6 0 R" } else { "5 0 R" }),
        format!("<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [10 10 30 30] /F {flags} /AS /Off /AP << /N {normal} >> >>"),
        "<< /Type /Annot /Subtype /Widget /Parent 4 0 R /Rect [50 10 70 30] /AS /Yes /AP << /N << /Off 7 0 R /Yes 8 0 R >> >> >>".into(),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] {} /Resources << >> /Length {} >>\nstream\n{off}\nendstream", if transformed { "/Matrix [0 2 -2 0 50 10]" } else { "" }, off.len()),
        format!("<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Resources << >> /Length {} >>\nstream\n{on}\nendstream", on.len()),
        "<< /Off 7 0 R /Yes 8 0 R >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 11 0 R >>".into(),
        format!("<< /Length {} >>\nstream\n{background}\nendstream", background.len()),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 12\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 12 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn flatten_preserves_off_appearances_for_checkboxes_and_radio_groups() {
    for radio in [false, true] {
        for (normal, flags, transformed, visible) in [
            ("<< /Off 7 0 R /Yes 8 0 R >>", 0, false, true),
            ("9 0 R", 0, true, true),
            ("7 0 R", 0, false, true),
            ("<< /Yes 8 0 R >>", 0, false, false),
            ("9 0 R", 1, false, false),
            ("9 0 R", 2, false, false),
        ] {
            for mode in ["", "compress", "uncompress"] {
                let context = format!(
                    "radio={radio}, normal={normal}, flags={flags}, transformed={transformed}, mode={mode}"
                );
                let (mut shell, fs) = Shell::with_memory_fs();
                let input = button_pdf(radio, normal, flags, transformed);
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &input,
                    &Default::default(),
                ))
                .unwrap();
                let result = shell
                    .exec(&format!("pdftk /in.pdf output /out.pdf flatten {mode}"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{context}: {result:?}");
                let fields = shell.exec("pdftk /out.pdf dump_data_fields").unwrap();
                assert_eq!(fields.exit_code, 0, "{context}: {fields:?}");
                assert_eq!(fields.stdout, "", "{context}");
                let mut renders = vec![];
                for path in ["in", "out"] {
                    // Missing and suppressed appearances are checked against blank output.
                    if path == "in" && !visible {
                        continue;
                    }
                    let result = shell
                        .exec(&format!("pdftoppm -r 72 /{path}.pdf /page"))
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{context}: {result:?}");
                    renders.push(
                        (1..=2)
                            .map(|page| {
                                run_fuse_future(read_fuse_file(
                                    &fs.fuse(),
                                    format!("/page-{page}.ppm").as_bytes(),
                                    &Default::default(),
                                ))
                                .unwrap()
                            })
                            .collect::<Vec<_>>(),
                    );
                }
                let pixels = renders.last().unwrap()[0]
                    .strip_prefix(b"P6\n100 100\n255\n")
                    .unwrap();
                let dark = |left: usize| {
                    (70..90)
                        .flat_map(|y| (left..left + 20).map(move |x| (x, y)))
                        .filter(|&(x, y)| pixels[(y * 100 + x) * 3..][..3].iter().all(|c| *c == 0))
                        .count()
                };
                assert_eq!(dark(10) > 0, visible, "{context}: unchecked outline");
                assert_eq!(dark(50) > 0, radio, "{context}: selected radio");
                assert!(
                    pixels[(80 * 100 + 20) * 3..][..3].iter().all(|c| *c == 255),
                    "{context}: unchecked center stays empty"
                );
                if visible {
                    assert!(
                        renders[0][0] == renders[1][0],
                        "{context}: visible pixels changed"
                    );
                    assert!(
                        renders[0][1] == renders[1][1],
                        "{context}: unrelated page changed"
                    );
                }
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    input
                );
            }
        }
    }
}
