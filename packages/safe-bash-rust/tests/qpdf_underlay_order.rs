use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{BackendMode, MemoryVfs, Shell, ShellOptions};
use std::sync::Arc;

#[test]
fn duplicate_destinations_preserve_source_paint_order() {
    for layer in ["underlay", "overlay"] {
        for combined in [false, true] {
            let fs = Arc::new(MemoryVfs::new());
            for (path, bytes) in [
                (
                    b"/input.pdf".as_slice(),
                    include_bytes!("fixtures/qpdf-underlay-base5.pdf").as_slice(),
                ),
                (
                    b"/stamp.pdf".as_slice(),
                    include_bytes!("fixtures/qpdf-underlay-stamp3.pdf").as_slice(),
                ),
                (b"/output.pdf".as_slice(), b"KEEP".as_slice()),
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
            let extra = if combined {
                "--overlay stamp.pdf --from=3 --to=5 -- "
            } else {
                ""
            };
            let result = shell.exec(&format!("qpdf input.pdf --{layer} stamp.pdf --from=2,2,1 --to=5,2,5 -- {extra}output.pdf")).unwrap();
            assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            for command in [
                "pdftoppm -f 5 -l 5 -r 72 -png -singlefile output.pdf rendered",
                "convert rendered.png rendered.ppm",
            ] {
                let result = shell.exec(command).unwrap();
                assert_eq!((result.exit_code, result.stderr.as_str()), (0, ""));
            }
            let ppm = run_fuse_future(read_fuse_file(
                &fs.fuse(),
                b"/rendered.ppm",
                &Default::default(),
            ))
            .unwrap();
            let mut header_end = 0;
            for _ in 0..3 {
                header_end += ppm[header_end..].iter().position(|b| *b == b'\n').unwrap() + 1;
            }
            let header = std::str::from_utf8(&ppm[..header_end]).unwrap();
            let width: usize = header.split_whitespace().nth(1).unwrap().parse().unwrap();
            let pixel = &ppm[header_end + (110 * width + 80) * 3..][..3];
            assert_eq!(
                pixel,
                if combined {
                    &[26, 77, 204]
                } else {
                    &[204, 51, 26]
                },
                "{layer}, combined={combined}"
            );
            for (path, expected) in [
                (
                    b"/input.pdf".as_slice(),
                    include_bytes!("fixtures/qpdf-underlay-base5.pdf").as_slice(),
                ),
                (
                    b"/stamp.pdf".as_slice(),
                    include_bytes!("fixtures/qpdf-underlay-stamp3.pdf").as_slice(),
                ),
            ] {
                assert_eq!(
                    run_fuse_future(read_fuse_file(&fs.fuse(), path, &Default::default())).unwrap(),
                    expected
                );
            }
        }
    }
}
