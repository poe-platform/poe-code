use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn resource_collisions_preserve_invoice_text_and_rendering() {
    let original = include_bytes!("../fixtures/qpdf-invoice-original.pdf");
    let stamp = include_bytes!("../fixtures/qpdf-invoice-stamp.pdf");
    let mut control = original.to_vec();
    for i in 0..control.len() - 2 {
        if &control[i..i + 3] == b"/F1" {
            control[i + 2] = b'0';
        }
    }
    for layer in ["overlay", "underlay"] {
        let fs = Arc::new(MemoryVfs::new());
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/original.pdf",
            original,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/stamp.pdf",
            stamp,
            &Default::default(),
        ))
        .unwrap();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/control.pdf",
            &control,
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
        for (source, output) in [("original", "result"), ("control", "expected")] {
            let result = shell
                .exec(&format!(
                    "qpdf {source}.pdf --{layer} stamp.pdf -- {output}.pdf"
                ))
                .unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            let text = shell
                .exec(&format!("pdftotext -nopgbrk -layout {output}.pdf -"))
                .unwrap();
            assert_eq!((text.exit_code, text.stderr.as_str()), (0, ""));
            assert_eq!(
                text.stdout
                    .lines()
                    .filter(|line| !line.trim().is_empty())
                    .collect::<Vec<_>>(),
                ["Invoice", "Receipt INV/F1"],
                "{layer} {source}"
            );
            let image = shell
                .exec(&format!(
                    "pdftoppm -r 72 -png -singlefile {output}.pdf {output}"
                ))
                .unwrap();
            assert_eq!((image.exit_code, image.stderr.as_str()), (0, ""));
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/result.png",
                &Default::default()
            ))
            .unwrap(),
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/expected.png",
                &Default::default()
            ))
            .unwrap(),
            "{layer}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/original.pdf",
                &Default::default()
            ))
            .unwrap(),
            original
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/stamp.pdf",
                &Default::default()
            ))
            .unwrap(),
            stamp
        );
    }
}
