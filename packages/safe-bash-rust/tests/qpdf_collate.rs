use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::{fmt::Write, sync::Arc};

fn document(names: &[&str]) -> Vec<u8> {
    let kids = (0..names.len())
        .map(|i| format!("{} 0 R", 4 + i * 2))
        .collect::<Vec<_>>()
        .join(" ");
    let mut objects = vec![
        "<< /Type /Catalog /Pages 2 0 R >>".to_string(),
        format!("<< /Type /Pages /Kids [{kids}] /Count {} >>", names.len()),
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>".to_string(),
    ];
    for name in names {
        let content = format!("BT /F1 12 Tf 20 50 Td ({name}) Tj ET");
        objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>", objects.len() + 2));
        objects.push(format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        ));
    }
    let mut pdf = "%PDF-1.4\n".to_string();
    let mut offsets = Vec::new();
    for (i, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", i + 1).unwrap();
    }
    let xref = pdf.len();
    writeln!(pdf, "xref\n0 {}\n0000000000 65535 f ", objects.len() + 1).unwrap();
    for offset in offsets {
        writeln!(pdf, "{offset:010} 00000 n ").unwrap();
    }
    write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    )
    .unwrap();
    pdf.into_bytes()
}

fn setup() -> (Arc<MemoryVfs>, Shell) {
    let fs = Arc::new(MemoryVfs::new());
    for (name, bytes) in [
        (b"/in.pdf".as_slice(), document(&["FIRST", "SECOND"])),
        (
            b"/other.pdf".as_slice(),
            document(&["THIRD", "FOURTH", "FIFTH"]),
        ),
        (b"/out.pdf".as_slice(), b"KEEP".to_vec()),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            name,
            &bytes,
            &Default::default(),
        ))
        .unwrap();
    }
    let shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    (fs, shell)
}

#[test]
fn qpdf_collate_content_order() {
    for (flag, specs, expected) in [
        ("--collate=1,2", ". 1-2 . 2-1", "FIRST SECOND FIRST SECOND"),
        ("--collate", ". 1-2 . 2-1", "FIRST SECOND SECOND FIRST"),
        ("--collate=1", ". 1-2 . 2-1", "FIRST SECOND SECOND FIRST"),
        ("--collate=2", ". 1-2 . 2-1", "FIRST SECOND SECOND FIRST"),
        (
            "--collate=1,2",
            ". 1-2 other.pdf 1-3",
            "FIRST THIRD FOURTH SECOND FIFTH",
        ),
        (
            "--collate=2,1",
            ". 1-2 other.pdf 1-3",
            "FIRST SECOND THIRD FOURTH FIFTH",
        ),
        ("--collate=0,2", ". 1-2 other.pdf 1-3", "THIRD FOURTH FIFTH"),
        (
            "--collate=0,0",
            ". 1-2 other.pdf 1-3",
            "FIRST SECOND THIRD FOURTH FIFTH",
        ),
    ] {
        let (_fs, mut shell) = setup();
        let result = shell
            .exec(&format!("qpdf in.pdf {flag} --pages {specs} -- out.pdf"))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{flag}: {}", result.stderr);
        let text = shell.exec("pdftotext out.pdf -").unwrap();
        assert_eq!(text.exit_code, 0, "{}", text.stderr);
        assert_eq!(
            text.stdout.split_whitespace().collect::<Vec<_>>().join(" "),
            expected,
            "{flag} {specs}"
        );
    }
}

#[test]
fn qpdf_collate_errors_preserve_output() {
    for groups in ["1,2,1", "1,", ",1", "-1,2"] {
        let (fs, mut shell) = setup();
        let result = shell
            .exec(&format!(
                "qpdf in.pdf --collate={groups} --pages . 1-2 . 2-1 -- out.pdf"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 2, "{groups}: {}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}

#[test]
fn qpdf_collate_limits_and_cancellation_preserve_output() {
    for cancel in [false, true] {
        let (fs, mut shell) = setup();
        let command = "qpdf in.pdf --collate=1,2 --pages . 1-2 other.pdf 1-3 -- out.pdf";
        if cancel {
            let token = safe_bash_rust::CancellationToken::new();
            token.cancel();
            assert!(
                shell
                    .exec_cancellable(command, Default::default(), token)
                    .is_err()
            );
        } else {
            shell.set_limits(safe_bash_rust::ShellLimits {
                max_input_bytes: 4,
                ..Default::default()
            });
            assert!(shell.exec(command).unwrap_err().contains("maxInputBytes"));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out.pdf", &Default::default())).unwrap(),
            b"KEEP"
        );
    }
}
