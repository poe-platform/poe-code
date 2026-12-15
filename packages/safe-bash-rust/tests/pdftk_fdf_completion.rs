use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn input() -> Vec<u8> {
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R 5 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 6 0 R >> >> >> >>".to_owned(),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_owned(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 260 100] /Resources << >> /Contents 7 0 R /Annots [4 0 R 5 0 R] >>".to_owned(),
    ];
    for (i, name) in ["answer", "control"].iter().enumerate() {
        objects.push(format!(
            "<< /FT /Tx /T ({name}) /V (OLD) /Type /Annot /Subtype /Widget /P 3 0 R /Rect [10 {} 250 {}] >>",
            10 + i * 40, 40 + i * 40,
        ));
    }
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_owned());
    objects.push("<< /Length 22 >>\nstream\n0 0 1 rg 0 0 5 5 re f\nendstream".to_owned());
    let mut pdf = "%PDF-1.7\n".to_owned();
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
    writeln!(
        pdf,
        "trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn incomplete_fdf_never_publishes_partial_updates() {
    let prefix = "%FDF-1.2\n1 0 obj << /FDF << /Fields [2 0 R 3 0 R] >> >> endobj\n2 0 obj << /T (answer) /V (NEW) >> endobj\n3 0 obj ";
    for data in [
        "<< /T (control) /V (nested(unclosed)\n>>",
        "<< /T (control) /V (escaped\\)",
        "<< /T (control) /V (CH",
        "<< /T (control) /V (CHANGED)",
        "<< /T (control) /V [(CHANGED)",
        "<< /T (control) /V <4348",
        "<< /T (control) /V (CHANGED) ]",
        "<< /T (control) /V >>",
    ]
    .map(|tail| format!("{prefix}{tail}"))
    .into_iter()
    .chain(["%FDF-1.2\n<< /T (answer) /V (NE".to_owned()])
    {
        for destination in ["/out", "-"] {
            let fs = MemoryVfs::new();
            let mut shell = Shell::new(
                Arc::new(fs.fuse()),
                ShellOptions {
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let input = input();
            let data = data.as_bytes();
            for (path, bytes) in [
                (b"/in".as_slice(), input.as_slice()),
                (b"/data", data),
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
            assert_eq!(result.exit_code, 1, "{result:?}");
            assert!(
                result.stderr.contains("Failed to open form data file"),
                "{result:?}"
            );
            assert!(result.stdout.is_empty(), "{result:?}");
            assert!(!result.used_typescript_bridge);
            for (path, bytes) in [
                (b"/in".as_slice(), input.as_slice()),
                (b"/data", data),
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
fn complete_compact_fdf_preserves_values_and_appearances() {
    let fs = MemoryVfs::new();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let input = input();
    let data = br"%FDF-1.2
1 0 obj << /FDF << /Fields [2 0 R 3 0 R] >> >> endobj
2 0 obj << /T (answer) /V (NEW) >> endobj
3 0 obj << /T (control) /V (CHANGED) >> endobj";
    for (path, bytes) in [(b"/in".as_slice(), input.as_slice()), (b"/data", data)] {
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
    for value in ["NEW", "CHANGED"] {
        assert!(
            report.stdout.contains(&format!("FieldValue: {value}")),
            "{report:?}"
        );
    }
    let output = run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
    let output = String::from_utf8_lossy(&output);
    assert!(output.contains("0 0 1 rg 0 0 5 5 re f"));
    for value in ["NEW", "CHANGED"] {
        assert!(output.contains(&format!("({value}) Tj")), "{output}");
    }
    for (path, bytes) in [(b"/in".as_slice(), input.as_slice()), (b"/data", data)] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
}
