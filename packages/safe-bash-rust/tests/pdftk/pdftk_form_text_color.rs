use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(da: &str, inherited: bool) -> Vec<u8> {
    let appearance = format!("/DA (/Helv 24 Tf {da})");
    let objects = [
        format!(
            "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] {} /DR << /Font << /Helv 5 0 R >> >> >> >>",
            if inherited { &appearance } else { "" }
        ),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 180] /Resources << >> /Annots [4 0 R] >>"
            .into(),
        format!(
            "<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) /V () /Rect [30 80 230 150] /MK << /BG [1] /BC [0.2] >> /BS << /W 1 /S /S >> {} >>",
            if inherited { "" } else { &appearance }
        ),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in offsets {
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
fn fill_and_flatten_keep_nonstroking_text_color() {
    for fill in ["0.4 g", "1 0 0 rg", "0 1 1 0 k"] {
        for stroke in ["0 G", "0 1 0 RG", "1 0 0 0 K"] {
            for reverse in [false, true] {
                for inherited in [false, true] {
                    let da = if reverse {
                        format!("{stroke} {fill}")
                    } else {
                        format!("{fill} {stroke}")
                    };
                    let (mut shell, fs) = Shell::with_memory_fs();
                    for (path, data) in [(b"/in".as_slice(), input(&da, inherited)), (b"/fields", b"<xfdf><fields><field name=\"field\"><value>WWW TEST</value></field></fields></xfdf>".to_vec())] {
                        run_fuse_future(write_fuse_file(&fs.fuse(), path, &data, &Default::default())).unwrap();
                    }
                    for command in [
                        "pdftk /in fill_form /fields output /filled uncompress",
                        "pdftk /filled output /flat flatten uncompress",
                        "pdftk /in fill_form /fields output /flat flatten uncompress",
                    ] {
                        let result = shell.exec(command).unwrap();
                        assert_eq!(result.exit_code, 0, "{result:?}");
                        let path = if command.ends_with("/filled uncompress") {
                            b"/filled".as_slice()
                        } else {
                            b"/flat".as_slice()
                        };
                        let bytes =
                            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default()))
                                .unwrap();
                        let output = String::from_utf8_lossy(&bytes);
                        assert!(output.contains(&format!("BT {fill} /F1")), "{da}: {output}");
                        if path == b"/filled" {
                            assert!(output.contains("/BC [ 0.2 ]"), "{output}");
                            assert!(
                                output.contains(&format!("/DA (/Helv 24 Tf {da})")),
                                "{output}"
                            );
                        }
                    }
                    let fields = shell.exec("pdftk /filled dump_data_fields_utf8").unwrap();
                    assert!(fields.stdout.contains("FieldValue: WWW TEST"), "{fields:?}");
                }
            }
        }
    }
}
