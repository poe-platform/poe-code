use safe_bash_rust::{BackendMode, MemoryVfs, SafeBashFs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn resource_collisions_preserve_invoice_text_and_rendering() {
    let original = include_bytes!("fixtures/qpdf-invoice-original.pdf");
    let stamp = include_bytes!("fixtures/qpdf-invoice-stamp.pdf");
    let mut control = original.to_vec();
    for i in 0..control.len() - 2 {
        if &control[i..i + 3] == b"/F1" {
            control[i + 2] = b'0';
        }
    }
    for layer in ["overlay", "underlay"] {
        let fs = Arc::new(MemoryVfs::new());
        fs.write_file("/original.pdf", original).unwrap();
        fs.write_file("/stamp.pdf", stamp).unwrap();
        fs.write_file("/control.pdf", &control).unwrap();
        let mut shell = Shell::new(
            fs.clone(),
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
            fs.read_file("/result.png").unwrap(),
            fs.read_file("/expected.png").unwrap(),
            "{layer}"
        );
        assert_eq!(fs.read_file("/original.pdf").unwrap(), original);
        assert_eq!(fs.read_file("/stamp.pdf").unwrap(), stamp);
    }
}
