use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

const PDF: &[u8] = include_bytes!("fixtures/type1c-raster/input.pdf");

#[test]
fn simple_type1c_renders_embedded_ligatures_through_both_public_commands() {
    // Recorded references have different scales; render at each reference's DPI
    // to compare glyph contours and placement without resampling either image.
    for (dpi, name, reference) in [
        (
            72,
            "PDFium",
            include_bytes!("fixtures/type1c-raster/pdfium.png").as_slice(),
        ),
        (
            144,
            "Poppler",
            include_bytes!("fixtures/type1c-raster/poppler.png").as_slice(),
        ),
    ] {
        let reference = terminal_png_rust::png::decode(reference, 1_000_000).unwrap();
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            for (path, bytes) in [(b"/input.pdf".as_slice(), PDF), (b"/page.png", b"KEEP")] {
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
            let result = shell
                .exec(&format!(
                    "{command} -png -r {dpi} -singlefile /input.pdf /page"
                ))
                .unwrap();
            assert_eq!(result.exit_code, 0, "{command}: {}", result.stderr);
            let png = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.png",
                &Default::default(),
            ))
            .unwrap();
            let actual = terminal_png_rust::png::decode(&png, 1_000_000).unwrap();
            assert_eq!(
                (actual.width, actual.height),
                (reference.width, reference.height)
            );
            let mut intersection = 0;
            let mut union = 0;
            for (a, b) in actual.pixels.iter().zip(&reference.pixels) {
                let (a, b) = (a[0] < 160, b[0] < 160);
                intersection += usize::from(a && b);
                union += usize::from(a || b);
            }
            let overlap = intersection as f64 / union as f64;
            assert!(
                union > 50 && overlap > 0.85,
                "{command} / {name}: glyph overlap {overlap}"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.pdf",
                    &Default::default()
                ))
                .unwrap(),
                PDF
            );
        }
    }
}

fn replace(bytes: &[u8], from: &[u8], to: &[u8]) -> Vec<u8> {
    assert_eq!(from.len(), to.len());
    let mut bytes = bytes.to_vec();
    let offsets = bytes
        .windows(from.len())
        .enumerate()
        .filter_map(|(i, b)| (b == from).then_some(i))
        .collect::<Vec<_>>();
    assert!(!offsets.is_empty());
    for at in offsets {
        bytes[at..at + from.len()].copy_from_slice(to);
    }
    bytes
}

#[test]
fn unsupported_font_variants_preserve_input_and_destination() {
    for bytes in [
        replace(PDF, b"/Type1C", b"/Type0C"),
        replace(PDF, b"/FontFile3", b"/FontFile "),
        replace(
            include_bytes!("fixtures/cid-truetype.pdf"),
            b"/Identity-H",
            b"/Identity-V",
        ),
        include_bytes!("../../pdf-ast/src/fixtures/pdfjs-cid_cff.pdf").to_vec(),
    ] {
        for command in ["pdftoppm", "pdftocairo"] {
            let fs = MemoryVfs::new();
            for (path, bytes) in [
                (b"/input.pdf".as_slice(), bytes.as_slice()),
                (b"/page.png", b"KEEP"),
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
                    cwd: Some("/".into()),
                    mode: BackendMode::NativeOnly,
                    ..Default::default()
                },
            );
            let result = shell
                .exec(&format!(
                    "{command} -png -r 72 -singlefile /input.pdf /page"
                ))
                .unwrap();
            assert_ne!(result.exit_code, 0, "{command} accepted unsupported font");
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                b"KEEP"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/input.pdf",
                    &Default::default()
                ))
                .unwrap(),
                bytes
            );
        }
    }
}

#[test]
fn type1c_limits_and_cancellation_preserve_files_and_allow_subsequent_rendering() {
    for command in ["pdftoppm", "pdftocairo"] {
        let fs = MemoryVfs::new();
        run_fuse_future(write_fuse_file(
            &fs.fuse(),
            b"/input.pdf",
            PDF,
            &Default::default(),
        ))
        .unwrap();
        let mut shell = Shell::new(
            Arc::new(fs.fuse()),
            ShellOptions {
                cwd: Some("/".into()),
                mode: BackendMode::NativeOnly,
                ..Default::default()
            },
        );
        let script = format!("{command} -png -r 72 -singlefile /input.pdf /page");
        for limit in [0, 1024, 128 * 1024] {
            run_fuse_future(write_fuse_file(
                &fs.fuse(),
                b"/page.png",
                b"KEEP",
                &Default::default(),
            ))
            .unwrap();
            shell.set_limits(safe_bash_rust::ShellLimits {
                max_memory_bytes: limit,
                ..Default::default()
            });
            let result = shell.exec(&script);
            assert!(
                result.as_ref().is_err() || result.as_ref().is_ok_and(|r| r.exit_code != 0),
                "accepted {limit} bytes"
            );
            assert_eq!(
                run_fuse_future(read_fuse_file(
                    &fs.fuse(),
                    b"/page.png",
                    &Default::default()
                ))
                .unwrap(),
                b"KEEP"
            );
        }
        shell.set_limits(Default::default());
        let token = safe_bash_rust::CancellationToken::new();
        token.cancel();
        assert!(
            shell
                .exec_cancellable(&script, Default::default(), token)
                .is_err()
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/page.png",
                &Default::default()
            ))
            .unwrap(),
            b"KEEP"
        );
        let result = shell.exec(&script).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(
            run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/input.pdf",
                &Default::default()
            ))
            .unwrap(),
            PDF
        );
    }
}
