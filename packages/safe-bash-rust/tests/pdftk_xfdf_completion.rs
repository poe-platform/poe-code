use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn input(answer: &str) -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 6 0 R >> >> >> >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 100] /Resources << >> /Annots [4 0 R 5 0 R] >>".to_owned(),
    ];
    for (i, name) in [answer, "control"].iter().enumerate() {
        objects.push(format!(
            "<< /FT /Tx /T ({name}) /V (OLD) /Type /Annot /Subtype /Widget /P 3 0 R /Rect [10 {} 250 {}] >>",
            10 + i * 40, 40 + i * 40,
        ));
    }
    objects.push(
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_owned(),
    );
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 7\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn incomplete_xfdf_never_publishes_partial_updates() {
    let prefix =
        "<?xml version=\"1.0\"?><xfdf><fields><field name=\"answer\"><value>NEW</value></field>";
    for tail in [
        "<field name=\"control\"><value>CH",
        "",
        "</fields>",
        "</fields></xfdf",
        "<!--unfinished",
        "<?unfinished",
        "<![CDATA[unfinished",
        "</fields></xfdf><!--unfinished",
        "<field name=\"control\"><value><![CDATA[unfinished</value></field></fields></xfdf>",
        "<field name=\"control\"><value><!--unfinished</value></field></fields></xfdf>",
    ] {
        for destination in ["/out", "-"] {
            let fs = MemoryVfs::new();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let input = input("answer");
            let data = format!("{prefix}{tail}").into_bytes();
            for (path, bytes) in [
                (b"/in".as_slice(), input.as_slice()),
                (b"/data", data.as_slice()),
                (b"/out", b"KEEP".as_slice()),
            ] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    path,
                    bytes,
                    &Default::default(),
                ))
                .unwrap();
            }
            shell.exec("mkdir /scratch").unwrap();
            let before = shell.exec("find / -type f").unwrap().stdout;
            let result = shell
                .exec(&format!(
                    "TMPDIR=/scratch pdftk /in fill_form /data output {destination}"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 1, "{tail}: {result:?}");
            assert!(
                result.stderr.contains("Failed to open form data file"),
                "{result:?}"
            );
            assert!(result.stdout.is_empty(), "{result:?}");
            assert!(!result.used_typescript_bridge);
            for (path, bytes) in [
                (b"/in".as_slice(), input.as_slice()),
                (b"/data", data.as_slice()),
                (b"/out", b"KEEP".as_slice()),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    bytes
                );
            }
            assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
        }
    }
}

#[test]
fn complete_xfdf_preserves_values_and_appearances() {
    for (value, expected) in [
        ("NEW</value>", "NEW"),
        ("NEW</field>", "OLD"),
        (
            "FIRST</value></field><field name=\"answer\"><value>SECOND</value>",
            "SECOND",
        ),
        (
            "SECOND</value></field><field name=\"answer\"><value>FIRST</value>",
            "FIRST",
        ),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let input = input("answer");
        let second = if expected != "OLD" {
            "<field name=\"control\"><value>CHANGED</value></field>"
        } else {
            ""
        };
        let data = format!("<?xml version=\"1.0\"?><xfdf><fields><field name=\"answer\"><value>{value}</field>{second}</fields></xfdf>").into_bytes();
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_slice()),
            (b"/data", data.as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell
            .exec("pdftk /in fill_form /data output /out uncompress")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert!(!result.used_typescript_bridge);
        let report = shell.exec("pdftk /out dump_data_fields_utf8").unwrap();
        for value in [expected, if expected != "OLD" { "CHANGED" } else { "OLD" }] {
            assert!(
                report.stdout.contains(&format!("FieldValue: {value}")),
                "{report:?}"
            );
        }
        if expected != "OLD" {
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            let output = String::from_utf8_lossy(&output);
            for value in [expected, "CHANGED"] {
                assert!(output.contains(&format!("({value}) Tj")), "{output}");
            }
        }
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_slice()),
            (b"/data", data.as_slice()),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
    }
}

#[test]
fn complete_nested_xfdf_preserves_unicode_and_entities() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let data = "<xfdf><fields><field name=\"parent\"><field name=\"answer\"><value>café &amp; &#233;</value></field></field><field name=\"control\"><value/></field></fields></xfdf>";
    for (path, bytes) in [
        (b"/in".as_slice(), input("parent.answer")),
        (b"/data", data.as_bytes().to_vec()),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            path,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let result = shell.exec("pdftk /in fill_form /data output /out").unwrap();
    assert_eq!(result.exit_code, 0, "{result:?}");
    assert!(!result.used_typescript_bridge);
    let report = shell.exec("pdftk /out dump_data_fields_utf8").unwrap();
    assert_eq!(report.exit_code, 0, "{report:?}");
    assert!(
        report.stdout.contains("FieldName: parent.answer"),
        "{report:?}"
    );
    assert!(report.stdout.contains("FieldValue: café & é"), "{report:?}");
    assert!(!report.stdout.contains("FieldValue: OLD"), "{report:?}");
}

