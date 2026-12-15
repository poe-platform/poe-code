use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{
    ExecutionBudget, Shell, ShellLimits, commands::archive::try_run_archive_command,
};
use std::fmt::Write;

fn input(multiline: bool) -> Vec<u8> {
    let widget = format!(
        "<< /FT /Tx /T (sample) /V (OLD) /Ff {} /Q 1 /Subtype /Widget /Rect [10 10 150 80] >>",
        if multiline { 4096 } else { 0 }
    );
    let objects = [
        "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DA (/Helv 12 Tf 0 g) /DR << /Font << /Helv 5 0 R >> >> >> >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 160 100] /Resources << >> /Annots [4 0 R] >>",
        &widget,
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = vec![];
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 6\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    writeln!(
        pdf,
        "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn tabs_survive_fill_export_import_without_appearance_glyphs() {
    for multiline in [false, true] {
        for data in [
            "%FDF-1.2\n1 0 obj << /FDF << /Fields [<< /T (sample) /V (A\\tB) >>] >> >> endobj",
            "<xfdf><fields><field name=\"sample\"><value>A&#9;B</value></field></fields></xfdf>",
        ] {
            let (mut shell, fs) = Shell::with_memory_fs();
            let original = input(multiline);
            for (path, bytes) in [
                (b"/in".as_slice(), original.as_slice()),
                (b"/data", data.as_bytes()),
                (b"/out", b"KEEP"),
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
                "pdftk /in fill_form /data output /out uncompress",
                "pdftk /out generate_fdf output /export",
                "pdftk /in fill_form /export output /roundtrip uncompress",
                "pdftk /out output /flat flatten uncompress",
            ] {
                let result = shell.exec(command).unwrap();
                assert_eq!(
                    (result.exit_code, result.stderr.as_str()),
                    (0, ""),
                    "{command}"
                );
            }
            let exported =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/export", &Default::default()))
                    .unwrap();
            assert!(String::from_utf8_lossy(&exported).contains("/V (A\tB)"));
            for path in ["/out", "/roundtrip", "/flat"] {
                let bytes = run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    path.as_bytes(),
                    &Default::default(),
                ))
                .unwrap();
                assert!(String::from_utf8_lossy(&bytes).contains("(AB) Tj"));
                if path != "/flat" {
                    let fields = shell
                        .exec(&format!("pdftk {path} dump_data_fields_utf8"))
                        .unwrap();
                    assert_eq!(fields.exit_code, 0);
                    assert!(fields.stdout.contains("FieldValue: A\tB"), "{fields:?}");
                }
            }
            for (path, bytes) in [
                (b"/in".as_slice(), original.as_slice()),
                (b"/data", data.as_bytes()),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    bytes
                );
            }
            for mode in ["success", "memory", "output", "cancel"] {
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/out",
                    b"KEEP",
                    &Default::default(),
                ))
                .unwrap();
                let budget = ExecutionBudget::new(
                    ShellLimits {
                        max_memory_bytes: if mode == "memory" { 0 } else { usize::MAX },
                        max_output_bytes: if mode == "output" { 1 } else { usize::MAX },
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
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
                            .unwrap(),
                        b"KEEP"
                    );
                }
                for (path, bytes) in [
                    (b"/in".as_slice(), original.as_slice()),
                    (b"/data", data.as_bytes()),
                ] {
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default()))
                            .unwrap(),
                        bytes
                    );
                }
                assert_eq!(budget.alloc_guard.current_bytes(), 0);
            }
        }
    }
}
