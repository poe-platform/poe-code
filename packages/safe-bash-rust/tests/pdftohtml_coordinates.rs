use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, ShellLimits, commands::archive::try_run_archive_command,
};

fn pdf(x: &str, y: &str) -> Vec<u8> {
    let content = format!("BT /F1 12 Tf 1 0 0 1 {x} {y} Tm (Coordinates) Tj ET");
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>".to_owned(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned(),
        format!("<< /Length {} >>\nstream\n{content}\nendstream", content.len()),
    ];
    let mut data = String::from("%PDF-1.4\n");
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(data.len());
        data.push_str(&format!("{} 0 obj\n{object}\nendobj\n", index + 1));
    }
    let xref = data.len();
    data.push_str("xref\n0 6\n0000000000 65535 f \n");
    for offset in offsets {
        data.push_str(&format!("{offset:010} 00000 n \n"));
    }
    data.push_str(&format!(
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    ));
    data.into_bytes()
}

#[test]
fn xml_coordinates_preserve_precision_only_when_requested() {
    // Poppler 24.02.0: the fractional source and a neighboring integer-position control.
    for (x, y, rounded_top, top, left) in [
        ("24.25", "76.75", "35", "34.634000", "24.250000"),
        ("24", "77", "34", "34.384000", "24.000000"),
    ] {
        let input = pdf(x, y);
        for unrounded in [false, true] {
            let fs = MemoryVfs::new();
            let fuse = fs.fuse();
            for (path, bytes) in [
                (b"/input.pdf".as_slice(), input.as_slice()),
                (b"/out.xml", b"KEEP"),
                (b"/keep", b"KEEP"),
            ] {
                run_fuse_future(write_fuse_file(&fuse, path, bytes, &Default::default())).unwrap();
            }
            let mut args = vec!["-xml", "-zoom", "1"];
            if unrounded {
                args.push("-noroundcoord");
            }
            args.extend(["/input.pdf", "/out.xml"]);
            let args = args.into_iter().map(str::to_owned).collect::<Vec<_>>();
            let limits = ShellLimits {
                max_memory_bytes: 512 * 1024 * 1024,
                max_input_bytes: 16 * 1024 * 1024,
                max_output_bytes: 4 * 1024 * 1024,
                ..Default::default()
            };
            let budget = ExecutionBudget::new(limits.clone(), None);
            let result = try_run_archive_command(
                "pdftohtml",
                &args,
                "",
                "/",
                &Default::default(),
                &fuse,
                &budget,
            )
            .unwrap();
            assert_eq!(result.exit_code, 0, "{args:?}: {result:?}");
            assert_eq!(result.stderr, "");
            assert_eq!(result.stdout, "");
            assert_eq!(budget.alloc_guard.current_bytes(), 0);
            let output =
                run_fuse_future(read_fuse_file(&fuse, b"/out.xml", &Default::default())).unwrap();
            let xml = std::str::from_utf8(&output).unwrap();
            assert!(xml.contains(r#"<page number="1" position="absolute" top="0" left="0" height="120" width="200">"#), "{xml}");
            assert!(
                xml.contains(
                    r##"<fontspec id="0" size="12" family="Helvetica" color="#000000"/>"##
                ),
                "{xml}"
            );
            let geometry = if unrounded {
                format!(r#"top="{top}" left="{left}" width="64.692000" height="11.100000""#)
            } else {
                format!(r#"top="{rounded_top}" left="24" width="65" height="11""#)
            };
            assert!(
                xml.contains(&format!(r#"<text {geometry} font="0">Coordinates</text>"#)),
                "{xml}"
            );
            assert_eq!(xml.matches("<text ").count(), 1);
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/input.pdf", &Default::default())).unwrap(),
                input
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fuse, b"/keep", &Default::default())).unwrap(),
                b"KEEP"
            );

            // Exact output limits succeed; one byte less leaves all files untouched.
            for route in ["named", "-stdout", "-"] {
                let mut args = args.clone();
                if route == "-stdout" {
                    args.push(route.into());
                } else if route == "-" {
                    *args.last_mut().unwrap() = route.into();
                }
                for limit in [output.len()]
                    .into_iter()
                    .chain((route == "named").then_some(output.len() - 1))
                {
                    run_fuse_future(write_fuse_file(
                        &fuse,
                        b"/out.xml",
                        b"KEEP",
                        &Default::default(),
                    ))
                    .unwrap();
                    let before = fs.export_entries().unwrap();
                    let budget = ExecutionBudget::new(
                        ShellLimits {
                            max_output_bytes: limit,
                            ..limits.clone()
                        },
                        None,
                    );
                    let result = try_run_archive_command(
                        "pdftohtml",
                        &args,
                        "",
                        "/",
                        &Default::default(),
                        &fuse,
                        &budget,
                    )
                    .unwrap();
                    assert_eq!(budget.alloc_guard.current_bytes(), 0);
                    if limit < output.len() {
                        assert!(budget.check_exceeded().is_err(), "{route}: {result:?}");
                        assert!(!result.stderr.is_empty());
                        assert_eq!(result.stdout, "");
                        assert_eq!(fs.export_entries().unwrap(), before);
                    } else {
                        assert_eq!(result.exit_code, 0, "{route}: {result:?}");
                        assert_eq!(result.stderr, "");
                        if route == "named" {
                            assert_eq!(result.stdout, "");
                            assert_eq!(
                                run_fuse_future(read_fuse_file(
                                    &fuse,
                                    b"/out.xml",
                                    &Default::default()
                                ))
                                .unwrap(),
                                output
                            );
                        } else {
                            assert_eq!(result.stdout.as_bytes(), output);
                            assert_eq!(fs.export_entries().unwrap(), before);
                        }
                    }
                }
            }
        }
    }
}
