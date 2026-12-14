use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(font: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Selected 16 Tf) /DR << /Font << /Selected 5 0 R >> >> >> >>",
        "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 180] /Resources << >> /Annots [4 0 R] >>",
        "<< /Type /Annot /Subtype /Widget /FT /Tx /T (field) /Rect [30 80 230 150] >>",
        font,
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 180] /Resources << >> /Contents 7 0 R >>",
        "<< /Length 24 >>\nstream\n0 0 1 rg 0 0 260 180 re f\nendstream",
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
fn selected_font_encoding_survives_fill_and_separate_flatten() {
    for (font, value, encoded) in [
        (
            "<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>",
            "ΑΒΓ",
            "ABG",
        ),
        (
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [40 /edieresis /Euro 128 /.notdef 235 /.notdef] >> >>",
            "Zoë €",
            "Zo\\( \\)",
        ),
        (
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /MacRomanEncoding >>",
            "Zoë",
            "Zo\\221",
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let original = input(font);
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &original,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/fields",
            format!("field={value}").as_bytes(),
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
            assert!(
                output.contains(&format!("({encoded}) Tj")),
                "{command}: {output}"
            );
            assert!(
                output.contains("/F1 5 0 R"),
                "selected font resource must be retained: {output}"
            );
            assert!(output.contains("0 0 1 rg 0 0 260 180 re f"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            original
        );
    }
}

#[test]
fn unsupported_form_characters_fail_without_replacing_output() {
    for value in ["ΑΒΓ", "漢"] {
        for flatten in ["", "flatten"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let original = input(
                "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/in",
                &original,
                &Default::default(),
            ))
            .unwrap();
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/fields",
                format!("field={value}").as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            shell.exec("mkdir /scratch; printf keep > /out").unwrap();
            let before = shell.exec("find / -type f").unwrap().stdout;
            let result = shell
                .exec(&format!(
                    "TMPDIR=/scratch pdftk /in fill_form /fields output /out {flatten}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{value}: {result:?}");
            assert!(result.stderr.contains("cannot encode"), "{result:?}");
            assert!(result.stdout.is_empty());
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                b"keep"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                original
            );
            assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
        }
    }
}
