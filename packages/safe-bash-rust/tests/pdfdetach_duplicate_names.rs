use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn input(nested: bool, unique: bool, aliases: bool) -> Vec<u8> {
    let names = if unique {
        ["alpha.txt", "beta.txt"]
    } else {
        ["same.txt", "same.txt"]
    };
    let bodies = [
        format!(
            "<< /Type /Catalog /Pages 2 0 R /Names << /EmbeddedFiles 8 0 R >> {} >>",
            if !aliases {
                ""
            } else if nested {
                "/AF 4 0 R"
            } else {
                "/AF [4 0 R 6 0 R]"
            }
        ),
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>".into(),
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] {} >>",
            if aliases {
                "/AF [4 0 R] /Annots [<< /Subtype /FileAttachment /FS 6 0 R >>]"
            } else {
                ""
            }
        ),
        format!(
            "<< /Type /Filespec /F ({0}) /UF ({0}) /EF << /F 5 0 R >> >>",
            names[0]
        ),
        "<< /Length 6 >>\nstream\nFIRST\n\nendstream".into(),
        format!(
            "<< /Type /Filespec /F ({0}) /UF ({0}) /EF << /F 7 0 R >> >>",
            names[1]
        ),
        "<< /Length 7 >>\nstream\nSECOND\n\nendstream".into(),
        if nested {
            "<< /Kids [9 0 R 10 0 R] >>"
        } else {
            "<< /Names [(alpha) 4 0 R (beta) 6 0 R] >>"
        }
        .into(),
        "<< /Names [(alpha) 4 0 R] >>".into(),
        "<< /Names [(beta) 6 0 R] >>".into(),
    ];
    let mut pdf = "%PDF-1.7\n".to_owned();
    let mut offsets = vec![];
    for (index, body) in bodies.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{body}\nendobj", index + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 11\n0000000000 65535 f ").unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer << /Size 11 /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    )
    .unwrap();
    pdf.into_bytes()
}

#[test]
fn distinct_same_name_attachments_remain_selectable() {
    for nested in [false, true] {
        for unique in [false, true] {
            for aliases in [false, true] {
                let (mut shell, fs) = Shell::with_memory_fs();
                let pdf = input(nested, unique, aliases);
                run_fuse_future(write_fuse_file(
                    &fs.fuse(),
                    b"/in.pdf",
                    &pdf,
                    &Default::default(),
                ))
                .unwrap();
                let result = shell.exec("pdfdetach -list /in.pdf").unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                assert!(!result.used_typescript_bridge);
                assert_eq!(
                    result.stdout,
                    if unique {
                        "2 embedded files\n1: alpha.txt\n2: beta.txt\n"
                    } else {
                        "2 embedded files\n1: same.txt\n2: same.txt\n"
                    }
                );
                let name = if unique { "alpha.txt" } else { "same.txt" };
                for (selection, expected) in [
                    ("-save 1".to_owned(), b"FIRST\n".as_slice()),
                    ("-save 2".to_owned(), b"SECOND\n"),
                    (format!("-savefile {name}"), b"FIRST\n"),
                ] {
                    let result = shell
                        .exec(&format!("pdfdetach {selection} -o /saved /in.pdf"))
                        .unwrap();
                    assert_eq!(result.exit_code, 0, "{selection}: {result:?}");
                    assert_eq!(
                        run_fuse_future(read_fuse_file(&fs.fuse(), b"/saved", &Default::default()))
                            .unwrap(),
                        expected
                    );
                }
                let result = shell.exec("pdfdetach -saveall -o / /in.pdf").unwrap();
                assert_eq!(result.exit_code, 0, "{result:?}");
                let path = if unique {
                    b"/beta.txt".as_slice()
                } else {
                    b"/same.txt"
                };
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    b"SECOND\n"
                );
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                        .unwrap(),
                    pdf
                );
            }
        }
    }
}

#[test]
fn invalid_selection_and_admission_refusal_preserve_seeded_output() {
    for (limits, selection) in [
        (ShellLimits::default(), "-save 3"),
        (ShellLimits::default(), "-savefile missing"),
        (
            ShellLimits {
                max_input_bytes: 1,
                ..Default::default()
            },
            "-save 2",
        ),
        (
            ShellLimits {
                max_output_bytes: 1,
                ..Default::default()
            },
            "-save 2",
        ),
    ] {
        let fs = Arc::new(MemoryVfs::new());
        let pdf = input(true, false, true);
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), pdf.as_slice()),
            (b"/saved", b"KEEP"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                bytes,
                &Default::default(),
            ))
            .unwrap();
        }
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        shell.exec("mkdir /scratch").unwrap();
        let before = shell.exec("find / -type f").unwrap().stdout;
        shell.set_limits(limits);
        let result = shell.exec(&format!(
            "TMPDIR=/scratch pdfdetach {selection} -o /saved /in.pdf"
        ));
        assert!(
            !matches!(result, Ok(ref result) if result.exit_code == 0),
            "{result:?}"
        );
        shell.set_limits(Default::default());
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/saved", &Default::default())).unwrap(),
            b"KEEP"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            pdf
        );
        assert_eq!(shell.exec("find / -type f").unwrap().stdout, before);
    }
}
