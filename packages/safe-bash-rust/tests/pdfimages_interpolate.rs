use safe_bash_rust::vfs::fuse_runtime::*;
use safe_bash_rust::{MemoryVfs, commands::archive::try_run_archive_command};

#[test]
fn interpolation_listing_resolves_indirect_booleans_without_changing_extraction() {
    // Poppler 24.02 reports for the same 16x8 RGB image and its boolean controls.
    for (pdf, interpolate, object) in [
        (
            include_bytes!("fixtures/interpolate/baseline.pdf").as_slice(),
            "no",
            5,
        ),
        (
            include_bytes!("fixtures/interpolate/interp-true.pdf").as_slice(),
            "yes",
            5,
        ),
        (
            include_bytes!("fixtures/interpolate/interp-false.pdf").as_slice(),
            "no",
            4,
        ),
        (
            include_bytes!("fixtures/interpolate/interp-indirect-false.pdf").as_slice(),
            "no",
            4,
        ),
        (
            include_bytes!("fixtures/interpolate/interp-indirect.pdf").as_slice(),
            "yes",
            6,
        ),
    ] {
        let fs = MemoryVfs::new();
        let fuse = fs.fuse();
        let run = |args: &[&str]| {
            try_run_archive_command(
                "pdfimages",
                &args.iter().map(|s| s.to_string()).collect::<Vec<_>>(),
                "",
                "/",
                &Default::default(),
                &fuse,
                &Default::default(),
            )
            .unwrap()
        };
        run_fuse_future(write_fuse_file(&fuse, b"/in.pdf", pdf, &Default::default())).unwrap();
        run_fuse_future(write_fuse_file(
            &fuse,
            b"/out-000.ppm",
            b"KEEP",
            &Default::default(),
        ))
        .unwrap();
        let listed = run(&["-list", "/in.pdf"]);
        assert_eq!((listed.exit_code, listed.stderr.as_str()), (0, ""));
        assert_eq!(
            listed.stdout,
            format!(
                "page   num  type   width height color comp bpc  enc interp  object ID x-ppi y-ppi size ratio\n\
                 --------------------------------------------------------------------------------------------\n   1     0 image      16     8  rgb     3   8  image  {interpolate:<3}        {object}  0    72    72  384B 100%\n"
            ),
            "interpolate={interpolate}, object={object}"
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/out-000.ppm", &Default::default())).unwrap(),
            b"KEEP"
        );
        let extracted = run(&["/in.pdf", "/out"]);
        assert_eq!(
            (
                extracted.exit_code,
                extracted.stdout.as_str(),
                extracted.stderr.as_str()
            ),
            (0, "", "")
        );
        let mut expected = b"P6\n16 8\n255\n".to_vec();
        for y in 0..8 {
            for x in 0..16 {
                expected.extend([
                    if x < 8 { 255 } else { 0 },
                    if y < 4 { 255 } else { 0 },
                    if x < 8 { 0 } else { 255 },
                ]);
            }
        }
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/out-000.ppm", &Default::default())).unwrap(),
            expected
        );
        assert_eq!(
            run_fuse_future(read_fuse_file(&fuse, b"/in.pdf", &Default::default())).unwrap(),
            pdf
        );
    }
}
