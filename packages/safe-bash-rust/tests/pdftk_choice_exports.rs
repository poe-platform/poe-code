use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, Shell, ShellLimits, commands::archive::try_run_archive_command,
};
use std::fmt::Write;

fn input(options: &str, flags: u32) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 250 150] /Resources << >> /Annots [4 0 R] >>"
            .into(),
        format!(
            "<< /Subtype /Widget /FT /Ch /T (field) /Ff {flags} /V (C) /I [2] /DA (/Helvetica 12 Tf) /Rect [10 10 240 140] /Opt [{options}] >>"
        ),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 5\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn choice_exports_take_precedence_over_labels() {
    for (options, index) in [
        ("[(A)(B)] [(B)(Bee)] [(C)(See)] [(A,B)(Comma)]", 1),
        ("[(B)(Bee)] [(A)(B)] [(C)(See)] [(A,B)(Comma)]", 0),
        ("[(A)(Alpha)] [(B)(Bee)] [(C)(See)] [(A,B)(Comma)]", 1),
    ] {
        for flags in [0, 1 << 17, (1 << 17) | (1 << 18), 1 << 21] {
            let multi = flags == 1 << 21;
            for values in [
                vec!["B"],
                vec!["C"],
                vec!["Bee"],
                vec!["A,B"],
                vec!["B", "C"],
                vec![],
            ] {
                if !multi && values.len() != 1 {
                    continue;
                }
                for xfdf in [false, true] {
                    let (mut shell, fs) = Shell::with_memory_fs();
                    let original = input(options, flags);
                    let encoded = values
                        .iter()
                        .map(|v| format!("({v})"))
                        .collect::<Vec<_>>()
                        .join(" ");
                    let data = if xfdf {
                        format!(
                            "<xfdf><fields><field name=\"field\">{}</field></fields></xfdf>",
                            if values.is_empty() {
                                "<value/>".into()
                            } else {
                                values
                                    .iter()
                                    .map(|v| format!("<value>{v}</value>"))
                                    .collect::<String>()
                            }
                        )
                    } else {
                        format!(
                            "%FDF-1.2\n<< /Fields [<< /T (field) /V {} >>] >>",
                            if values.len() == 1 {
                                encoded
                            } else {
                                format!("[{encoded}]")
                            }
                        )
                    };
                    for (path, bytes) in [
                        (b"/in".as_slice(), original.as_slice()),
                        (b"/data", data.as_bytes()),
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
                    let output =
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                            .unwrap();
                    let output = String::from_utf8_lossy(&output);
                    let compact = output.split_whitespace().collect::<String>();
                    let exports = values
                        .iter()
                        .map(|v| if *v == "Bee" { "B" } else { *v })
                        .collect::<Vec<_>>();
                    let expected = if multi {
                        format!(
                            "[{}]",
                            exports
                                .iter()
                                .map(|v| format!("({v})"))
                                .collect::<Vec<_>>()
                                .join(" ")
                        )
                    } else {
                        format!("({})", values[0])
                    };
                    assert!(
                        compact.contains(&format!("/V{expected}").replace(' ', "")),
                        "{options}/{flags}/{values:?}/{xfdf}: {output}"
                    );
                    let mut indices = exports
                        .iter()
                        .map(|v| match *v {
                            "B" => index,
                            "C" => 2,
                            "A,B" => 3,
                            _ => unreachable!(),
                        })
                        .collect::<Vec<_>>();
                    indices.sort_unstable();
                    let indices = indices
                        .iter()
                        .map(usize::to_string)
                        .collect::<Vec<_>>()
                        .join(" ");
                    assert!(
                        compact.contains(&format!("/I[{indices}]").replace(' ', "")),
                        "{options}/{flags}/{values:?}/{xfdf}: {output}"
                    );
                    if flags & (1 << 17) != 0 {
                        let label = match exports[0] {
                            "B" => "Bee",
                            "C" => "See",
                            "A,B" => "Comma",
                            _ => unreachable!(),
                        };
                        assert!(output.contains(&format!("({label}) Tj")), "{output}");
                    } else {
                        assert_eq!(output.matches(" re f").count(), values.len(), "{output}");
                    }
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default()))
                            .unwrap(),
                        original
                    );
                }
            }
        }
    }
}

#[test]
fn choice_fill_limits_and_cancellation_preserve_files_and_release_memory() {
    let fs = MemoryVfs::new();
    let original = input("[(A)(B)] [(B)(Bee)] [(C)(See)]", 1 << 21);
    let data = b"%FDF-1.2\n<< /Fields [<< /T (field) /V [(B)(C)] >>] >>";
    for (path, bytes) in [
        (b"/in".as_slice(), original.as_slice()),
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
    for mode in ["success", "memory", "input", "output", "cancel"] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/out",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let budget = ExecutionBudget::new(
            ShellLimits {
                max_memory_bytes: if mode == "memory" {
                    0
                } else {
                    64 * 1024 * 1024
                },
                max_input_bytes: if mode == "input" { 8 } else { usize::MAX },
                max_output_bytes: if mode == "output" { 8 } else { usize::MAX },
                ..Default::default()
            },
            None,
        );
        if mode == "cancel" {
            budget.cancel_token.cancel();
        }
        let result = try_run_archive_command(
            "pdftk",
            &[
                "/in".into(),
                "fill_form".into(),
                "/data".into(),
                "output".into(),
                "/out".into(),
            ],
            "",
            "/",
            &Default::default(),
            &fs.fuse(),
            &budget,
        )
        .unwrap();
        assert_eq!(
            result.exit_code == 0,
            mode == "success",
            "{mode}: {result:?}"
        );
        if mode != "success" {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
                b"KEEP"
            );
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
            original
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
            data
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
