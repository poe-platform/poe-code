use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(options: [&str; 2], states: [&str; 2], unison: bool) -> Vec<u8> {
    let [first, second] = states;
    let [left, right] = options;
    let flags = 32768 | if unison { 1 << 25 } else { 0 };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R 10 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Resources << >> /Annots [4 0 R 6 0 R 7 0 R] >>".into(),
        "<< /Subtype /Widget /FT /Btn /T (check) /V /Stay /AS /Stay /Rect [10 20 30 40] /AP << /N << /Off 8 0 R /Stay 9 0 R >> >> >>".into(),
        format!("<< /FT /Btn /Ff {flags} /T (radio) /V /{first} /Opt [({left}) ({right})] /Kids [6 0 R 7 0 R] >>"),
        format!("<< /Subtype /Widget /Parent 5 0 R /AS /{first} /Rect [40 20 60 40] /AP << /N << /Off 8 0 R /{first} 9 0 R >> >> >>"),
        format!("<< /Subtype /Widget /Parent 5 0 R /AS /{second} /Rect [70 20 90 40] /AP << /N << /Off 8 0 R /{second} 9 0 R >> >> >>"),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length 23 >>\nstream\n0 1 0 rg 0 0 20 20 re f\nendstream".into(),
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
fn radio_exports_select_widgets_through_fill_and_flatten() {
    for (options, states, value, selected) in [
        (["Red", "Green"], ["0", "1"], "Green", 1),
        (["Green", "Red"], ["chosen#2fA", "other#20B"], "Green", 0),
        (["Red", "Green"], ["false", "0"], "Green", 1),
        (["Green", "Green"], ["first", "second"], "Green", 0),
        (["Red", "Green"], ["Same", "Same"], "Green", 1),
        (["Red", "Green"], ["A", "B"], "B", 1),
        (["Red", "Green"], ["0", "1"], "0", 0),
        (["0", "false"], ["A", "B"], "false", 1),
    ] {
        for unison in [false, true] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let original = input(options, states, unison);
            let data = format!(
                "<xfdf><fields><field name=\"radio\"><value>{value}</value></field></fields></xfdf>"
            );
            for (path, bytes) in [
                (b"/in".as_slice(), original.as_slice()),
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
            for command in [
                "pdftk /in fill_form /fields output /filled uncompress",
                "pdftk /filled output /separate flatten uncompress",
                "pdftk /in fill_form /fields output /together flatten uncompress",
            ] {
                let result = shell.exec(command).unwrap();
                assert_eq!(result.exit_code, 0, "{value}: {command}: {result:?}");
            }
            let filled =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/filled", &Default::default()))
                    .unwrap();
            let text = String::from_utf8_lossy(&filled);
            let state = states[selected];
            assert!(text.contains(&format!("/V /{state}")), "{value}: {text}");
            assert!(text.contains("/V /Stay"), "unrelated field: {text}");
            assert_eq!(
                text.matches(&format!("/AS /{state}")).count(),
                if unison && states[0] == states[1] {
                    3
                } else {
                    2
                },
                "{text}"
            );
            for path in ["filled", "separate", "together"] {
                if path != "filled" {
                    let result = shell
                        .exec(&format!("pdftk /{path} dump_data_fields_utf8"))
                        .unwrap();
                    assert_eq!(
                        result.exit_code, 0,
                        "{value}, {states:?}, {unison}, {path}: {result:?}"
                    );
                    assert!(result.stdout.is_empty(), "{result:?}");
                }
                let result = shell
                    .exec(&format!("pdftoppm -r 72 /{path} /page"))
                    .unwrap();
                assert_eq!(
                    result.exit_code, 0,
                    "{value}, {states:?}, {unison}, {path}: {result:?}"
                );
                let pixels = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page-1.ppm",
                    &Default::default(),
                ))
                .unwrap();
                let pixels = pixels.strip_prefix(b"P6\n100 60\n255\n").unwrap();
                for (i, x) in [50, 80].into_iter().enumerate() {
                    let active = if unison {
                        states[i] == states[selected]
                    } else {
                        i == selected
                    };
                    // Off-outline flattening is a separate contract; only assert the selected paint here.
                    if active {
                        assert_eq!(
                            pixels[(30 * 100 + x) * 3..][..3],
                            [255, 0, 0],
                            "{value}: {path}: widget {i}"
                        );
                    } else {
                        assert_ne!(
                            pixels[(30 * 100 + x) * 3..][..3],
                            [255, 0, 0],
                            "{value}: {path}: widget {i}"
                        );
                    }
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
}
