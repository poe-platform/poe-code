use safe_bash_rust::vfs::fuse_runtime::{read_fuse_file, run_fuse_future, write_fuse_file};
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions, vfs::stream_string_to_bytes};
use std::{fmt::Write, sync::Arc};

fn pdf(base: &str) -> Vec<u8> {
    let objects = [
        format!("<< /Type /Catalog /Pages 2 0 R {base} >>"),
        "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [<< /A << /URI (excluded.pdf) >> >>] >>".into(),
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Annots [<< /A << /S /URI /URI (guide.pdf) >> >> << /A << /S /URI /URI (#section) >> >> << /A << /S /URI /URI (https://example.test/guide.pdf) >> >> << /A << /S /URI /URI <a5c7> >> >>] >>".into(),
        "<< /Base 6 0 R >>".into(),
        "(https://example.test/docs/)".into(),
    ];
    let mut pdf = "%PDF-1.4\n".to_owned();
    let mut offsets = Vec::new();
    for (index, object) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        writeln!(pdf, "{} 0 obj\n{object}\nendobj", index + 1).unwrap();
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
fn catalog_uri_base_preserves_octets_page_selection_and_source() {
    for base in [
        "",
        "/URI << /Base (https://example.test/docs/) >>",
        "/URI 5 0 R",
    ] {
        let bytes = pdf(base);
        let fs = Arc::new(MemoryVfs::new());
        for (path, content) in [
            (b"/in.pdf".as_slice(), bytes.as_slice()),
            (b"/KEEP", b"unchanged"),
        ] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                path,
                content,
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
        let result = shell.exec("pdfinfo -url -f 2 -l 2 /in.pdf").unwrap();
        assert_eq!(result.exit_code, 0, "{result:?}");
        assert_eq!(result.stderr, "");
        assert!(!result.used_typescript_bridge);
        let mut expected = b"Page  Type          URL\n".to_vec();
        for uri in [
            b"guide.pdf".as_slice(),
            b"#section",
            b"https://example.test/guide.pdf",
            &[0xa5, 0xc7],
        ] {
            expected.extend_from_slice(b"   2  Annotation    ");
            if !base.is_empty() && !uri.starts_with(b"https:") {
                expected.extend_from_slice(b"https://example.test/docs/");
            }
            expected.extend_from_slice(uri);
            expected.push(b'\n');
        }
        assert_eq!(stream_string_to_bytes(&result.stdout), expected, "{base}");
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/in.pdf", &Default::default())).unwrap(),
            bytes
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/KEEP", &Default::default())).unwrap(),
            b"unchanged"
        );
    }
}
