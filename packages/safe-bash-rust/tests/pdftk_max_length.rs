use mcp_protocol_rust::json::{self, Value};
use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{Shell, ShellLimits};
use std::fmt::Write;

const NAMES: [&str; 5] = [
    "direct",
    "group.inherited",
    "group.override",
    "comb",
    "unlimited",
];

fn input() -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R 8 0 R 9 0 R 10 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 11 0 R >> >> >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 300] /Resources << >> /Annots [4 0 R 6 0 R 7 0 R 8 0 R 9 0 R 10 0 R] >>",
        "<< /FT /Tx /T (direct) /MaxLen 5 /V (OLD) /DV (DEFAULT) /Subtype /Widget /P 3 0 R /Rect [10 10 250 40] >>",
        "<< /FT /Tx /T (group) /MaxLen 5 /Kids [6 0 R 7 0 R] >>",
        "<< /T (inherited) /Parent 5 0 R /V (OLD) /DV (DEFAULT) /Subtype /Widget /P 3 0 R /Rect [10 55 250 85] >>",
        "<< /T (override) /Parent 5 0 R /MaxLen 8 /V (OLD) /DV (DEFAULT) /Subtype /Widget /P 3 0 R /Rect [10 100 250 130] >>",
        "<< /FT /Tx /T (comb) /MaxLen 5 /Ff 16777216 /V (OLD) /DV (DEFAULT) /Subtype /Widget /P 3 0 R /Rect [10 145 250 175] >>",
        "<< /FT /Tx /T (unlimited) /V (OLD) /DV (DEFAULT) /Subtype /Widget /P 3 0 R /Rect [10 190 250 220] >>",
        "<< /FT /Tx /T (untouched) /MaxLen 5 /V (OLD) /DV (DEFAULT) /Subtype /Widget /P 3 0 R /Rect [10 235 250 265] >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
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

fn text(value: &Value) -> String {
    let Value::String(value) = value else {
        panic!("expected string: {value:?}")
    };
    String::from_utf16(value).unwrap()
}

fn array(value: &Value) -> &[Value] {
    let Value::Array(value) = value else {
        panic!("expected array: {value:?}")
    };
    value
}

fn resolve<'a>(objects: &'a Value, value: &'a Value) -> &'a Value {
    if matches!(value, Value::String(_))
        && let Some(object) = objects.get(&format!("obj:{}", text(value)))
    {
        return object.get("value").unwrap();
    }
    value
}

fn fields(shell: &mut Shell, path: &str) -> Vec<Value> {
    let result = shell
        .exec(&format!(
            "qpdf {path} --json --json-key=pages --json-key=qpdf"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    let report = json::parse(result.stdout.as_bytes(), Default::default()).unwrap();
    let objects = &array(report.get("qpdf").unwrap())[1];
    array(report.get("pages").unwrap())
        .iter()
        .flat_map(|page| {
            let page = resolve(objects, page.get("object").unwrap());
            array(resolve(objects, page.get("/Annots").unwrap()))
                .iter()
                .map(|field| resolve(objects, field).clone())
                .collect::<Vec<_>>()
        })
        .collect()
}

fn appearance(shell: &mut Shell, path: &str, field: &Value) -> String {
    let reference = text(field.get("/AP").unwrap().get("/N").unwrap());
    let object = reference.split_whitespace().next().unwrap();
    let result = shell
        .exec(&format!(
            "qpdf {path} --show-object={object} --filtered-stream-data"
        ))
        .unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    result.stdout
}

#[test]
fn text_max_length_limits_stored_values_and_appearances() {
    for format in ["fdf", "xfdf"] {
        for (value, limited) in [
            ("ABCDEF", "ABCDE"),
            ("ABCDEFGH", "ABCDE"),
            ("cafééé", "caféé"),
            ("ABC", "ABC"),
            ("ABCDE", "ABCDE"),
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let data = if format == "xfdf" {
                format!(
                    "<xfdf><fields>{}</fields></xfdf>",
                    NAMES
                        .iter()
                        .map(|name| format!(
                            "<field name=\"{name}\"><value>{value}</value></field>"
                        ))
                        .collect::<String>()
                )
            } else {
                let hex: String = value.encode_utf16().map(|c| format!("{c:04x}")).collect();
                format!(
                    "%FDF-1.2\n<< /Fields [{}] >>",
                    NAMES
                        .iter()
                        .map(|name| format!("<< /T ({name}) /V <feff{hex}> >>"))
                        .collect::<Vec<_>>()
                        .join(" ")
                )
            };
            let bytes = input();
            for (path, data) in [
                (b"/in".as_slice(), bytes.as_slice()),
                (b"/data", data.as_bytes()),
            ] {
                run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default()))
                    .unwrap();
            }
            let before = fields(&mut shell, "/in");
            let result = shell.exec("pdftk /in fill_form /data output /out").unwrap();
            assert_eq!(result.exit_code, 0, "{format} {value}: {result:?}");
            assert!(!result.used_typescript_bridge);
            let after = fields(&mut shell, "/out");
            assert_eq!(after.len(), 6);
            for (i, field) in after.iter().enumerate() {
                let expected = match i {
                    5 => "OLD",
                    2 | 4 => value,
                    _ => limited,
                };
                // qpdf JSON reports non-ASCII PDFDocEncoding strings as raw bytes.
                let stored = if expected.is_ascii() {
                    format!("u:{expected}")
                } else {
                    format!(
                        "b:{}",
                        expected
                            .chars()
                            .map(|c| format!("{:02x}", u32::from(c)))
                            .collect::<String>()
                    )
                };
                assert_eq!(
                    text(field.get("/V").unwrap()),
                    stored,
                    "{format} {value}: field {i}"
                );
                for key in ["/MaxLen", "/DV", "/Ff", "/Subtype", "/Rect"] {
                    assert_eq!(field.get(key), before[i].get(key), "{key}: field {i}");
                }
                if i == 5 {
                    assert!(field.get("/AP").is_none());
                    continue;
                }
                let ap = appearance(&mut shell, "/out", field);
                if i == 3 {
                    assert_eq!(ap.matches(" Tj").count(), expected.chars().count(), "{ap}");
                    for c in expected.chars() {
                        assert!(
                            ap.contains(&format!("({}) Tj", c.to_string().replace('é', "\\351"))),
                            "{ap}"
                        );
                    }
                } else {
                    assert!(
                        ap.contains(&format!("({}) Tj", expected.replace('é', "\\351"))),
                        "{ap}"
                    );
                }
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                bytes
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
                data.as_bytes()
            );
        }
    }
}

#[test]
fn failed_limited_fill_preserves_destination_and_allows_retry() {
    let (mut shell, fs) = Shell::with_memory_fs();
    let bytes = input();
    for (path, data) in [
        (b"/in".as_slice(), bytes.as_slice()),
        (b"/data", b"direct=ABCDEFGH"),
    ] {
        run_fuse_future(write_fuse_file(&fs.fuse(), path, data, &Default::default())).unwrap();
    }
    for limits in [
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        },
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        shell.set_limits(limits);
        let result = shell.exec("pdftk /in fill_form /data output /out");
        assert!(
            !matches!(result, Ok(ref result) if result.exit_code == 0),
            "{result:?}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            bytes
        );
        shell.set_limits(Default::default());
        let result = shell.exec("pdftk /in fill_form /data output /out").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(
            text(fields(&mut shell, "/out")[0].get("/V").unwrap()),
            "u:ABCDE"
        );
    }
}
