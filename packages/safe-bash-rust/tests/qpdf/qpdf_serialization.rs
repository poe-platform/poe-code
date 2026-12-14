use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

fn document(content: &[u8], filter: &str) -> Vec<u8> {
    let mut bodies = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>"
            .to_vec(),
    ];
    let mut stream = format!("<< /Length {} {filter} >>\nstream\n", content.len()).into_bytes();
    stream.extend_from_slice(content);
    stream.extend_from_slice(b"\nendstream");
    bodies.push(stream);
    let mut out = b"%PDF-1.4\n".to_vec();
    let mut offsets = Vec::new();
    for (i, body) in bodies.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        out.extend_from_slice(body);
        out.extend_from_slice(b"\nendobj\n");
    }
    let start = out.len();
    out.extend_from_slice(b"xref\n0 5\n0000000000 65535 f \n");
    for offset in offsets {
        out.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    out.extend_from_slice(
        format!("trailer << /Size 5 /Root 1 0 R >>\nstartxref\n{start}\n%%EOF\n").as_bytes(),
    );
    out
}

#[test]
fn rewrite_compresses_unfiltered_streams() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &document(b"q Q", ""),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("qpdf in out").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let dictionary = shell.exec("qpdf out --show-object=4").unwrap();
    assert_eq!(
        (dictionary.exit_code, dictionary.stdout.as_str()),
        (
            0,
            "Object is stream.  Dictionary:\n<< /Filter /FlateDecode /Length 11 >>\n"
        )
    );
    let stream = shell
        .exec("qpdf out --show-object=4 --filtered-stream-data")
        .unwrap();
    assert_eq!((stream.exit_code, stream.stdout.as_str()), (0, "q Q"));
}

#[test]
fn normalization_decodes_contents_and_preserves_inline_image_bytes() {
    let fs = Arc::new(MemoryVfs::new());
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    for (content, filter, expected) in [
        (
            b"710d0a510d>".as_slice(),
            "/Filter /ASCIIHexDecode",
            b"q\nQ\n".as_slice(),
        ),
        (
            b"q\r\nBI /W 2 /H 1 /CS /G /BPC 8 ID \r\n EI\r\nQ\r".as_slice(),
            "",
            b"q\nBI /W 2 /H 1 /CS /G /BPC 8 ID \r\n EI\nQ\n".as_slice(),
        ),
    ] {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &document(content, filter),
            &Default::default(),
        ))
        .unwrap();
        let result = shell
            .exec("qpdf in --stream-data=uncompress --normalize-content=y out")
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let result = shell
            .exec("qpdf out --show-object=4 --raw-stream-data")
            .unwrap();
        assert_eq!(
            (
                result.exit_code,
                safe_bash_rust::vfs::stream_string_to_bytes(&result.stdout)
            ),
            (0, expected.to_vec())
        );
    }
}

#[test]
fn rewrite_drops_stale_object_stream_containers_but_preserves_members() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        include_bytes!("../../../safe-bash-command-qpdf/src/fixtures/compressed-pages.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("qpdf in out").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    assert!(
        !run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default()))
            .unwrap()
            .windows(13)
            .any(|w| w == b"/Type /ObjStm\n")
    );
    let pages = shell.exec("qpdf out --show-npages").unwrap();
    assert_eq!(
        (
            pages.exit_code,
            pages.stdout.as_str(),
            pages.stderr.as_str()
        ),
        (0, "3\n", "")
    );
}

#[test]
fn split_completes_form_placeholders_before_writing_valid_pdf_objects() {
    let fs = Arc::new(MemoryVfs::new());
    // Input and reference outputs independently captured from the JavaScript qpdf
    // retained path: inherited resources, rotations, Unicode metadata and forms.
    let input = include_bytes!("../fixtures/qpdf-split-form.pdf");
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        input,
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("qpdf in --split-pages part-%d.pdf").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    for (page, expected) in [
        include_bytes!("../fixtures/qpdf-split-form-page-1.pdf").as_slice(),
        include_bytes!("../fixtures/qpdf-split-form-page-2.pdf").as_slice(),
        include_bytes!("../fixtures/qpdf-split-form-page-3.pdf").as_slice(),
    ]
    .into_iter()
    .enumerate()
    {
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/expected.pdf",
            expected,
            &Default::default(),
        ))
        .unwrap();
        let output = format!("part-{}.pdf", page + 1);
        let checked = shell.exec(&format!("qpdf {output} --check")).unwrap();
        assert_eq!(checked.exit_code, 0, "{}", checked.stderr);
        // Object allocation and dictionary order may differ. Compare metadata,
        // forms and binary stream payloads while checking the output graph above.
        for command in ["dump_data_utf8", "dump_data_fields_utf8"] {
            let actual = shell.exec(&format!("pdftk {output} {command}")).unwrap();
            let reference = shell
                .exec(&format!("pdftk expected.pdf {command}"))
                .unwrap();
            assert_eq!(actual.exit_code, 0, "{}", actual.stderr);
            assert_eq!(reference.exit_code, 0, "{}", reference.stderr);
            assert_eq!(
                actual.stdout,
                reference.stdout,
                "page {} {command}",
                page + 1
            );
        }
        let mut contents = Vec::new();
        for input in [output.as_str(), "expected.pdf"] {
            let pages = shell.exec(&format!("qpdf {input} --show-pages")).unwrap();
            assert_eq!(pages.exit_code, 0, "{}", pages.stderr);
            let id = pages
                .stdout
                .split_once("  content:\n")
                .unwrap()
                .1
                .split_whitespace()
                .next()
                .unwrap();
            let content = shell
                .exec(&format!(
                    "qpdf {input} --show-object={id} --filtered-stream-data"
                ))
                .unwrap();
            assert_eq!(content.exit_code, 0, "{}", content.stderr);
            contents.push(content.stdout);
        }
        assert_eq!(contents[0], contents[1], "page {} content", page + 1);
    }
    assert_eq!(
        run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
        input
    );
}

