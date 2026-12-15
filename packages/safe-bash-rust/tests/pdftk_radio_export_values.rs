use safe_bash_rust::Shell;
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use std::fmt::Write;

fn input(options: Option<[&str; 2]>, states: [&str; 2], selected: usize, flags: u32) -> Vec<u8> {
    let [first, second] = states;
    let options = options
        .map(|[left, right]| format!("/Opt [({left}) ({right})]"))
        .unwrap_or_default();
    let value = states.get(selected).copied().unwrap_or("Off");
    let first_as = if selected == 0 { first } else { "Off" };
    let second_as = if selected == 1 { second } else { "Off" };
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R 10 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 60] /Resources << >> /Annots [4 0 R 6 0 R 7 0 R] >>".into(),
        "<< /Subtype /Widget /FT /Btn /T (check) /V /Stay /AS /Stay /Rect [10 20 30 40] /AP << /N << /Off 8 0 R /Stay 9 0 R >> >> >>".into(),
        format!("<< /FT /Btn /Ff {flags} /T (radio) /V /{value} {options} /Kids [6 0 R 7 0 R] >>"),
        format!("<< /Subtype /Widget /Parent 5 0 R /AS /{first_as} /Rect [40 20 60 40] /AP << /N << /Off 8 0 R /{first} 9 0 R >> >> >>"),
        format!("<< /Subtype /Widget /Parent 5 0 R /AS /{second_as} /Rect [70 20 90 40] /AP << /N << /Off 8 0 R /{second} 9 0 R >> >> >>"),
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

// Expected semantic values and FDF string/name types follow PDFtk Java 3.3.3.
#[test]
fn reports_and_exports_logical_radio_choices() {
    for (options, states, selected, flags, value, token, choices) in [
        (
            Some(["Red", "Green"]),
            ["0", "1"],
            1,
            32768,
            "Green",
            "(Green)",
            vec!["Off", "Red", "Green"],
        ),
        (
            Some(["Red", "Green"]),
            ["A", "B"],
            1,
            32768,
            "Green",
            "(Green)",
            vec!["Off", "Red", "Green"],
        ),
        (
            Some(["Red", "Green"]),
            ["Same", "Same"],
            1,
            32768,
            "Green",
            "(Green)",
            vec!["Off", "Red", "Green"],
        ),
        (
            Some(["Red", "Green"]),
            ["false", "0"],
            1,
            32768,
            "Green",
            "(Green)",
            vec!["Off", "Red", "Green"],
        ),
        (
            Some(["0", "1"]),
            ["0", "1"],
            1,
            32768,
            "1",
            "(1)",
            vec!["Off", "0", "1"],
        ),
        (
            Some(["Red", "Green"]),
            ["0", "1"],
            2,
            32768,
            "Off",
            "/Off",
            vec!["Off", "Red", "Green"],
        ),
        (None, ["0", "1"], 1, 32768, "1", "/1", vec!["Off", "0", "1"]),
        (
            None,
            ["false", "true"],
            1,
            0,
            "true",
            "/true",
            vec!["Off", "false", "true"],
        ),
        (
            Some(["Red", "Green"]),
            ["0", "1"],
            1,
            0,
            "1",
            "/1",
            vec!["Off", "0", "1", "Red", "Green"],
        ),
    ] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let source = input(options, states, selected, flags);
        let target = input(Some(["Green", "Red"]), ["0", "1"], 2, 32768);
        for (path, bytes) in [
            (b"/source".as_slice(), source.as_slice()),
            (b"/target", target.as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        for operation in ["dump_data_fields", "dump_data_fields_utf8"] {
            let report = shell.exec(&format!("pdftk /source {operation}")).unwrap();
            assert_eq!(report.exit_code, 0, "{report:?}");
            let radio = report.stdout.split("FieldName: radio\n").nth(1).unwrap();
            assert!(
                radio.contains(&format!("FieldValue: {value}\n")),
                "{states:?}: {radio}"
            );
            let mut actual = radio
                .lines()
                .filter_map(|line| line.strip_prefix("FieldStateOption: "))
                .collect::<Vec<_>>();
            actual.sort();
            let mut expected = choices.clone();
            expected.sort();
            assert_eq!(actual, expected);
        }
        let exported = shell
            .exec("pdftk /source generate_fdf output /data")
            .unwrap();
        assert_eq!(exported.exit_code, 0, "{exported:?}");
        let data =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap();
        assert!(
            String::from_utf8_lossy(&data).contains(&format!("/T (radio) /V {token}")),
            "{}",
            String::from_utf8_lossy(&data)
        );
        if value == "Green" {
            let filled = shell
                .exec("pdftk /target fill_form /data output /filled uncompress")
                .unwrap();
            assert_eq!(filled.exit_code, 0, "{filled:?}");
            let bytes =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/filled", &Default::default()))
                    .unwrap();
            let text = String::from_utf8_lossy(&bytes);
            assert!(text.contains("/V /0"), "{text}");
            assert!(
                text.contains("/Subtype /Widget\n/Parent 5 0 R\n/AS /0\n"),
                "{text}"
            );
            assert_eq!(text.matches("/AS /Off").count(), 1, "{text}");
            let rendered = shell.exec("pdftoppm -r 72 /filled /page").unwrap();
            assert_eq!(rendered.exit_code, 0, "{rendered:?}");
            let page = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page-1.ppm",
                &Default::default(),
            ))
            .unwrap();
            let pixels = page.strip_prefix(b"P6\n100 60\n255\n").unwrap();
            assert_eq!(pixels[(30 * 100 + 50) * 3..][..3], [255, 0, 0]);
            assert_ne!(pixels[(30 * 100 + 80) * 3..][..3], [255, 0, 0]);
            let control = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page-2.ppm",
                &Default::default(),
            ))
            .unwrap();
            assert!(
                control
                    .strip_prefix(b"P6\n100 60\n255\n")
                    .unwrap()
                    .as_chunks::<3>()
                    .0
                    .iter()
                    .all(|pixel| *pixel == [0, 0, 255])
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
