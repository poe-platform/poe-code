use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn form(state: &str, selected: bool) -> Vec<u8> {
    let value = if selected { state } else { "Off" };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Resources << >> /Annots [4 0 R] >>".into(),
        format!("<< /Type /Annot /Subtype /Widget /FT /Btn /T (check) /V /{value} /AS /{value} /Rect [10 20 30 40] /AP << /N << /Off 5 0 R /{state} 6 0 R >> >> >>"),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 23 >>\nstream\n0 1 0 rg 0 0 20 20 re f\nendstream".into(),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 23 >>\nstream\n1 0 0 rg 0 0 20 20 re f\nendstream".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 7\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn checkbox_names_roundtrip_without_changing_selected_appearances() {
    // Literal tokens are independent of the production name encoder.
    for (decoded, token) in [
        ("A#42", "A#2342"),
        ("Go Ahead", "Go#20Ahead"),
        ("A/B", "A#2FB"),
        ("()<>[]{}/%#", "#28#29#3C#3E#5B#5D#7B#7D#2F#25#23"),
        ("A\t\n\r\u{c} B", "A#09#0A#0D#0C#20B"),
        ("Plain", "Plain"),
        ("0", "0"),
        ("false", "false"),
        ("Off", "Off"),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let selected = decoded != "Off";
        let on = if selected { token } else { "Plain" };
        let source = form(on, selected);
        let target = form(on, !selected);
        let reference = format!(
            "%FDF-1.2\n1 0 obj\n<< /FDF << /Fields [<< /T (check) /V /{token} >>] >> >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n"
        );
        for (path, bytes) in [
            (b"/source".as_slice(), source.as_slice()),
            (b"/target", target.as_slice()),
            (b"/reference", reference.as_bytes()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let exported = shell
            .exec("pdftk /source generate_fdf output /data")
            .unwrap();
        assert_eq!(exported.exit_code, 0, "{exported:?}");
        let data =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap();
        let text = String::from_utf8(data).unwrap();
        assert!(
            text.contains(&format!("/V /{token} ")),
            "{decoded:?}: {text}"
        );
        for input in ["data", "reference"] {
            let filled = shell
                .exec(&format!(
                    "pdftk /target fill_form /{input} output /filled uncompress"
                ))
                .unwrap();
            assert_eq!(filled.exit_code, 0, "{filled:?}");
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/filled", &Default::default()))
                    .unwrap();
            let text = String::from_utf8_lossy(&output);
            assert!(text.contains(&format!("/V /{token}\n")), "{text}");
            assert!(text.contains(&format!("/AS /{token}\n")), "{text}");
            assert!(text.contains(&format!("/{on} 6 0 R")), "{text}");
            let rendered = shell.exec("pdftoppm -r 72 /filled /page").unwrap();
            assert_eq!(rendered.exit_code, 0, "{rendered:?}");
            let page = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page-1.ppm",
                &Default::default(),
            ))
            .unwrap();
            let pixels = page.strip_prefix(b"P6\n100 60\n255\n").unwrap();
            assert_eq!(
                pixels[(30 * 100 + 20) * 3..][..3],
                if selected { [255, 0, 0] } else { [0, 255, 0] }
            );
        }
        for (path, bytes) in [(b"/source".as_slice(), source), (b"/target", target)] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
    }
}