#[test]
fn attachments_are_removed_by_key_and_failed_removals_preserve_destination() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        &document(b"q Q", ""),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/data",
        b"attachment",
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell
            .exec("qpdf in --add-attachment data --key=one --filename=report.txt -- attached")
            .unwrap()
            .exit_code,
        0
    );
    let input = run_fuse_future(read_fuse_file(
        &fs.fuse(),
        b"/attached",
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/out",
        b"preserved",
        &Default::default(),
    ))
    .unwrap();
    for destination in ["out", "absent"] {
        let result = shell
            .exec(&format!(
                "qpdf attached --remove-attachment=report.txt {destination}"
            ))
            .unwrap();
        assert_eq!(
            (result.exit_code, result.stderr.as_str()),
            (2, "qpdf: attachment report.txt not found\n")
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap(),
            b"preserved"
        );
        assert!(
            run_fuse_future(read_fuse_file(&fs.fuse(), b"/absent", &Default::default())).is_err()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/attached",
                &Default::default()
            ))
            .unwrap(),
            input
        );
    }
    assert_eq!(
        shell
            .exec("qpdf attached --remove-attachment=one out")
            .unwrap()
            .exit_code,
        0
    );
    // Native QPDF 12.4.2 retains an empty EmbeddedFiles tree after removal.
    let listing = shell.exec("qpdf out --list-attachments").unwrap();
    assert_eq!(
        (
            listing.exit_code,
            listing.stdout.as_str(),
            listing.stderr.as_str()
        ),
        (0, "", "")
    );
}

#[test]
fn pdfunite_omits_document_metadata_from_the_merged_output() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/in",
        include_bytes!("../fixtures/qpdf-split-form.pdf"),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    let result = shell.exec("pdfunite in in out").unwrap();
    assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
    let info = shell.exec("qpdf out --show-object=3").unwrap();
    assert_eq!((info.exit_code, info.stdout.as_str()), (0, "<< >>\n"));
    assert!(
        !shell
            .exec("qpdf out --show-object=trailer")
            .unwrap()
            .stdout
            .contains("/Info")
    );
    assert_eq!(shell.exec("qpdf out --show-npages").unwrap().stdout, "6\n");
}

#[test]
fn overlays_repeat_source_pages_only_with_an_explicit_repeat_range() {
    let fs = Arc::new(MemoryVfs::new());
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/base",
        &document(b"BT (Base) Tj ET", ""),
        &Default::default(),
    ))
    .unwrap();
    run_fuse_future(write_fuse_file(
        &fs.fuse(),
        b"/layer",
        &document(b"BT (Layer) Tj ET", ""),
        &Default::default(),
    ))
    .unwrap();
    let mut shell = Shell::new(
        Arc::new(fs.fuse()),
        ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        },
    );
    assert_eq!(
        shell.exec("pdfunite base base base in").unwrap().exit_code,
        0
    );
    for (repeat, expected) in [("", 1), ("--repeat=1", 3)] {
        let result = shell
            .exec(&format!("qpdf in --overlay layer {repeat} -- out"))
            .unwrap();
        assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
        let pages = shell.exec("qpdf out --show-pages").unwrap();
        let mut count = 0;
        for page in pages.stdout.split("  content:\n").skip(1) {
            let id = page.split_whitespace().next().unwrap();
            let content = shell
                .exec(&format!(
                    "qpdf out --show-object={id} --filtered-stream-data"
                ))
                .unwrap();
            assert_eq!(content.exit_code, 0);
            count += usize::from(content.stdout.contains("Layer"));
        }
        assert_eq!(count, expected, "{repeat}");
    }
}

#[test]
fn rewrites_normalize_duplicate_stream_lengths() {
    for extra in ["", "/Length 4", "/Length 2 /Length 4"] {
        let input = document(b"q Q\n", &format!("/Custom (kept) {extra}"));
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/in",
            &input,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        for options in ["", "--stream-data=uncompress", "--pages . 1 --"] {
            let result = shell.exec(&format!("qpdf in {options} out")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            assert!(!result.used_typescript_bridge);
            let output =
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/out", &Default::default())).unwrap();
            assert_eq!(
                output.windows(7).filter(|w| *w == b"/Length").count(),
                1,
                "{extra}: {options}"
            );
            let pages = shell.exec("qpdf out --show-pages").unwrap();
            let id = pages
                .stdout
                .split_once("content:\n")
                .unwrap()
                .1
                .split_whitespace()
                .next()
                .unwrap();
            let dictionary = shell.exec(&format!("qpdf out --show-object={id}")).unwrap();
            assert!(dictionary.stdout.contains("/Custom (kept)"));
            let stream = shell
                .exec(&format!(
                    "qpdf out --show-object={id} --filtered-stream-data"
                ))
                .unwrap();
            assert_eq!((stream.exit_code, stream.stdout.as_str()), (0, "q Q\n"));
            let raw = shell
                .exec(&format!("qpdf out --show-object={id} --raw-stream-data"))
                .unwrap();
            let length = safe_bash_rust::vfs::stream_string_to_bytes(&raw.stdout).len();
            assert!(dictionary.stdout.contains(&format!("/Length {length} ")));
            assert_eq!(
                run_fuse_future(read_fuse_file(&fs.fuse(), b"/in", &Default::default())).unwrap(),
                input
            );
        }
    }
}