#[test]
fn xfdf_character_data_preserves_values_and_appearances() {
    for (xml, escaped, expected) in [
        ("<![CDATA[A&B]]>", "A&amp;B", "A&B"),
        (
            "left &amp; <![CDATA[</value></field>&amp;]]> &#233;",
            "left &amp; &lt;/value&gt;&lt;/field&gt;&amp;amp; &#233;",
            "left & </value></field>&amp; é",
        ),
        (
            "<![CDATA[café]]><![CDATA[ & €]]>&#x0152;",
            "café &amp; €&#x0152;",
            "café & €Œ",
        ),
        (
            "A<!-- </value> ignored --><?ignored value?>&amp;<![CDATA[B]]>",
            "A&amp;B",
            "A&B",
        ),
        ("<![CDATA[]]>", "", ""),
    ] {
        let fs = MemoryVfs::new();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let input = input("parent.answer");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &input,
            &Default::default(),
        ))
        .unwrap();
        shell.exec("mkdir /scratch").unwrap();
        let mut outputs = Vec::new();
        for value in [escaped, xml] {
            let data = format!(
                "<?xml version=\"1.0\"?><xfdf><fields><field name=\"parent\"><field name=\"answer\"><value>{value}</value></field></field><field name=\"control\"><value>UNCHANGED</value></field></fields></xfdf>"
            );
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/data",
                data.as_bytes(),
                &Default::default(),
            ))
            .unwrap();
            let result = shell
                .exec("TMPDIR=/scratch pdftk /in fill_form /data output /out uncompress")
                .unwrap();
            assert_eq!(result.exit_code, 0, "{xml}: {result:?}");
            assert!(!result.used_typescript_bridge);
            let report = shell.exec("pdftk /out dump_data_fields_utf8").unwrap();
            assert_eq!(report.exit_code, 0, "{report:?}");
            assert!(
                report.stdout.contains("FieldName: parent.answer"),
                "{report:?}"
            );
            if !expected.is_empty() {
                assert!(
                    report
                        .stdout
                        .lines()
                        .any(|line| line == format!("FieldValue: {expected}")),
                    "{xml}: {report:?}"
                );
            }
            assert!(
                report.stdout.contains("FieldValue: UNCHANGED"),
                "{report:?}"
            );
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            if expected == "A&B" {
                assert!(String::from_utf8_lossy(&output).contains("(A&B) Tj"));
            }
            outputs.push(output);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
                data.as_bytes()
            );
            assert_eq!(shell.exec("find /scratch -type f").unwrap().stdout, "");
        }
        assert_eq!(
            outputs[0], outputs[1],
            "{xml}: equivalent character data must produce identical PDFs"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            input
        );
    }
}

#[test]
fn xfdf_cdata_resource_failures_preserve_files_and_allow_retry() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let input = input("answer");
    let data = b"<?xml version=\"1.0\"?><xfdf><fields><field name=\"answer\"><value><![CDATA[A&B]]></value></field></fields></xfdf>";
    shell.exec("mkdir /scratch").unwrap();
    for limits in [
        ShellLimits {
            max_input_bytes: data.len() - 1,
            ..Default::default()
        },
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 1,
            ..Default::default()
        },
    ] {
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_slice()),
            (b"/data", data.as_slice()),
            (b"/out", b"KEEP".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let before = shell.exec("find / -type f").unwrap().stdout;
        shell.set_limits(limits);
        let result = shell.exec("TMPDIR=/scratch pdftk /in fill_form /data output /out");
        assert!(
            !matches!(result, Ok(ref result) if result.exit_code == 0),
            "{result:?}"
        );
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_slice()),
            (b"/data", data.as_slice()),
            (b"/out", b"KEEP".as_slice()),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
        shell.set_limits(Default::default());
        assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
        let retry = shell
            .exec("TMPDIR=/scratch pdftk /in fill_form /data output /out")
            .unwrap();
        assert_eq!(retry.exit_code, 0, "{retry:?}");
        assert!(!retry.used_typescript_bridge);
        assert_eq!(shell.exec("find /scratch -type f").unwrap().stdout, "");
    }
}

#[test]
fn xfdf_attribute_whitespace_preserves_values_and_appearances() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let input = input("answer");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &input,
        &Default::default(),
    ))
    .unwrap();
    shell.exec("mkdir /scratch").unwrap();
    let mut baseline = None;
    for field in [
        "field name=\"answer\"",
        "field name = \"answer\"",
        "field\nname=\"answer\"",
        "field\tname\t=\t'answer'",
        "field\r\nname\r\n=\r\n\"answer\"",
        "field surname=\"wrong\" name = \"answer\"",
        "field note=\"name='wrong'\" name = 'ans&#119;er'",
        "field note='name=\"wrong\" > still quoted'\tname = \"answer\"",
        "field name = \"answer\" other=\"ignored\"",
    ] {
        let data = format!("<xfdf><fields><{field}><value\t>NEW</value></field></fields></xfdf>");
        for (path, bytes) in [
            (b"/data".as_slice(), data.as_bytes()),
            (b"/out", b"KEEP".as_slice()),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let result = shell
            .exec("TMPDIR=/scratch pdftk /in fill_form /data output /out uncompress")
            .unwrap();
        assert_eq!(result.exit_code, 0, "{field}: {result:?}");
        assert!(!result.used_typescript_bridge);
        let report = shell.exec("pdftk /out dump_data_fields_utf8").unwrap();
        assert_eq!(report.exit_code, 0, "{report:?}");
        assert_eq!(
            report.stdout.matches("FieldValue: NEW").count(),
            1,
            "{field}: {report:?}"
        );
        assert_eq!(
            report.stdout.matches("FieldValue: OLD").count(),
            1,
            "{field}: {report:?}"
        );
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
        assert!(String::from_utf8_lossy(&output).contains("(NEW) Tj"));
        if let Some(baseline) = &baseline {
            assert_eq!(&output, baseline, "{field}");
        } else {
            baseline = Some(output);
        }
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_slice()),
            (b"/data", data.as_bytes()),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
        assert_eq!(shell.exec("find /scratch -type f").unwrap().stdout, "");
    }
}
