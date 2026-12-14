use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellLimits, ShellOptions};
use std::sync::Arc;

fn document(compressed: bool) -> Vec<u8> {
    let mut objects = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Count 5 /Kids [3 0 R 4 0 R 5 0 R 6 0 R 7 0 R] >>".to_vec(),
    ];
    for contents in [
        "[8 0 R 9 0 R 10 0 R]",
        "[8 0 R 10 0 R]",
        "11 0 R",
        "[]",
        "null",
    ] {
        objects.push(format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 60 60] /Resources << /ProcSet [/PDF] >> /Contents {contents} >>").into_bytes());
    }
    for part in [
        b"q\r\n1 0 0 rg% boundary".as_slice(),
        b"",
        b"10 10 30 40 re f\rQ",
        b"q Q",
    ] {
        let data = if compressed {
            terminal_png_rust::png::deflate(part)
        } else {
            part.to_vec()
        };
        let mut body = format!(
            "<< /Length {} {} >>\nstream\n",
            data.len(),
            if compressed {
                "/Filter /FlateDecode"
            } else {
                ""
            }
        )
        .into_bytes();
        body.extend(data);
        body.extend(b"\nendstream");
        objects.push(body);
    }
    let mut pdf = b"%PDF-1.4\n".to_vec();
    let mut offsets = vec![];
    for (i, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        pdf.extend(format!("{} 0 obj\n", i + 1).as_bytes());
        pdf.extend(body);
        pdf.extend(b"\nendobj\n");
    }
    let xref = pdf.len();
    let size = objects.len() + 1;
    pdf.extend(format!("xref\n0 {size}\n0000000000 65535 f \n").as_bytes());
    for offset in offsets {
        pdf.extend(format!("{offset:010} 00000 n \n").as_bytes());
    }
    pdf.extend(
        format!("trailer << /Size {size} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n").as_bytes(),
    );
    pdf
}
fn shell(input: &[u8], limits: ShellLimits) -> (Shell, Arc<MemoryVfs>) {
    let fs = Arc::new(MemoryVfs::new());
    for (path, bytes) in [(b"/in.pdf".as_slice(), input), (b"/out.pdf", b"KEEP")] {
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
            cwd: Some("/".into()),
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    shell.set_limits(limits);
    (shell, fs)
}
#[test]
fn coalesces_arrays_preserving_shared_streams_and_boundaries() {
    for compressed in [false, true] {
        for flags in [
            "--stream-data=uncompress",
            "--stream-data=preserve",
            "--stream-data=compress",
            "--qdf --normalize-content=n",
            "--object-streams=generate",
            "--pages . 2,1,1,5 --",
            "--split-pages",
        ] {
            let input = document(compressed);
            let (mut shell, fs) = shell(&input, ShellLimits::default());
            let result = shell
                .exec(&format!("qpdf in.pdf --coalesce-contents {flags} out.pdf"))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{flags}: {}", result.stderr);
            assert!(!result.used_typescript_bridge);
            let names: Vec<String> = if flags == "--split-pages" {
                (1..=5).map(|i| format!("out-{i}.pdf")).collect()
            } else {
                vec!["out.pdf".into()]
            };
            let mut contents = vec![];
            for name in names {
                let checked = shell.exec(&format!("qpdf {name} --check")).unwrap();
                assert_eq!(checked.exit_code, 0, "{}", checked.stderr);
                let report = shell.exec(&format!("qpdf {name} --show-pages")).unwrap();
                assert_eq!(report.exit_code, 0, "{}", report.stderr);
                for line in report.stdout.lines().filter(|s| s.starts_with("page ")) {
                    let reference = line
                        .split(':')
                        .nth(1)
                        .unwrap()
                        .split_whitespace()
                        .next()
                        .unwrap();
                    let page = shell
                        .exec(&format!("qpdf {name} --show-object={reference}"))
                        .unwrap();
                    assert!(page.stdout.contains("/ProcSet [ /PDF ]"), "{}", page.stdout);
                    let Some(content) = page.stdout.split("/Contents ").nth(1) else {
                        contents.push(String::new());
                        continue;
                    };
                    assert!(!content.starts_with('['), "{}", page.stdout);
                    if content.starts_with("null") {
                        contents.push(String::new());
                        continue;
                    }
                    let id = content.split_whitespace().next().unwrap();
                    let stream = shell
                        .exec(&format!(
                            "qpdf {name} --show-object={id} --filtered-stream-data"
                        ))
                        .unwrap();
                    assert_eq!(stream.exit_code, 0, "{}", stream.stderr);
                    contents.push(stream.stdout);
                }
            }
            let first = "q\r\n1 0 0 rg% boundary\n\n10 10 30 40 re f\rQ\n".to_string();
            let second = "q\r\n1 0 0 rg% boundary\n10 10 30 40 re f\rQ\n".to_string();
            let expected = if flags.starts_with("--pages") {
                vec![second, first.clone(), first, String::new()]
            } else {
                vec![first, second, "q Q".into(), String::new(), String::new()]
            };
            assert_eq!(contents, expected, "{flags}");
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default()))
                    .unwrap(),
                input
            );
        }
    }
}
#[test]
fn coalescing_limits_preserve_input_and_destination() {
    let input = document(true);
    for limits in [
        ShellLimits {
            max_memory_bytes: 1024,
            ..Default::default()
        },
        ShellLimits {
            max_output_bytes: 100,
            ..Default::default()
        },
    ] {
        let (mut shell, fs) = shell(&input, limits);
        let result = shell
            .exec("qpdf in.pdf --coalesce-contents out.pdf")
            .unwrap();
        assert_eq!(result.exit_code, 2, "{result:?}");
        assert!(!result.used_typescript_bridge);
        for (path, bytes) in [
            (b"/in.pdf".as_slice(), input.as_slice()),
            (b"/out.pdf", b"KEEP"),
        ] {
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                bytes
            );
        }
        shell.set_limits(ShellLimits::default());
        assert_eq!(
            shell.exec("ls -1 /").unwrap().stdout,
            "dev\nin.pdf\nout.pdf\n"
        );
    }
}

