use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(state: &str) -> Vec<u8> {
    let kids = if state == "Yes" {
        "7 0 R 6 0 R"
    } else {
        "6 0 R 7 0 R"
    };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R 10 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Resources << >> /Annots [4 0 R 6 0 R 7 0 R] >>".into(),
        format!("<< /Subtype /Widget /FT /Btn /T (check) /V /{state} /AS /{state} /Rect [10 20 30 40] /AP << /N << /Off 8 0 R /{state} 9 0 R >> >> >>"),
        format!("<< /FT /Btn /Ff 32768 /T (radio) /V /{state} /Kids [{kids}] >>"),
        "<< /Subtype /Widget /Parent 5 0 R /AS /Other /Rect [40 20 60 40] /AP << /N << /Off 8 0 R /Other 9 0 R >> >> >>".into(),
        format!("<< /Subtype /Widget /Parent 5 0 R /AS /{state} /Rect [70 20 90 40] /AP << /N << /Off 8 0 R /{state} 9 0 R >> >> >>"),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 4 >>\nstream\nq Q\nendstream".into(),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 23 >>\nstream\n1 0 0 rg 0 0 20 20 re f\nendstream".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Resources << >> /Contents 11 0 R >>".into(),
        "<< /Length 24 >>\nstream\n0 0 1 rg 0 0 100 60 re f\nendstream".into(),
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
fn button_export_names_remain_literal_through_fill_and_flatten() {
    for state in ["0", "false", "true", "Yes", "Custom", "Off"] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let original = input(if state == "Off" { "false" } else { state });
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &original,
            &Default::default(),
        ))
        .unwrap();
        let data = format!(
            "<xfdf><fields><field name=\"check\"><value>{state}</value></field><field name=\"radio\"><value>{state}</value></field></fields></xfdf>"
        );
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/fields",
            data.as_bytes(),
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "pdftk /in fill_form /fields output /filled uncompress",
            "pdftk /filled output /separate flatten uncompress",
            "pdftk /in fill_form /fields output /together flatten uncompress",
        ] {
            let result = shell.exec(command).unwrap();
            assert_eq!(result.exit_code, 0, "{state}: {command}: {result:?}");
        }
        let filled =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/filled", &Default::default())).unwrap();
        let text = String::from_utf8_lossy(&filled);
        assert_eq!(
            text.matches(&format!("/V /{state}")).count(),
            2,
            "{state}: {text}"
        );
        assert_eq!(
            text.matches(&format!("/AS /{state}")).count(),
            if state == "Off" { 4 } else { 3 },
            "{state}: {text}"
        );
        assert!(
            !text.contains("/AS /Other"),
            "radio sibling must be off: {text}"
        );
        for path in ["filled", "separate", "together"] {
            if path != "filled" {
                let result = shell
                    .exec(&format!("pdftk /{path} dump_data_fields_utf8"))
                    .unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert!(result.stdout.is_empty(), "{result:?}");
            }
            let result = shell
                .exec(&format!("pdftoppm -r 72 /{path} /page"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{result:?}");
            let pixels = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page-1.ppm",
                &Default::default(),
            ))
            .unwrap();
            let pixels = pixels.strip_prefix(b"P6\n100 60\n255\n").unwrap();
            for (i, x) in [20, 50, 80].into_iter().enumerate() {
                let expected = if state == "Off" || i == 1 {
                    [255, 255, 255]
                } else {
                    [255, 0, 0]
                };
                assert_eq!(
                    pixels[(30 * 100 + x) * 3..][..3],
                    expected,
                    "{state}: {path}: widget {i}"
                );
            }
            let control = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page-2.ppm",
                &Default::default(),
            ))
            .unwrap();
            let control = control.strip_prefix(b"P6\n100 60\n255\n").unwrap();
            assert!(
                control
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .all(|pixel| *pixel == [0, 0, 255])
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            original
        );
    }
}
