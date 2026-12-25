use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, MemoryVfs, Shell, ShellLimits, commands::archive::try_run_archive_command,
};
use std::fmt::Write;

fn form(kind: &str) -> Vec<u8> {
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 7 0 R 8 0 R] /DA (/Helv 12 Tf) /DR << /Font << /Helv 11 0 R >> >> >> >>".into(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Annots [5 0 R 6 0 R 7 0 R 8 0 R] >>".into(),
        format!("<< /FT /{kind} /T (Audit) /V (OLD) /Kids [5 0 R 6 0 R] /AP 9 0 R /AS /Old >>"),
        "<< /Subtype /Widget /Parent 4 0 R /Rect [10 10 140 40] /AP 9 0 R /AS /Old >>".into(),
        "<< /Subtype /Widget /Parent 4 0 R /Rect [150 10 280 40] /AP << /N 10 0 R /R 10 0 R /D 10 0 R >> /AS /Old >>".into(),
        "<< /Subtype /Widget /FT /Tx /T (Untouched) /V (OLD) /Rect [10 50 140 80] /AP 9 0 R >>".into(),
        "<< /Subtype /Widget /FT /Btn /T (Check) /V /Off /AS /Off /Rect [150 50 180 80] /AP << /N << /Off 10 0 R /Yes 10 0 R >> >> >>".into(),
        "<< /N 10 0 R /R 10 0 R /D 10 0 R >>".into(),
        "<< /Type /XObject /Subtype /Form /BBox [0 0 130 30] /Resources << /Font << /Helv 11 0 R >> >> /Length 27 >>\nstream\nBT /Helv 12 Tf (OLD) Tj ET\nendstream".into(),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".into(),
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
fn deferred_fill_keeps_unicode_and_detaches_only_updated_text_appearances() {
    // Recorded PDFtk-java 3.3.3 data/flag results: Unicode succeeds with
    // need_appearances; ASCII succeeds with and without it. No reference process.
    for (value, token, defer) in [
        ("東京 😀", "<FEFF67714EAC0020D83DDE00>", true),
        ("NEW", "(NEW)", true),
        ("NEW", "(NEW)", false),
    ] {
        for kind in ["Tx", "Ch"] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let input = form(kind);
            let data = format!(
                "%FDF-1.2\n<< /Fields [<< /T (Audit) /V {token} >> << /T (Check) /V /Yes >>] >>"
            );
            for (path, bytes) in [
                (b"/in".as_slice(), input.as_slice()),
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
            let flag = if defer { "need_appearances" } else { "" };
            let result = shell
                .exec(&format!(
                    "pdftk /in fill_form /data output /out uncompress {flag}"
                ))
                .unwrap();
            assert_eq!(
                (result.exit_code, result.stderr.as_str()),
                (0, ""),
                "{value}/{kind}: {result:?}"
            );
            let report = shell.exec("pdftk /out dump_data_fields_utf8").unwrap();
            assert_eq!(report.exit_code, 0, "{report:?}");
            assert!(
                report.stdout.contains(&format!("FieldValue: {value}\n")),
                "{report:?}"
            );
            let catalog = shell.exec("qpdf /out --show-object=1").unwrap();
            assert!(
                catalog
                    .stdout
                    .contains(&format!("/NeedAppearances {defer}")),
                "{catalog:?}"
            );
            for id in [4, 5, 6] {
                let field = shell
                    .exec(&format!("qpdf /out --show-object={id}"))
                    .unwrap();
                assert_eq!(field.exit_code, 0, "{field:?}");
                assert_eq!(field.stdout.contains("/AP"), !defer, "{field:?}");
                if defer {
                    assert!(!field.stdout.contains("/AS"), "{field:?}");
                }
            }
            // Shared appearance dictionaries/streams still belong to untouched fields.
            for id in [7, 9, 10] {
                let before = shell.exec(&format!("qpdf /in --show-object={id}")).unwrap();
                let after = shell
                    .exec(&format!("qpdf /out --show-object={id}"))
                    .unwrap();
                assert_eq!(after.exit_code, 0, "{after:?}");
                assert_eq!(after.stdout, before.stdout);
            }
            let check = shell.exec("qpdf /out --show-object=8").unwrap();
            for expected in ["/AS /Yes", "/V /Yes", "/AP", "/Off 10 0 R", "/Yes 10 0 R"] {
                assert!(check.stdout.contains(expected), "{check:?}");
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                input
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
                data.as_bytes()
            );
        }
    }
}

#[test]
fn appearance_generation_and_flattening_remain_strict_after_deferral() {
    for (value, token) in [("東京 😀", "<FEFF67714EAC0020D83DDE00>"), ("NEW", "(NEW)")] {
        let (mut shell, fs) = Shell::with_memory_fs();
        let input = form("Tx");
        let data = format!("%FDF-1.2\n<< /Fields [<< /T (Audit) /V {token} >>] >>");
        for (path, bytes) in [
            (b"/in".as_slice(), input.as_slice()),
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
        let deferred = shell
            .exec("pdftk /in fill_form /data output /deferred need_appearances")
            .unwrap();
        assert_eq!(deferred.exit_code, 0, "{deferred:?}");
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/other",
            b"%FDF-1.2\n<< /Fields [<< /T (Check) /V /Yes >>] >>",
            &Default::default(),
        ))
        .unwrap();
        for command in [
            "pdftk /in fill_form /data output /out",
            "pdftk /in fill_form /data output /out flatten need_appearances",
            "pdftk /deferred output /out flatten",
            "pdftk /deferred fill_form /other output /out flatten",
            "qpdf /deferred --generate-appearances /out",
        ] {
            shell.exec("printf KEEP > /out").unwrap();
            let result = shell.exec(command).unwrap();
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            if value == "NEW" {
                assert_eq!(result.exit_code, 0, "{command}: {result:?}");
                assert_ne!(output, b"KEEP");
            } else {
                assert_eq!(
                    result.exit_code,
                    if command.starts_with("qpdf ") { 2 } else { 1 },
                    "{command}: {result:?}"
                );
                assert!(
                    result.stderr.contains("cannot encode"),
                    "{command}: {result:?}"
                );
                assert!(result.stdout.is_empty());
                assert_eq!(output, b"KEEP");
            }
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                input
            );
        }
        // Replacing a deferred Unicode value with encodable text must work:
        // generation has to happen after the value update.
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/data",
            b"%FDF-1.2\n<< /Fields [<< /T (Audit) /V (NEW) >>] >>",
            &Default::default(),
        ))
        .unwrap();
        let repaired = shell
            .exec("pdftk /deferred fill_form /data output /out flatten uncompress")
            .unwrap();
        assert_eq!(repaired.exit_code, 0, "{repaired:?}");
        let output =
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
        assert!(String::from_utf8_lossy(&output).contains("(NEW) Tj"));
    }
}

#[test]
fn deferred_fill_limits_and_cancellation_preserve_files() {
    let fs = MemoryVfs::new();
    let input = form("Tx");
    let data = b"%FDF-1.2\n<< /Fields [<< /T (Audit) /V <FEFF67714EAC0020D83DDE00> >>] >>";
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
                    4096
                } else {
                    64 * 1024 * 1024
                },
                max_input_bytes: if mode == "input" { 8 } else { usize::MAX },
                max_output_bytes: if mode == "output" { 1024 } else { usize::MAX },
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
                "need_appearances".into(),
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
            input
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/data", &Default::default())).unwrap(),
            data
        );
        assert_eq!(budget.alloc_guard.current_bytes(), 0);
    }
}