#[test]
fn coalescing_preserves_encryption_and_supports_decryption() {
    let (mut shell, _) = shell(&document(true), ShellLimits::default());
    let encrypted = shell
        .exec("qpdf in.pdf --encrypt reader owner 256 -- encrypted.pdf")
        .unwrap();
    assert_eq!(encrypted.exit_code, 0, "{}", encrypted.stderr);
    for decrypt in ["", "--decrypt"] {
        let result = shell
            .exec(&format!(
                "qpdf encrypted.pdf --password=reader --coalesce-contents {decrypt} out.pdf"
            ))
            .unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert!(!result.used_typescript_bridge);
        let predicate = shell.exec("qpdf out.pdf --is-encrypted").unwrap();
        assert_eq!(predicate.exit_code, if decrypt.is_empty() { 0 } else { 2 });
        let checked = shell
            .exec("qpdf out.pdf --password=reader --check")
            .unwrap();
        assert_eq!(checked.exit_code, 0, "{}", checked.stderr);
    }
}

#[test]
fn cancelled_coalescing_preserves_files() {
    let input = document(true);
    let (mut shell, fs) = shell(&input, ShellLimits::default());
    let token = safe_bash_rust::CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "qpdf in.pdf --coalesce-contents out.pdf",
                Default::default(),
                token
            )
            .is_err()
    );
    for (path, bytes) in [
        (b"/in.pdf".as_slice(), input.as_slice()),
        (b"/out.pdf", b"KEEP"),
    ] {
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
            bytes
        );
    }
    assert_eq!(
        shell.exec("ls -1 /").unwrap().stdout,
        "dev\nin.pdf\nout.pdf\n"
    );
}
